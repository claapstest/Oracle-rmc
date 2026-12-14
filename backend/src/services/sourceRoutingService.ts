import { pool, readOnlyPool, getReadOnlyPoolInfo } from '../db.js';
import { oracleService } from './oracleService.js';
import { MAX_AI_SQL_ROWS } from './sqlValidatorService.js';

export const DEFAULT_SQL_TIMEOUT_MS = 5000;
export const MAX_SQL_TIMEOUT_MS = 10000;
export const MAX_SQL_PAYLOAD_BYTES = 256 * 1024;

export interface ExecutedQueryResult {
  success: boolean;
  rows: any[];
  rowCount: number;
  columns: string[];
  executionTimeMs: number;
  databaseSource: 'PostgreSQL Database' | 'Oracle Cloud Fusion' | 'Hybrid Reconciled';
  sourceOfTruth: string;
  isCached: boolean;
  truncated?: boolean;
  truncatedFromCount?: number;
  lastSyncedAt?: string;
  error?: string;
}

function sanitizeDbError(err: any): string {
  const msg = String(err?.message || 'Database query execution failed');
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, 'postgresql://[REDACTED]')
    .replace(/password=[^\s;]+/gi, 'password=[REDACTED]')
    .slice(0, 300);
}

export class SourceRoutingService {
  /**
   * Executes an AST-validated SELECT query against PostgreSQL using the dedicated
   * read-only pool/role, strict transaction read-only mode, bounded statement timeout,
   * AbortSignal cancellation, row cap, and byte payload cap (VEYRA-503).
   */
  public async executeValidatedQuery(
    sql: string,
    params: any[] = [],
    options: {
      timeoutMs?: number;
      maxRows?: number;
      maxPayloadBytes?: number;
      signal?: AbortSignal;
      targetEntity?: string;
    } = {}
  ): Promise<ExecutedQueryResult> {
    const start = Date.now();
    const timeoutMs = Math.min(Math.max(Number(options.timeoutMs || DEFAULT_SQL_TIMEOUT_MS), 250), MAX_SQL_TIMEOUT_MS);
    const maxRows = Math.min(Math.max(Number(options.maxRows || MAX_AI_SQL_ROWS), 1), MAX_AI_SQL_ROWS);
    const maxPayloadBytes = Math.min(
      Math.max(Number(options.maxPayloadBytes || MAX_SQL_PAYLOAD_BYTES), 4096),
      MAX_SQL_PAYLOAD_BYTES
    );

    if (options.signal?.aborted) {
      return {
        success: false,
        rows: [],
        rowCount: 0,
        columns: [],
        executionTimeMs: Date.now() - start,
        databaseSource: 'PostgreSQL Database',
        sourceOfTruth: 'PostgreSQL',
        isCached: false,
        error: 'Query execution cancelled before start.'
      };
    }

    let client: any = null;
    let backendPid: number | null = null;
    let abortHandler: (() => void) | null = null;

    try {
      const targetPool = readOnlyPool || pool;
      client = await targetPool.connect();
      backendPid = typeof client.processID === 'number' ? client.processID : null;

      if (options.signal) {
        abortHandler = () => {
          if (backendPid) {
            targetPool.query('SELECT pg_cancel_backend($1)', [backendPid]).catch(() => {});
          }
        };
        options.signal.addEventListener('abort', abortHandler, { once: true });
      }

      // Enforce transaction-level read-only & strict server timeouts
      await client.query(`BEGIN TRANSACTION READ ONLY;`);
      await client.query(`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)};`);
      await client.query(`SET LOCAL lock_timeout = 2000;`);
      await client.query(`SET LOCAL idle_in_transaction_session_timeout = 5000;`);

      const roInfo = getReadOnlyPoolInfo();
      if (roInfo.configuredRole && /^[a-z_][a-z0-9_]*$/i.test(roInfo.configuredRole)) {
        await client.query(`SET LOCAL ROLE ${roInfo.configuredRole};`);
      }

      if (options.signal?.aborted) {
        throw new Error('Query cancelled by caller.');
      }

      let timeoutTimer: NodeJS.Timeout | undefined;
      const queryRace = Promise.race([
        client.query(sql, params),
        new Promise<never>((_, reject) => {
          timeoutTimer = setTimeout(() => {
            if (backendPid) {
              targetPool.query('SELECT pg_cancel_backend($1)', [backendPid]).catch(() => {});
            }
            reject(new Error(`SQL statement timeout exceeded (${timeoutMs}ms).`));
          }, timeoutMs + 50);
        })
      ]);

      let res: any;
      try {
        res = await queryRace;
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
      }

      await client.query(`COMMIT;`);

      const executionTimeMs = Date.now() - start;
      const rawRows = Array.isArray(res?.rows) ? res.rows : [];
      let rows = rawRows;
      let truncated = false;
      let truncatedFromCount: number | undefined;

      if (rows.length > maxRows) {
        truncated = true;
        truncatedFromCount = rows.length;
        rows = rows.slice(0, maxRows);
      }

      // Enforce bounded serialized payload bytes
      let payloadBytes = Buffer.byteLength(JSON.stringify(rows), 'utf8');
      if (payloadBytes > maxPayloadBytes) {
        truncated = true;
        truncatedFromCount = truncatedFromCount ?? rawRows.length;
        while (rows.length > 1 && payloadBytes > maxPayloadBytes) {
          rows = rows.slice(0, Math.max(1, Math.floor(rows.length / 2)));
          payloadBytes = Buffer.byteLength(JSON.stringify(rows), 'utf8');
        }
        if (Buffer.byteLength(JSON.stringify(rows), 'utf8') > maxPayloadBytes) {
          return {
            success: false,
            rows: [],
            rowCount: 0,
            columns: [],
            executionTimeMs: Date.now() - start,
            databaseSource: 'PostgreSQL Database',
            sourceOfTruth: 'PostgreSQL',
            isCached: false,
            error: `Query result exceeded maximum allowed payload size (${maxPayloadBytes} bytes).`
          };
        }
      }

      const columns = res?.fields
        ? res.fields.map((f: any) => f.name)
        : rows[0]
          ? Object.keys(rows[0])
          : [];

      let databaseSource: ExecutedQueryResult['databaseSource'] = 'PostgreSQL Database';
      let sourceOfTruth = 'PostgreSQL Authoritative Repository';

      if (options.targetEntity === 'certifications') {
        databaseSource = 'Hybrid Reconciled';
        sourceOfTruth = 'Oracle Cloud Fusion (Assignments) / PostgreSQL (Metrics)';
      } else if (oracleService.isConfigured() && configIsLive(options.targetEntity)) {
        databaseSource = 'PostgreSQL Database';
        sourceOfTruth = 'Synchronized Oracle Cloud Repository';
      }

      return {
        success: true,
        rows,
        rowCount: rows.length,
        columns,
        executionTimeMs,
        databaseSource,
        sourceOfTruth,
        isCached: true,
        ...(truncated ? { truncated: true, truncatedFromCount } : {})
      };
    } catch (err: any) {
      if (client) {
        try {
          await client.query(`ROLLBACK;`);
        } catch (_) {}
      }

      return {
        success: false,
        rows: [],
        rowCount: 0,
        columns: [],
        executionTimeMs: Date.now() - start,
        databaseSource: 'PostgreSQL Database',
        sourceOfTruth: 'PostgreSQL',
        isCached: false,
        error: sanitizeDbError(err)
      };
    } finally {
      if (options.signal && abortHandler) {
        options.signal.removeEventListener('abort', abortHandler);
      }
      if (client) {
        client.release();
      }
    }
  }
}

function configIsLive(targetEntity?: string): boolean {
  return targetEntity === 'roles' || targetEntity === 'users' || targetEntity === 'audits';
}

export const sourceRoutingService = new SourceRoutingService();
