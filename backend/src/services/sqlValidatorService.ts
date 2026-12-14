import crypto from 'node:crypto';
import nodeSqlParser from 'node-sql-parser';
import { schemaDiscoveryService } from './schemaDiscoveryService.js';
import { metadataCatalogService } from './metadataCatalogService.js';

const ParserClass =
  (nodeSqlParser as any).Parser ||
  (nodeSqlParser as any).default?.Parser ||
  (nodeSqlParser as any);

export const MAX_AI_SQL_ROWS = 100;

export const AI_SQL_ALLOWED_TABLES = new Set([
  'oracle_raw_users',
  'oracle_raw_roles',
  'oracle_raw_role_hierarchy',
  'oracle_raw_controls',
  'oracle_control_incidents',
  'oracle_raw_access_certifications',
  'oracle_raw_certifier_worksheets',
  'oracle_raw_audit_records',
  'oracle_raw_user_access',
  'oracle_incident_rows',
  'oracle_role_privilege_summary',
  'veyra_report',
  'veyra_report_execution'
]);

const AI_SQL_FALLBACK_COLUMNS: Record<string, Set<string>> = {
  oracle_raw_users: new Set([
    'id', 'environment_host', 'username', 'display_name', 'email', 'is_active',
    'user_category', 'raw_user', 'assigned_roles_count', 'role_names_text',
    'last_synced_at', 'created_at', 'updated_at'
  ]),
  oracle_raw_roles: new Set([
    'id', 'environment_host', 'role_code', 'role_name', 'category', 'is_custom',
    'member_count', 'raw_role', 'last_synced_at', 'created_at', 'updated_at'
  ]),
  oracle_raw_role_hierarchy: new Set([
    'id', 'environment_host', 'parent_role_name', 'parent_role_type',
    'child_role_name', 'child_role_type', 'role_code', 'category',
    'relationship_type', 'last_synced_at', 'created_at'
  ]),
  oracle_raw_controls: new Set([
    'id', 'environment_host', 'control_id', 'name', 'state', 'status', 'type',
    'control_type', 'oracle_last_run_date', 'oracle_last_update_date',
    'created_at', 'updated_at'
  ]),
  oracle_control_incidents: new Set([
    'id', 'environment_host', 'control_id', 'control_name', 'total_incidents',
    'assigned_incidents', 'accepted_incidents', 'remediate_incidents',
    'resolved_incidents', 'last_oracle_update_date', 'last_synced_at',
    'sync_status', 'created_at', 'updated_at'
  ]),
  oracle_raw_access_certifications: new Set([
    'id', 'environment_host', 'certification_id', 'certification_name', 'type',
    'status', 'percent_complete', 'due_date', 'creation_date', 'owner_name',
    'manager_name', 'certifier_name', 'last_synced_at', 'created_at', 'updated_at'
  ]),
  oracle_raw_certifier_worksheets: new Set([
    'id', 'environment_host', 'certification_id', 'certification_name',
    'user_name', 'role_name', 'role_code', 'certifier_name',
    'certified_manager', 'direct_manager', 'business_unit', 'location',
    'action', 'comments', 'last_synced_at', 'created_at', 'updated_at'
  ]),
  oracle_raw_audit_records: new Set([
    'id', 'environment_host', 'product', 'business_object', 'record_unique_hash',
    'event_timestamp', 'username', 'event_type', 'created_at'
  ]),
  oracle_raw_user_access: new Set([
    'id', 'environment_host', 'username', 'user_category', 'first_name',
    'last_name', 'display_name', 'email', 'active', 'role_name', 'role_code',
    'auto_provisioned', 'person_id', 'person_number', 'department', 'job',
    'business_unit', 'location', 'manager', 'last_synced_at'
  ]),
  oracle_incident_rows: new Set([
    'id', 'environment_host', 'control_id', 'control_name', 'ord', 'result_id',
    'status', 'state', 'lifecycle', 'priority', 'global_user', 'role_name',
    'access_entitlement', 'access_point_name', 'access_point_type',
    'grouping_value', 'group_name', 'data_source', 'incident_information',
    'created_by', 'investigator', 'last_updated_by'
  ]),
  oracle_role_privilege_summary: new Set([
    'id', 'environment_host', 'role_code', 'role_name', 'direct_count',
    'indirect_count', 'total_count', 'last_synced_at'
  ]),
  // Report metadata. 'download_url' and 'file_location' are deliberately omitted:
  // they are internal server paths with no analytical value, and surfacing them in a
  // chat answer would hand out fetchable links to generated report files.
  veyra_report: new Set([
    'id', 'report_id', 'report_name', 'report_type', 'category', 'status', 'format',
    'size_bytes', 'generated_by', 'user_id', 'scope_type', 'scope_id',
    'application_scope', 'is_mock', 'generated_at', 'created_at', 'updated_at'
  ]),
  veyra_report_execution: new Set([
    'id', 'report_id', 'requested_by', 'user_id', 'started_at', 'completed_at',
    'status', 'error_message', 'execution_duration_ms', 'created_at', 'updated_at'
  ])
};

const BLOCKED_SENSITIVE_COLUMNS = new Set([
  'password_hash',
  'password',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'session_secret',
  'encryption_key',
  'private_pem',
  'public_pem',
  'api_key',
  'raw_incidents',
  'is_encrypted',
  // Internal server paths to generated report files: no analytical value, and a chat
  // answer is not the place to hand out fetchable links. Note this blocks explicit
  // references only; the column walk skips '*', so SELECT * still returns them.
  'download_url',
  'file_location'
]);

export const ALLOWED_SQL_FUNCTIONS = new Set([
  'count',
  'sum',
  'avg',
  'min',
  'max',
  'coalesce',
  'nullif',
  'lower',
  'upper',
  'trim',
  'btrim',
  'ltrim',
  'rtrim',
  'length',
  'char_length',
  'substring',
  'substr',
  'cast',
  'extract',
  'date_trunc',
  'to_char',
  'to_date',
  'greatest',
  'least',
  'abs',
  'round',
  'ceil',
  'floor',
  'now',
  'current_date',
  'jsonb_array_length',
  'jsonb_extract_path_text',
  'array_agg',
  'string_agg'
]);

export interface SqlValidationResult {
  isValid: boolean;
  sanitizedSql: string;
  tablesUsed: string[];
  columnsUsed: string[];
  rejectionReason?: string;
  hasAggregation: boolean;
  queryTemplateId?: string;
  maxRowsApplied?: number;
}

export function computeQueryTemplateId(sql: string): string {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  return `q_${crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`;
}

function failValidation(
  reason: string,
  tablesUsed: string[] = [],
  columnsUsed: string[] = []
): SqlValidationResult {
  return {
    isValid: false,
    sanitizedSql: '',
    tablesUsed,
    columnsUsed,
    rejectionReason: reason,
    hasAggregation: false
  };
}

function extractAstFunctionName(node: any): string {
  if (!node) return '';
  if (typeof node.name === 'string') return node.name.toLowerCase();
  if (node.name && typeof node.name === 'object') {
    if (Array.isArray(node.name.name)) {
      return node.name.name.map((n: any) => String(n?.value || n || '')).join('.').toLowerCase();
    }
    if (typeof node.name.value === 'string') return node.name.value.toLowerCase();
  }
  return '';
}

export class SqlValidatorService {
  private parser: any;

  constructor() {
    this.parser = new ParserClass();
  }

  /**
   * Strictly validates and sanitizes dynamic SQL via full AST inspection +
   * schema/table/column/function allowlists before database execution (VEYRA-503).
   */
  public async validateAndSanitizeSql(rawSql: string): Promise<SqlValidationResult> {
    if (!rawSql || typeof rawSql !== 'string') {
      return failValidation('Security Violation: SQL query must be a non-empty string.');
    }

    const cleanSql = rawSql.trim().replace(/;+\s*$/, '');
    if (!cleanSql) {
      return failValidation('Security Violation: Empty SQL query rejected.');
    }
    if (cleanSql.length > 4000) {
      return failValidation('Security Violation: SQL query exceeds maximum permitted length (4000 chars).');
    }

    // 1. Reject comments, stacked statements, locking clauses, and mutating/DDL/system keywords
    if (/--|\/\*/.test(cleanSql)) {
      return failValidation('Security Violation: SQL comments are strictly prohibited.');
    }
    if (cleanSql.includes(';')) {
      return failValidation('Security Violation: Multiple stacked SQL queries in a single request are forbidden.');
    }

    const forbiddenKeywords = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|EXECUTE|EXEC|CREATE|REINDEX|VACUUM|COMMENT|EXPLAIN|COPY|CALL|DO|LOCK|SET|SHOW|PREPARE|DEALLOCATE|ANALYZE|LISTEN|NOTIFY|PG_SLEEP|PG_READ_FILE|PG_READ_BINARY_FILE|PG_LS_DIR|PG_TERMINATE_BACKEND|PG_CANCEL_BACKEND|LO_IMPORT|LO_EXPORT|DBLINK|SET_CONFIG|CURRENT_SETTING|QUERY_TO_XML|FOR\s+UPDATE|FOR\s+SHARE|INTO\s+OUTFILE|INTO\s+TEMP)\b/i;
    if (forbiddenKeywords.test(cleanSql)) {
      return failValidation('Security Violation: Destructive, locking, mutating, or administrative SQL operations are strictly forbidden.');
    }

    // 2. Mandatory PostgreSQL AST parse (no permissive fallback when AST fails!)
    let ast: any;
    try {
      ast = this.parser.astify(cleanSql, { database: 'postgresql' });
    } catch (parseErr: any) {
      return failValidation(`Security Violation: SQL failed strict AST validation (${parseErr?.message || 'syntax error'}).`);
    }

    const astArray = Array.isArray(ast) ? ast : [ast];
    if (astArray.length !== 1 || !astArray[0]) {
      return failValidation('Security Violation: Exactly one single SELECT AST statement is permitted.');
    }

    const rootAst = astArray[0];
    if (String(rootAst.type || '').toLowerCase() !== 'select') {
      return failValidation(
        `Security Violation: AST root operation "${String(rootAst.type || 'unknown')}" is not permitted. Only "select" is allowed.`
      );
    }

    // Load live discovered schema when DB is reachable; fall back to known table columns cleanly when offline
    let discoveredTables: Record<string, any> = {};
    try {
      const schema = await schemaDiscoveryService.discoverSchema();
      discoveredTables = schema.tables || {};
    } catch {
      discoveredTables = {};
    }

    // 3. Recursive AST traversal: CTEs, UNION branches, subqueries, tables, columns, functions
    const cteNames = new Set<string>();
    const selectAliases = new Set<string>();
    const tableAliasToRealTable = new Map<string, string>();
    const tablesUsed: string[] = [];
    const columnsUsed: string[] = [];
    let hasAggregation = false;
    let rejection: string | null = null;

    const visitAstNode = (node: any, depth = 0): void => {
      if (rejection || !node || typeof node !== 'object' || depth > 25) return;

      if (Array.isArray(node)) {
        for (const item of node) {
          visitAstNode(item, depth + 1);
          if (rejection) return;
        }
        return;
      }

      // Check statement type on any subquery / CTE / union node
      if (node.type && ['insert', 'update', 'delete', 'drop', 'alter', 'create', 'truncate', 'replace', 'set', 'lock', 'call'].includes(String(node.type).toLowerCase())) {
        rejection = `Security Violation: Nested "${node.type}" operation is prohibited inside SELECT queries.`;
        return;
      }

      if (node.into?.expr || node.into?.position) {
        rejection = 'Security Violation: SELECT INTO clauses are strictly forbidden.';
        return;
      }
      if (node.locking_read) {
        rejection = 'Security Violation: Row-locking SELECT clauses are prohibited.';
        return;
      }

      // Collect CTE names cleanly
      if (Array.isArray(node.with)) {
        for (const cte of node.with) {
          const cteName = String(cte?.name?.value || cte?.name || '').toLowerCase();
          if (cteName) cteNames.add(cteName);
          if (cte?.stmt) visitAstNode(cte.stmt, depth + 1);
          if (rejection) return;
        }
      }

      // Inspect SELECT projection aliases
      if (node.type === 'select' && Array.isArray(node.columns)) {
        for (const colItem of node.columns) {
          if (typeof colItem?.as === 'string' && colItem.as.trim()) {
            selectAliases.add(colItem.as.trim().toLowerCase());
          }
        }
      }

      // Validate FROM / JOIN targets
      if (node.type === 'select' && Array.isArray(node.from)) {
        for (const fromEntry of node.from) {
          if (fromEntry?.expr?.ast) {
            visitAstNode(fromEntry.expr.ast, depth + 1);
            if (fromEntry.as) tableAliasToRealTable.set(String(fromEntry.as).toLowerCase(), '__subquery__');
            continue;
          }
          if (fromEntry?.table) {
            const schemaName = fromEntry.db ? String(fromEntry.db).replace(/["']/g, '').toLowerCase() : 'public';
            const tableName = String(fromEntry.table).replace(/["']/g, '').toLowerCase();
            if (schemaName !== 'public') {
              rejection = `Security Violation: Schema "${schemaName}" is forbidden (only public schema tables permitted).`;
              return;
            }
            if (!cteNames.has(tableName)) {
              if (!AI_SQL_ALLOWED_TABLES.has(tableName)) {
                rejection = `Security Violation: Table "${tableName}" is not in the AI read-only table allowlist.`;
                return;
              }
              if (!tablesUsed.includes(tableName)) tablesUsed.push(tableName);
              const alias = String(fromEntry.as || tableName).replace(/["']/g, '').toLowerCase();
              tableAliasToRealTable.set(alias, tableName);
            }
          }
          if (fromEntry?.on) {
            visitAstNode(fromEntry.on, depth + 1);
          }
        }
      }

      // Function & Aggregate function allowlists
      if (node.type === 'function' || node.type === 'aggr_func') {
        const fnName = extractAstFunctionName(node);
        if (node.type === 'aggr_func') hasAggregation = true;
        if (!fnName || !ALLOWED_SQL_FUNCTIONS.has(fnName)) {
          rejection = `Security Violation: SQL function "${fnName || 'unknown'}" is not in the safe read-only function allowlist.`;
          return;
        }
      }

      // Column reference validation
      if (node.type === 'column_ref') {
        const colRaw = String(node.column?.expr?.value ?? node.column ?? '').replace(/["']/g, '');
        const colLower = colRaw.toLowerCase();
        const tblAlias = node.table ? String(node.table).replace(/["']/g, '').toLowerCase() : '';

        if (colLower && colLower !== '*') {
          if (BLOCKED_SENSITIVE_COLUMNS.has(colLower) || metadataCatalogService.isSensitiveColumn(colLower, tblAlias || undefined)) {
            rejection = `Security Violation: Access to sensitive/restricted column "${colLower}" is prohibited.`;
            return;
          }
          if (!columnsUsed.includes(colLower)) columnsUsed.push(colLower);
        }
      }

      // Walk child keys cleanly
      for (const [k, v] of Object.entries(node)) {
        if (k === 'with' || k === 'loc') continue;
        if (v && typeof v === 'object') {
          visitAstNode(v, depth + 1);
          if (rejection) return;
        }
      }
    };

    visitAstNode(rootAst, 0);
    if (rejection) {
      return failValidation(rejection, tablesUsed, columnsUsed);
    }

    if (tablesUsed.length === 0) {
      return failValidation('Security Violation: SELECT queries must reference at least one allowlisted table.', tablesUsed, columnsUsed);
    }

    // 4. Validate columns against per-table column allowlist when AST has simple column refs
    const allowedUnionCols = new Set<string>();
    for (const tbl of tablesUsed) {
      const liveCols = discoveredTables[tbl]?.columns ? Object.keys(discoveredTables[tbl].columns) : [];
      const fallbackCols = AI_SQL_FALLBACK_COLUMNS[tbl] ? Array.from(AI_SQL_FALLBACK_COLUMNS[tbl]) : [];
      for (const c of liveCols) allowedUnionCols.add(c.toLowerCase());
      for (const c of fallbackCols) allowedUnionCols.add(c.toLowerCase());
    }
    for (const colLower of columnsUsed) {
      if (selectAliases.has(colLower)) continue;
      if (!allowedUnionCols.has(colLower)) {
        return failValidation(
          `Security Violation: Column "${colLower}" is not permitted on [${tablesUsed.join(', ')}].`,
          tablesUsed,
          columnsUsed
        );
      }
    }

    // 5. Enforce & cap mandatory row LIMIT <= MAX_AI_SQL_ROWS (100)
    const hasGroupBy = Boolean(rootAst.groupby);
    let sanitizedSql = cleanSql;
    const limitMatch = /\bLIMIT\s+(\d+)\s*$/i.exec(cleanSql);
    if (/\bLIMIT\b/i.test(cleanSql) && !limitMatch) {
      return failValidation('Security Violation: Dynamic or offset/expression LIMIT clauses are forbidden; use a positive integer LIMIT <= 100.', tablesUsed, columnsUsed);
    }

    if (limitMatch) {
      const requestedLimit = parseInt(limitMatch[1], 10);
      if (!Number.isFinite(requestedLimit) || requestedLimit <= 0) {
        return failValidation('Security Violation: LIMIT must be a positive integer.', tablesUsed, columnsUsed);
      }
      if (requestedLimit > MAX_AI_SQL_ROWS) {
        sanitizedSql = cleanSql.replace(/\bLIMIT\s+\d+\s*$/i, `LIMIT ${MAX_AI_SQL_ROWS}`);
      }
    } else if (!(hasAggregation && !hasGroupBy)) {
      sanitizedSql = `${cleanSql} LIMIT ${MAX_AI_SQL_ROWS}`;
    }

    return {
      isValid: true,
      sanitizedSql,
      tablesUsed,
      columnsUsed,
      hasAggregation: hasAggregation || hasGroupBy,
      queryTemplateId: computeQueryTemplateId(sanitizedSql),
      maxRowsApplied: MAX_AI_SQL_ROWS
    };
  }
}

export const sqlValidatorService = new SqlValidatorService();
