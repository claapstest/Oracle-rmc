import { query } from '../db.js';
import { schemaDiscoveryService } from './schemaDiscoveryService.js';
import { metadataCatalogService, VerifiedRelationship } from './metadataCatalogService.js';

export interface ValueProbeMatch {
  tableName: string;
  columnName: string;
  label: string;
  matchCount: number;
}

export interface LinkedSchemaContext {
  matchedEntities: string[];
  selectedTables: string[];
  tableScores?: Record<string, number>;
  valueProbeHints?: ValueProbeMatch[];
  tableDetails: Record<string, {
    tableName: string;
    description: string;
    columns: Array<{
      name: string;
      dataType: string;
      isPrimaryKey: boolean;
      isForeignKey: boolean;
      isNullable: boolean;
      description?: string;
    }>;
  }>;
  relevantRelationships: VerifiedRelationship[];
  formattedPromptSchema: string;
}

const GENERIC_SYNONYMS = new Set([
  'user', 'users', 'role', 'roles', 'employee', 'employees', 'person', 'account',
  'worker', 'identities', 'status', 'state', 'action', 'type', 'events', 'rule', 'rules'
]);

/**
 * Extracts a likely filter value phrase from a question when the user names a value
 * (e.g. "Create Position" in "How many users have this Create Position access point?").
 */
function extractCandidateValuePhrase(rawQuery: string): string | null {
  const quoted = rawQuery.match(/["']([^"']{2,80})["']/);
  if (quoted && quoted[1]) return quoted[1].trim();

  const cleaned = rawQuery
    .replace(/[?!.,]+$/g, '')
    .replace(/\b(?:how many|who has|which users?|users?|accounts?|have|has|hold|holds|holding|with|this|the|that|these|access point|access entitlement|privilege|role|roles|control|incident|incidents|audit|certification|certificate|in|of|for|from|on|by|show|list|get|find|count|number of)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length >= 3 && cleaned.length <= 60) {
    return cleaned;
  }
  return null;
}

export class SchemaLinkingService {
  /**
   * Probes curated text columns to find which table/column actually contains a candidate value.
   * Only called as a tie-breaker when schema scoring is ambiguous or close.
   */
  public async probeValueAcrossTables(
    candidateValue: string,
    candidateTables?: string[]
  ): Promise<ValueProbeMatch[]> {
    const trimmed = candidateValue.trim();
    if (!trimmed || trimmed.length < 3) return [];

    const targets = metadataCatalogService.getValueProbeTargets().filter(t =>
      !candidateTables || candidateTables.length === 0 || candidateTables.includes(t.tableName)
    );
    const pattern = `%${trimmed}%`;

    const checks = targets.map(async (target): Promise<ValueProbeMatch | null> => {
      try {
        const sql = `SELECT COUNT(*)::int AS cnt FROM "${target.tableName}" WHERE "${target.columnName}"::text ILIKE $1`;
        const res = await query<{ cnt: number }>(sql, [pattern]);
        const cnt = res.rows[0]?.cnt ?? 0;
        if (cnt > 0) {
          return {
            tableName: target.tableName,
            columnName: target.columnName,
            label: target.label,
            matchCount: cnt
          };
        }
      } catch {
        // Table or column may not exist in every environment; ignore safely
      }
      return null;
    });

    const settled = await Promise.all(checks);
    return settled.filter((m): m is ValueProbeMatch => m !== null);
  }

  /**
   * Intelligently links user natural language query to the minimal relevant database sub-schema
   * using IDF-style specificity scoring, column semantics, and optional value probing.
   */
  public async linkSchema(userQuery: string): Promise<LinkedSchemaContext> {
    const cleanQuery = userQuery.toLowerCase();
    const schema = await schemaDiscoveryService.discoverSchema();
    const entities = metadataCatalogService.getBusinessEntities();

    const matchedEntities = new Set<string>();
    const tableScores: Record<string, number> = {};
    const addScore = (tableName: string, delta: number) => {
      if (!schema.tables[tableName] && Object.keys(schema.tables).length > 0) return;
      tableScores[tableName] = (tableScores[tableName] || 0) + delta;
    };

    // Build synonym -> entity keys map for IDF-style specificity weighting
    const synonymOwners = new Map<string, string[]>();
    for (const [key, entityDef] of Object.entries(entities)) {
      for (const synonym of entityDef.synonyms) {
        const norm = synonym.toLowerCase();
        const owners = synonymOwners.get(norm) || [];
        owners.push(key);
        synonymOwners.set(norm, owners);
      }
    }

    // 1. Score business synonyms (longest-match first, weighted by specificity)
    const matchedSynonyms = new Set<string>();
    const sortedSynonyms = Array.from(synonymOwners.keys()).sort((a, b) => b.length - a.length);
    for (const synonym of sortedSynonyms) {
      // Skip shorter synonym if a longer matched synonym already contains it
      let subsumed = false;
      for (const already of matchedSynonyms) {
        if (already.includes(synonym)) {
          subsumed = true;
          break;
        }
      }
      if (subsumed) continue;

      const regex = new RegExp(`\\b${synonym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (regex.test(cleanQuery)) {
        matchedSynonyms.add(synonym);
        const owners = synonymOwners.get(synonym) || [];
        const isGeneric = GENERIC_SYNONYMS.has(synonym);
        const wordBonus = synonym.includes(' ') ? 1.5 : 1.0;
        const baseWeight = isGeneric ? 2.0 : 12.0;
        const score = (baseWeight * wordBonus) / Math.max(1, owners.length);

        for (const ownerKey of owners) {
          const entityDef = entities[ownerKey];
          matchedEntities.add(ownerKey);
          addScore(entityDef.primaryTable, score);
        }
      }
    }

    // 2. Match raw table names directly if mentioned in the query (strong signal)
    for (const tableName of Object.keys(schema.tables)) {
      const simplified = tableName.replace(/^(oracle_raw_|oracle_|veyra_)/, '').replace(/_/g, ' ');
      if (
        cleanQuery.includes(tableName.toLowerCase()) ||
        (simplified.length > 4 && cleanQuery.includes(simplified.toLowerCase()))
      ) {
        addScore(tableName, 14);
      }
    }

    // 3. Score column name matches using IDF across tables (unique columns beat shared ones like "user")
    const colOwners = new Map<string, string[]>();
    for (const [tName, tInfo] of Object.entries(schema.tables)) {
      for (const colName of Object.keys(tInfo.columns)) {
        if (colName.length <= 3) continue;
        const norm = colName.toLowerCase().replace(/_/g, ' ');
        const owners = colOwners.get(norm) || [];
        owners.push(tName);
        colOwners.set(norm, owners);
      }
    }

    for (const [tName, tInfo] of Object.entries(schema.tables)) {
      for (const colName of Object.keys(tInfo.columns)) {
        if (colName.length <= 3) continue;
        const rawLower = colName.toLowerCase();
        const phraseLower = rawLower.replace(/_/g, ' ');
        const regex = new RegExp(`\\b${phraseLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (cleanQuery.includes(rawLower) || regex.test(cleanQuery)) {
          const sharedCount = (colOwners.get(phraseLower) || [tName]).length;
          const isGeneric = metadataCatalogService.isGenericSharedColumn(colName);
          const colWeight = isGeneric ? 1.0 : 8.0;
          addScore(tName, colWeight / Math.max(1, sharedCount));
        }
      }
    }

    // Sort candidate tables by score descending
    let rankedTables = Object.entries(tableScores)
      .sort((a, b) => b[1] - a[1]);

    // Tie-breaker: if top score is missing/weak OR top two tables are close, probe candidate value
    let valueProbeHints: ValueProbeMatch[] = [];
    const topScore = rankedTables[0]?.[1] ?? 0;
    const secondScore = rankedTables[1]?.[1] ?? 0;
    const isAmbiguousOrTie = rankedTables.length === 0 || topScore < 8 || (secondScore > 0 && topScore - secondScore <= 4);

    if (isAmbiguousOrTie) {
      const candidateVal = extractCandidateValuePhrase(userQuery);
      if (candidateVal) {
        const probeTables = rankedTables.length > 0
          ? Array.from(new Set([...rankedTables.slice(0, 3).map(([t]) => t), 'oracle_incident_rows', 'oracle_raw_roles']))
          : undefined;
        valueProbeHints = await this.probeValueAcrossTables(candidateVal, probeTables);
        for (const hint of valueProbeHints) {
          addScore(hint.tableName, 10);
        }
        rankedTables = Object.entries(tableScores).sort((a, b) => b[1] - a[1]);
      }
    }

    // Select top winning tables (keep prompt focused so LLM is not confused by duplicate columns)
    const matchedTableNames = new Set<string>();
    if (rankedTables.length === 0) {
      matchedTableNames.add('oracle_raw_roles');
      matchedTableNames.add('oracle_raw_users');
      matchedTableNames.add('oracle_raw_access_certifications');
    } else {
      const bestScore = rankedTables[0][1];
      for (const [tName, score] of rankedTables) {
        // Keep the winner plus any table scoring at least 40% of the winner (capped at 3 tables)
        if (matchedTableNames.size === 0 || (score >= bestScore * 0.4 && matchedTableNames.size < 3)) {
          matchedTableNames.add(tName);
        }
      }
    }

    // 4. Bridge tables only when explicitly requested
    if (matchedTableNames.has('oracle_raw_access_certifications') && cleanQuery.includes('worksheet')) {
      matchedTableNames.add('oracle_raw_certifier_worksheets');
    }

    if (matchedTableNames.has('oracle_raw_controls') && cleanQuery.includes('incident')) {
      matchedTableNames.add('oracle_control_incidents');
      matchedTableNames.add('oracle_incident_rows');
    }

    if (
      cleanQuery.includes('incident') &&
      /(detail|result|user|role|investigator|group|access|entitlement|priority|state|lifecycle|conflict)/i.test(cleanQuery)
    ) {
      matchedTableNames.add('oracle_incident_rows');
    }

    // Traverse verified relationships between selected tables
    const relevantRelationships: VerifiedRelationship[] = [];
    const tableList = Array.from(matchedTableNames);

    for (let i = 0; i < tableList.length; i++) {
      for (let j = i + 1; j < tableList.length; j++) {
        const rel = await metadataCatalogService.findRelationship(tableList[i], tableList[j]);
        if (rel) {
          relevantRelationships.push(rel);
        }
      }
    }

    // 5. Construct selected table details & compact formatted prompt schema with column semantics
    const tableDetails: LinkedSchemaContext['tableDetails'] = {};
    const promptLines: string[] = [];

    for (const tableName of matchedTableNames) {
      const tInfo = schema.tables[tableName];
      if (!tInfo) continue;

      const entityKey = Object.keys(entities).find(k => entities[k].primaryTable === tableName);
      const desc = entityKey ? entities[entityKey].description : `PostgreSQL database table ${tableName}`;

      const cols = Object.values(tInfo.columns)
        .filter(c => !metadataCatalogService.isSensitiveColumn(c.name, tableName))
        .map(c => ({
          name: c.name,
          dataType: c.dataType,
          isPrimaryKey: c.isPrimaryKey,
          isForeignKey: c.isForeignKey,
          isNullable: c.isNullable,
          description: metadataCatalogService.getColumnSemantic(tableName, c.name)
        }));

      tableDetails[tableName] = {
        tableName,
        description: desc,
        columns: cols
      };

      promptLines.push(`TABLE: "${tableName}" (${desc})`);
      promptLines.push(`  COLUMNS:`);
      for (const col of cols) {
        const pk = col.isPrimaryKey ? ' [PRIMARY KEY]' : '';
        const fk = col.isForeignKey ? ' [FOREIGN KEY]' : '';
        const nul = col.isNullable ? '' : ' NOT NULL';
        const sem = col.description ? ` — ${col.description}` : '';
        promptLines.push(`    - "${col.name}": ${col.dataType}${pk}${fk}${nul}${sem}`);
      }
    }

    if (valueProbeHints.length > 0) {
      promptLines.push(`\nVERIFIED VALUE MATCHES (use these exact table/column names first):`);
      for (const m of valueProbeHints) {
        promptLines.push(`  - Matched ${m.matchCount} row(s) in "${m.tableName}"."${m.columnName}" (${m.label})`);
      }
    }

    if (relevantRelationships.length > 0) {
      promptLines.push(`\nVERIFIED RELATIONSHIPS & JOIN PATHS:`);
      for (const r of relevantRelationships) {
        promptLines.push(`  - "${r.sourceTable}"."${r.sourceColumn}" = "${r.targetTable}"."${r.targetColumn}" (${r.description})`);
      }
    }

    return {
      matchedEntities: Array.from(matchedEntities),
      selectedTables: Array.from(matchedTableNames),
      tableScores,
      valueProbeHints,
      tableDetails,
      relevantRelationships,
      formattedPromptSchema: promptLines.join('\n')
    };
  }
}

export const schemaLinkingService = new SchemaLinkingService();
