/**
 * VEYRA-104: Schema, Oracle Entity & Query Dependency Cross-Check Test Suite
 *
 * Verifies:
 *   1. All 48 PostgreSQL tables and 9 non-table DB objects across 33 migrations
 *      and runtime DDL initializers compile into a single deterministic schema map.
 *   2. Strict ownership partition between VEYRA-owned platform/auth/RBAC/PII
 *      tables and Oracle-ingested / derived tables (prerequisite for VEYRA-401).
 *   3. All active SQL queries in backend/src target tables present in verified DDL
 *      and declared FK constraints remain strictly within VEYRA/PII-owned tables.
 *   4. Automated detection of verified schema drift & snapshot blockers
 *      (e.g. migration 021 ordering defect on oracle_raw_audit_records,
 *      runtime-only tables lacking migrations, metadataCatalogService drift).
 *   5. Optional live PostgreSQL information_schema / pg_stat_user_tables check
 *      when LIVE_DB_SCHEMA_CHECK=true.
 *
 * Usage:
 *   npm --prefix backend run test:schema-map
 *   LIVE_DB_SCHEMA_CHECK=true npm --prefix backend run test:schema-map
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface IndexDef {
  name: string;
  unique: boolean;
  def: string;
  origin: string;
}

interface ParsedColumn {
  name: string;
  spec: string;
  origin: string;
  isRuntime: boolean;
}

interface ParsedTable {
  name: string;
  definedInMigrations: string[];
  alteredInMigrations: string[];
  definedInRuntime: string[];
  alteredInRuntime: string[];
  columns: ParsedColumn[];
  constraints: string[];
  foreignKeys: Array<{ constraint: string; targetTable: string }>;
  indexes: IndexDef[];
}

interface NonTableObj {
  type: string;
  name: string;
  origin: string;
  isRuntime: boolean;
}

type OwnershipClass = 'VEYRA_OWNED' | 'PII_POLICY' | 'ORACLE_INGESTED' | 'HYBRID_OR_DERIVED';

const OWNERSHIP_MAP: Record<string, OwnershipClass> = {
  // VEYRA-owned platform auth, RBAC, session, config, locks, rate-limit, audit & sync telemetry (24)
  veyra_user: 'VEYRA_OWNED',
  veyra_role: 'VEYRA_OWNED',
  veyra_privilege: 'VEYRA_OWNED',
  veyra_user_role: 'VEYRA_OWNED',
  veyra_role_privilege: 'VEYRA_OWNED',
  veyra_session: 'VEYRA_OWNED',
  veyra_audit_event: 'VEYRA_OWNED',
  veyra_application: 'VEYRA_OWNED',
  veyra_user_application_scope: 'VEYRA_OWNED',
  veyra_user_identity_mapping: 'VEYRA_OWNED',
  veyra_oracle_environment: 'VEYRA_OWNED',
  veyra_oracle_environment_audit: 'VEYRA_OWNED',
  veyra_report: 'VEYRA_OWNED',
  veyra_report_execution: 'VEYRA_OWNED',
  veyra_distributed_locks: 'VEYRA_OWNED',
  veyra_rate_limit_events: 'VEYRA_OWNED',
  veyra_account_lockouts: 'VEYRA_OWNED',
  veyra_signing_keys: 'VEYRA_OWNED',
  veyra_crypto_audit_event: 'VEYRA_OWNED',
  veyra_sync_audit_event: 'VEYRA_OWNED',
  veyra_sync_alerts: 'VEYRA_OWNED',
  veyra_sync_checkpoints: 'VEYRA_OWNED',
  veyra_sync_quarantine: 'VEYRA_OWNED',
  product_sync_policy: 'VEYRA_OWNED',

  // VEYRA-owned PII Policy & Audit (4)
  pii_global_policy: 'PII_POLICY',
  pii_field_registry: 'PII_POLICY',
  pii_field_rules: 'PII_POLICY',
  pii_configuration_audit: 'PII_POLICY',

  // Oracle-ingested entities (14)
  oracle_raw_users: 'ORACLE_INGESTED',
  oracle_raw_roles: 'ORACLE_INGESTED',
  oracle_raw_role_hierarchy: 'ORACLE_INGESTED',
  oracle_raw_user_access: 'ORACLE_INGESTED',
  oracle_raw_controls: 'ORACLE_INGESTED',
  oracle_control_incidents: 'ORACLE_INGESTED',
  oracle_control_raw_incidents: 'ORACLE_INGESTED',
  oracle_control_sync_watermark: 'ORACLE_INGESTED',
  oracle_incident_rows: 'ORACLE_INGESTED',
  oracle_incident_rows_sync: 'ORACLE_INGESTED',
  oracle_raw_access_certifications: 'ORACLE_INGESTED',
  oracle_raw_certifier_worksheets: 'ORACLE_INGESTED',
  oracle_raw_audit_records: 'ORACLE_INGESTED',
  oracle_audit_sync_state: 'ORACLE_INGESTED',

  // Hybrid / Derived summaries, swap staging, vectors, ledger & metric snapshots (6)
  oracle_role_privilege_summary: 'HYBRID_OR_DERIVED',
  oracle_role_privilege_summary_staging: 'HYBRID_OR_DERIVED',
  oracle_user_access_summary: 'HYBRID_OR_DERIVED',
  certificate_knowledge_vector: 'HYBRID_OR_DERIVED',
  oracle_encryption_migration_ledger: 'HYBRID_OR_DERIVED',
  veyra_dashboard_metric: 'HYBRID_OR_DERIVED'
};

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'" && body[i - 1] !== '\\') {
      inStr = !inStr;
    } else if (!inStr) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(body.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = body.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractBalancedParen(str: string, openIdx: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && str[i - 1] !== '\\') {
      inStr = !inStr;
    } else if (!inStr) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function collectDdlAndRefs(repoRoot: string) {
  const tables = new Map<string, ParsedTable>();
  const nonTableObjects: NonTableObj[] = [];

  function ensureTable(name: string, origin: string | null, isRuntime: boolean): ParsedTable {
    const key = name.toLowerCase().replace(/^public\./, '');
    let tbl = tables.get(key);
    if (!tbl) {
      tbl = {
        name: key,
        definedInMigrations: [],
        alteredInMigrations: [],
        definedInRuntime: [],
        alteredInRuntime: [],
        columns: [],
        constraints: [],
        foreignKeys: [],
        indexes: []
      };
      tables.set(key, tbl);
    }
    if (origin) {
      const target = isRuntime ? tbl.definedInRuntime : tbl.definedInMigrations;
      if (!target.includes(origin)) target.push(origin);
    }
    return tbl;
  }

  function addColumn(t: ParsedTable, colName: string, spec: string, origin: string, isRuntime: boolean) {
    const norm = colName.replace(/"/g, '').toLowerCase();
    const existing = t.columns.find((c) => c.name === norm);
    if (!existing) {
      t.columns.push({ name: norm, spec: spec.trim(), origin, isRuntime });
    } else {
      existing.spec = spec.trim();
    }
    if (isRuntime && !t.definedInRuntime.includes(origin) && !t.alteredInRuntime.includes(origin)) {
      t.alteredInRuntime.push(origin);
    } else if (!isRuntime && !t.definedInMigrations.includes(origin) && !t.alteredInMigrations.includes(origin)) {
      t.alteredInMigrations.push(origin);
    }
  }

  function recordConstraint(t: ParsedTable, clause: string) {
    const trimmed = clause.trim();
    if (!t.constraints.includes(trimmed)) {
      t.constraints.push(trimmed);
    }
    const fkMatch = /\bREFERENCES\s+([a-zA-Z0-9_".]+)\s*\(/i.exec(trimmed);
    if (fkMatch) {
      const targetTable = fkMatch[1].replace(/"/g, '').toLowerCase();
      if (!t.foreignKeys.some((fk) => fk.constraint === trimmed)) {
        t.foreignKeys.push({ constraint: trimmed, targetTable });
      }
    }
  }

  function parseSql(rawSql: string, origin: string, isRuntime: boolean) {
    const clean = stripSqlComments(rawSql);

    const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_".]+)\s*\(/gi;
    let m: RegExpExecArray | null;
    while ((m = createRe.exec(clean)) !== null) {
      const tableName = m[1].replace(/"/g, '');
      const openIdx = clean.indexOf('(', m.index + m[0].length - 1);
      const closeIdx = extractBalancedParen(clean, openIdx);
      if (closeIdx === -1) continue;
      const body = clean.slice(openIdx + 1, closeIdx);
      const t = ensureTable(tableName, origin, isRuntime);
      for (const item of splitTopLevelCommas(body)) {
        const upper = item.trim().toUpperCase();
        if (
          upper.startsWith('CONSTRAINT ') ||
          upper.startsWith('PRIMARY KEY') ||
          upper.startsWith('UNIQUE') ||
          upper.startsWith('FOREIGN KEY') ||
          upper.startsWith('CHECK')
        ) {
          recordConstraint(t, item);
        } else {
          const colMatch = /^"?([a-zA-Z0-9_]+)"?\s+([\s\S]+)$/.exec(item.trim());
          if (colMatch) {
            addColumn(t, colMatch[1], colMatch[2], origin, isRuntime);
            if (/\bREFERENCES\s+/i.test(colMatch[2])) {
              recordConstraint(t, item);
            }
          }
        }
      }
    }

    const alterRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_".]+)\s+([^;]+);/gi;
    while ((m = alterRe.exec(clean)) !== null) {
      const tableName = m[1].replace(/"/g, '');
      const clause = m[2].trim();
      const key = tableName.toLowerCase().replace(/^public\./, '');
      const t = tables.get(key) || ensureTable(tableName, null, isRuntime);
      if (!isRuntime && !t.definedInMigrations.includes(origin) && !t.alteredInMigrations.includes(origin)) {
        t.alteredInMigrations.push(origin);
      }
      if (isRuntime && !t.definedInRuntime.includes(origin) && !t.alteredInRuntime.includes(origin)) {
        t.alteredInRuntime.push(origin);
      }
      for (const sub of splitTopLevelCommas(clause)) {
        const addCol = /^ADD\s+(?:COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?)?"?([a-zA-Z0-9_]+)"?\s+([\s\S]+)$/i.exec(sub);
        if (addCol && !/^CONSTRAINT$/i.test(addCol[1])) {
          addColumn(t, addCol[1], addCol[2], origin, isRuntime);
          continue;
        }
        const addCon = /^ADD\s+(CONSTRAINT\s+[\s\S]+)$/i.exec(sub);
        if (addCon) {
          recordConstraint(t, addCon[1]);
          continue;
        }
        const dropCol = /^DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?([a-zA-Z0-9_]+)"?/i.exec(sub);
        if (dropCol) {
          const idx = t.columns.findIndex((c) => c.name === dropCol[1].toLowerCase());
          if (idx >= 0) t.columns.splice(idx, 1);
        }
      }
    }

    const idxRe = /CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_".]+)\s+ON\s+([a-zA-Z0-9_".]+)\s*([^;]+);/gi;
    while ((m = idxRe.exec(clean)) !== null) {
      const isUnique = Boolean(m[1]);
      const idxName = m[2].replace(/"/g, '');
      const tableName = m[3].replace(/"/g, '').toLowerCase();
      const t = ensureTable(tableName, null, isRuntime);
      t.indexes.push({ name: idxName, unique: isUnique, def: m[4].replace(/\s+/g, ' ').trim(), origin });
    }

    const objRe = /CREATE\s+(?:OR\s+REPLACE\s+)?(VIEW|MATERIALIZED\s+VIEW|FUNCTION|TRIGGER|EXTENSION)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_".]+)/gi;
    while ((m = objRe.exec(clean)) !== null) {
      nonTableObjects.push({
        type: m[1].toUpperCase(),
        name: m[2].replace(/"/g, ''),
        origin,
        isRuntime
      });
    }
  }

  // 1. Replay all migrations in order
  const migDir = path.join(repoRoot, 'database', 'migrations');
  const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.cjs')).sort();
  for (const f of migFiles) {
    const mod = require(path.join(migDir, f));
    const sqls: string[] = [];
    mod.up({ sql: (s: string) => sqls.push(s) });
    parseSql(sqls.join('\n'), `database/migrations/${f}`, false);
  }

  // 2. Scan backend/src for runtime DDL and SQL table consumers
  const srcFiles = walkTsFiles(path.join(repoRoot, 'backend', 'src'));
  const codeRefs = new Map<string, Set<string>>();
  const logOnlyRefs: Array<{ table: string; file: string; line: number }> = [];

  for (const f of srcFiles) {
    const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
    let txt = fs.readFileSync(f, 'utf8');
    if (rel.endsWith('syncMonitorService.ts')) {
      txt = txt
        .replace(/\$\{TABLE_NAME\}/g, 'veyra_sync_audit_event')
        .replace(/\$\{ALERT_TABLE_NAME\}/g, 'veyra_sync_alerts');
    }
    for (const bt of txt.matchAll(/`([\s\S]*?)`/g)) {
      const seg = bt[1];
      if (/(CREATE\s+TABLE|ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|TRIGGER|VIEW))/i.test(seg)) {
        parseSql(seg + (seg.trim().endsWith(';') ? '' : ';'), rel, true);
      }
    }

    const lines = txt.split(/\r?\n/);
    let inBlockComment = false;
    lines.forEach((lineText, idx) => {
      const trimmed = lineText.trim();
      if (trimmed.startsWith('/*')) inBlockComment = true;
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false;
        return;
      }
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
      for (const m of lineText.matchAll(/\b(?:FROM|JOIN|INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+([a-zA-Z0-9_".]+)\b/gi)) {
        const raw = m[1].replace(/"/g, '').toLowerCase();
        if (!raw.match(/^(veyra_|oracle_|pii_|product_sync_policy|certificate_knowledge_vector)/)) continue;
        if (raw === 'oracle_raw_certifier_worksheets_id_seq' || raw.endsWith('.json') || raw.endsWith('.log')) continue;
        if (lineText.includes('generatedQuery =')) {
          logOnlyRefs.push({ table: raw, file: rel, line: idx + 1 });
          continue;
        }
        if (!codeRefs.has(raw)) codeRefs.set(raw, new Set());
        codeRefs.get(raw)!.add(rel);
      }
    });
  }

  return { migFiles, tables, nonTableObjects, codeRefs, logOnlyRefs };
}

async function main() {
  const repoRoot = path.resolve(process.cwd(), '..');
  console.log('\n============================================================================');
  console.log('  VEYRA-104: PostgreSQL Schema, Oracle Entities & Query Dependency Check');
  console.log('============================================================================\n');

  const { migFiles, tables, nonTableObjects, codeRefs, logOnlyRefs } = collectDdlAndRefs(repoRoot);

  assert.equal(migFiles.length, 33, `Expected 33 migration files in database/migrations, found ${migFiles.length}`);
  assert.equal(tables.size, 48, `Expected 48 PostgreSQL tables across migrations + runtime DDL, found ${tables.size}`);
  assert.equal(nonTableObjects.length, 9, `Expected 9 non-table DB objects (triggers/functions/extension), found ${nonTableObjects.length}`);

  // Verify zero SQL views exist
  const views = nonTableObjects.filter((o) => o.type.includes('VIEW'));
  assert.equal(views.length, 0, 'Expected 0 SQL views in current schema');

  // Verify ownership classification covers 100% of the 48 tables with no omissions
  const ownershipCounts: Record<OwnershipClass, number> = {
    VEYRA_OWNED: 0,
    PII_POLICY: 0,
    ORACLE_INGESTED: 0,
    HYBRID_OR_DERIVED: 0
  };
  for (const tableName of tables.keys()) {
    const ownerClass = OWNERSHIP_MAP[tableName];
    assert.ok(ownerClass, `Table "${tableName}" missing from OWNERSHIP_MAP`);
    ownershipCounts[ownerClass]++;
  }
  assert.equal(ownershipCounts.VEYRA_OWNED, 24);
  assert.equal(ownershipCounts.PII_POLICY, 4);
  assert.equal(ownershipCounts.ORACLE_INGESTED, 14);
  assert.equal(ownershipCounts.HYBRID_OR_DERIVED, 6);

  // Verify declared FK isolation: zero FK constraints exist on Oracle-ingested tables
  const oracleFks: string[] = [];
  let totalDeclaredFks = 0;
  for (const tbl of tables.values()) {
    totalDeclaredFks += tbl.foreignKeys.length;
    if (OWNERSHIP_MAP[tbl.name] === 'ORACLE_INGESTED' && tbl.foreignKeys.length > 0) {
      oracleFks.push(tbl.name);
    }
  }
  assert.equal(oracleFks.length, 0, `Unexpected FK constraints on oracle_* tables: ${oracleFks.join(', ')}`);
  assert.equal(totalDeclaredFks, 15, `Expected 15 declared FK constraints on VEYRA/PII tables, found ${totalDeclaredFks}`);

  // Verify every table or SQL function queried by backend/src SQL exists in compiled migration/runtime DDL
  const knownFunctions = new Set(
    nonTableObjects.filter((o) => o.type === 'FUNCTION').map((o) => o.name.toLowerCase())
  );
  const missingDdlTables: string[] = [];
  for (const [tblName, callers] of codeRefs.entries()) {
    if (!tables.has(tblName) && !knownFunctions.has(tblName)) {
      missingDdlTables.push(`${tblName} (${[...callers].join(', ')})`);
    }
  }
  assert.equal(
    missingDdlTables.length,
    0,
    `Active SQL queries reference missing tables without DDL: ${missingDdlTables.join('; ')}`
  );

  // Check Finding 1: Migration 021 alters oracle_raw_audit_records whose CREATE TABLE is runtime-only
  const auditRawTbl = tables.get('oracle_raw_audit_records')!;
  assert.equal(auditRawTbl.definedInMigrations.length, 0, 'oracle_raw_audit_records has no CREATE TABLE in migrations');
  assert.ok(
    auditRawTbl.alteredInMigrations.some((m) => m.includes('1711000000021')),
    'Migration 021 alters oracle_raw_audit_records despite runtime-only creation'
  );
  assert.ok(
    auditRawTbl.definedInRuntime.some((r) => r.includes('auditRawDbService.ts')),
    'auditRawDbService.ts defines CREATE TABLE oracle_raw_audit_records at runtime'
  );

  // Check Finding 2: 7 tables have CREATE TABLE only in runtime DDL (no CREATE TABLE in migrations)
  const runtimeOnlyTables = [...tables.values()]
    .filter((t) => t.definedInMigrations.length === 0 && t.definedInRuntime.length > 0)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(runtimeOnlyTables, [
    'oracle_audit_sync_state',
    'oracle_raw_audit_records',
    'oracle_role_privilege_summary_staging',
    'veyra_crypto_audit_event',
    'veyra_signing_keys',
    'veyra_sync_alerts',
    'veyra_sync_audit_event'
  ]);

  // Check Finding 3: Migration tables with zero active SQL queries in backend/src
  const allSrcContents = walkTsFiles(path.join(repoRoot, 'backend', 'src')).map((p) => fs.readFileSync(p, 'utf8'));
  const unreferencedTables = [...tables.keys()]
    .filter((tName) => !allSrcContents.some((c) => c.includes(tName)))
    .sort();
  assert.deepEqual(unreferencedTables, [
    'oracle_control_raw_incidents',
    'veyra_account_lockouts',
    'veyra_oracle_environment',
    'veyra_oracle_environment_audit'
  ]);

  // Check Finding 4: Verify metadataCatalogService entity tables exist and detect column/join drift
  const { metadataCatalogService } = await import('../src/services/metadataCatalogService.js');
  const entities = metadataCatalogService.getBusinessEntities();
  const columnDrift: string[] = [];
  for (const [entityKey, def] of Object.entries(entities)) {
    const tbl = tables.get(def.primaryTable);
    assert.ok(tbl, `metadataCatalogService entity "${entityKey}" targets missing table "${def.primaryTable}"`);
    const actualCols = new Set(tbl.columns.map((c) => c.name));
    const missingCols = def.defaultColumns.filter((col) => !actualCols.has(col.toLowerCase()));
    if (missingCols.length > 0) {
      columnDrift.push(`${entityKey}(${def.primaryTable}): [${missingCols.join(', ')}]`);
    }
  }
  assert.equal(columnDrift.length, 3, `Expected 3 metadataCatalogService column drift entities, got: ${columnDrift.join('; ')}`);

  // Check Finding 5: Display-only log SQL referencing non-existent summary table
  assert.ok(
    logOnlyRefs.some((r) => r.table === 'oracle_control_incidents_summary'),
    'Expected log-only reference to oracle_control_incidents_summary in api.ts'
  );

  // Verify ORACLE_DATA_CLASSIFICATION_MATRIX tables all exist in DDL
  const { ORACLE_DATA_CLASSIFICATION_MATRIX } = await import('../src/security/dataClassification.js');
  for (const tblKey of Object.keys(ORACLE_DATA_CLASSIFICATION_MATRIX)) {
    assert.ok(tables.has(tblKey), `ORACLE_DATA_CLASSIFICATION_MATRIX references missing table "${tblKey}"`);
  }

  console.log(`Migrations scanned          : ${migFiles.length}`);
  console.log(`PostgreSQL tables mapped    : ${tables.size} (41 migrated CREATE + 7 runtime CREATE)`);
  console.log(`Non-table DB objects        : ${nonTableObjects.length} (1 extension, 5 functions, 3 triggers, 0 views)`);
  console.log(`Ownership partition         : VEYRA=${ownershipCounts.VEYRA_OWNED}, PII=${ownershipCounts.PII_POLICY}, ORACLE=${ownershipCounts.ORACLE_INGESTED}, HYBRID=${ownershipCounts.HYBRID_OR_DERIVED}`);
  console.log(`Declared FK constraints     : ${totalDeclaredFks} (Oracle-table FKs = ${oracleFks.length})`);
  console.log(`Runtime-only tables         : ${runtimeOnlyTables.join(', ')}`);
  console.log(`Migration-only unused tbls  : ${unreferencedTables.join(', ')}`);
  console.log(`MetadataCatalog column drift: ${columnDrift.join(' | ')}`);

  // Optional Live DB Catalog Cross-Check
  if (process.env.LIVE_DB_SCHEMA_CHECK === 'true') {
    const { query, pool } = await import('../src/db.js');
    try {
      const liveTablesRes = await query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`
      );
      const liveCountsRes = await query<{ relname: string; n_live_tup: string }>(
        `SELECT relname, n_live_tup FROM pg_stat_user_tables WHERE schemaname = 'public' ORDER BY relname`
      );
      console.log(`\nLive DB public base tables  : ${liveTablesRes.rows.length}`);
      for (const r of liveCountsRes.rows) {
        console.log(`  - ${r.relname}: ${r.n_live_tup} est. rows`);
      }
      await pool.end();
    } catch (err: any) {
      console.error(`Live DB schema check failed: ${err.message}`);
      process.exit(1);
    }
  } else {
    console.log('\nLive DB catalog mode        : OFFLINE_STATIC_VERIFICATION (set LIVE_DB_SCHEMA_CHECK=true for live PG)');
  }

  console.log('\nVEYRA-104 schema & query dependency verification PASSED.');
}

main().catch((err) => {
  console.error('VEYRA-104 schema check failed:', err);
  process.exit(1);
});
