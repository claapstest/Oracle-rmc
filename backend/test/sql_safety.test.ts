/**
 * VEYRA-503: Safe, Bounded & Read-Only SQL Execution Verification Suite
 *
 * Verifies all VEYRA-503 acceptance criteria & test scenarios:
 *   1. Allowlisted SELECT queries pass AST + column + function allowlists
 *   2. Forbidden schemas/tables (`veyra_user`, `veyra_signing_keys`, `pg_catalog`, `information_schema`) rejected
 *   3. Forbidden/unknown/sensitive columns (`password_hash`, `raw_incidents`, `bogus_col`) rejected
 *   4. Mutating SQL (INSERT/UPDATE/DELETE/DDL/COPY), locking SELECT, SELECT INTO & writeable CTEs rejected
 *   5. Stacked statements, comments & unsafe PostgreSQL functions (`pg_sleep`, `pg_read_file`, `dblink`) rejected
 *   6. Server-side LIMIT capping (`LIMIT 50000` -> `LIMIT 100`) verified
 *   7. Transaction READ ONLY, statement timeout, row/payload caps, cancellation & error redaction verified
 *   8. Migration grants verify `veyra_ai_readonly` has SELECT only on allowlisted `oracle_*` tables
 *   9. UniversalDatabaseChatbotService logs template ID & redacted params; DB errors return 0 fabricated rows
 *
 * Usage:
 *   npm --prefix backend run test:sql-safety
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  sqlValidatorService,
  AI_SQL_ALLOWED_TABLES,
  MAX_AI_SQL_ROWS
} from '../src/services/sqlValidatorService.js';
import { sourceRoutingService } from '../src/services/sourceRoutingService.js';
import { universalDatabaseChatbotService } from '../src/services/universalDatabaseChatbotService.js';
import { textToSqlService } from '../src/services/textToSqlService.js';
import { observabilityTraceService } from '../src/services/observabilityTraceService.js';
import { schemaDiscoveryService } from '../src/services/schemaDiscoveryService.js';
import { readOnlyPool } from '../src/db.js';

async function runTests() {
  console.log('\n============================================================================');
  console.log('  VEYRA-503: Safe, Bounded & Read-Only SQL Execution Verification');
  console.log('============================================================================\n');

  const savedDiscover = schemaDiscoveryService.discoverSchema;
  (schemaDiscoveryService as any).discoverSchema = async () => ({
    discoveredAt: new Date().toISOString(),
    tables: {}
  });

  try {
    // 1. Allowlisted SELECT passes with template ID & LIMIT enforcement
    {
      const r1 = await sqlValidatorService.validateAndSanitizeSql(
        'SELECT category, count(*) AS role_count FROM oracle_raw_roles GROUP BY category ORDER BY role_count DESC'
      );
      assert.equal(r1.isValid, true);
      assert.deepEqual(r1.tablesUsed, ['oracle_raw_roles']);
      assert.ok(r1.queryTemplateId?.startsWith('q_'));
      assert.match(r1.sanitizedSql, /LIMIT 100$/i);

      const r2 = await sqlValidatorService.validateAndSanitizeSql(
        'SELECT certification_id, certification_name FROM oracle_raw_access_certifications WHERE CAST(certification_id AS TEXT) = $1 LIMIT 10'
      );
      assert.equal(r2.isValid, true);
      assert.match(r2.sanitizedSql, /LIMIT 10$/i);
      console.log('  [PASS] 1. Allowlisted parameterized SELECT queries validated cleanly');
    }

    // 2. Forbidden schemas & non-allowlisted tables rejected
    {
      const forbiddenTables = [
        'SELECT username, email FROM veyra_user',
        'SELECT session_id FROM veyra_session',
        'SELECT kid FROM veyra_signing_keys',
        'SELECT tablename FROM pg_catalog.pg_tables',
        'SELECT column_name FROM information_schema.columns',
        'SELECT * FROM oracle_raw_users UNION SELECT email FROM veyra_user',
        'SELECT * FROM attacker_c2_exfil'
      ];
      for (const sql of forbiddenTables) {
        const res = await sqlValidatorService.validateAndSanitizeSql(sql);
        assert.equal(res.isValid, false, `Expected forbidden table query to be rejected: ${sql}`);
      }
      console.log('  [PASS] 2. Forbidden schemas, auth tables & non-allowlisted tables rejected');
    }

    // 3. Forbidden, unknown & sensitive columns rejected
    {
      const forbiddenCols = [
        'SELECT password_hash FROM oracle_raw_users',
        'SELECT encryption_key FROM oracle_raw_controls',
        'SELECT raw_incidents FROM oracle_control_incidents',
        'SELECT nonexistent_secret_col FROM oracle_raw_users'
      ];
      for (const sql of forbiddenCols) {
        const res = await sqlValidatorService.validateAndSanitizeSql(sql);
        assert.equal(res.isValid, false, `Expected forbidden column query to be rejected: ${sql}`);
      }
      console.log('  [PASS] 3. Sensitive and non-allowlisted columns rejected');
    }

    // 4. INSERT / UPDATE / DELETE / DDL / COPY / CTE mutation / locking rejected
    {
      const mutatingQueries = [
        "INSERT INTO oracle_raw_roles(role_code) VALUES ('HACK')",
        "UPDATE oracle_raw_users SET is_active = false",
        "DELETE FROM oracle_control_incidents",
        "DROP TABLE oracle_raw_users",
        "ALTER TABLE oracle_raw_controls ADD COLUMN evil text",
        "TRUNCATE oracle_raw_roles",
        "COPY oracle_raw_users TO '/tmp/out.csv'",
        "WITH d AS (DELETE FROM oracle_raw_users RETURNING *) SELECT * FROM d",
        "SELECT username FROM oracle_raw_users INTO hacker_copy LIMIT 10",
        "SELECT username FROM oracle_raw_users FOR UPDATE LIMIT 10"
      ];
      for (const sql of mutatingQueries) {
        const res = await sqlValidatorService.validateAndSanitizeSql(sql);
        assert.equal(res.isValid, false, `Expected mutating/DDL/locking SQL to be rejected: ${sql}`);
      }
      console.log('  [PASS] 4. INSERT/UPDATE/DELETE/DDL/COPY, writeable CTEs & locking SELECT rejected');
    }

    // 5. Stacked statements, comments, unsafe functions & row-overflow LIMIT cap
    {
      const injectionQueries = [
        'SELECT * FROM oracle_raw_roles; DROP TABLE oracle_raw_roles',
        'SELECT * FROM oracle_raw_roles /* sneaky */ UNION SELECT * FROM veyra_user',
        'SELECT username FROM oracle_raw_users -- bypass',
        "SELECT pg_sleep(10) FROM oracle_raw_users",
        "SELECT pg_read_file('/etc/passwd') FROM oracle_raw_users",
        "SELECT dblink('host=evil', 'SELECT 1') FROM oracle_raw_users",
        "SELECT set_config('log_statement', 'none', true) FROM oracle_raw_users"
      ];
      for (const sql of injectionQueries) {
        const res = await sqlValidatorService.validateAndSanitizeSql(sql);
        assert.equal(res.isValid, false, `Expected injection/unsafe-function SQL to be rejected: ${sql}`);
      }

      const hugeLimit = await sqlValidatorService.validateAndSanitizeSql(
        'SELECT username FROM oracle_raw_users LIMIT 50000'
      );
      assert.equal(hugeLimit.isValid, true);
      assert.ok(hugeLimit.sanitizedSql.endsWith(`LIMIT ${MAX_AI_SQL_ROWS}`));

      const zeroLimit = await sqlValidatorService.validateAndSanitizeSql(
        'SELECT username FROM oracle_raw_users LIMIT 0'
      );
      assert.equal(zeroLimit.isValid, false);
      console.log('  [PASS] 5. Stacked SQL, comments, unsafe functions & excessive LIMIT enforced');
    }

    // 6. Read-only transaction, role, timeout, row/payload bounding & cancellation
    {
      const savedConnect = readOnlyPool.connect;
      const savedRole = process.env.DATABASE_READONLY_ROLE;
      const executedStatements: string[] = [];

      try {
        process.env.DATABASE_READONLY_ROLE = 'veyra_ai_readonly';

        // 6a. Verify BEGIN TRANSACTION READ ONLY, SET LOCAL statement_timeout, SET LOCAL ROLE, and row cap
        (readOnlyPool as any).connect = async () => ({
          processID: 12345,
          query: async (sql: string) => {
            executedStatements.push(sql.trim());
            if (/^BEGIN|^SET LOCAL|^COMMIT|^ROLLBACK/i.test(sql.trim())) {
              return { rows: [], fields: [] };
            }
            return {
              rows: Array.from({ length: 150 }, (_, i) => ({ username: `USER_${i}` })),
              fields: [{ name: 'username' }]
            };
          },
          release: () => {}
        });

        const boundedRes = await sourceRoutingService.executeValidatedQuery(
          'SELECT username FROM oracle_raw_users LIMIT 100',
          [],
          { timeoutMs: 3000, maxRows: 50 }
        );
        assert.equal(boundedRes.success, true);
        assert.equal(boundedRes.rowCount, 50);
        assert.equal(boundedRes.truncated, true);
        assert.equal(boundedRes.truncatedFromCount, 150);
        assert.ok(executedStatements.some((s) => s.includes('BEGIN TRANSACTION READ ONLY')));
        assert.ok(executedStatements.some((s) => s.includes('SET LOCAL statement_timeout = 3000')));
        assert.ok(executedStatements.some((s) => s.includes('SET LOCAL ROLE veyra_ai_readonly')));

        // 6b. Verify payload byte overflow triggers truncation safely
        (readOnlyPool as any).connect = async () => ({
          processID: 12345,
          query: async (sql: string) => {
            if (/^BEGIN|^SET LOCAL|^COMMIT|^ROLLBACK/i.test(sql.trim())) return { rows: [], fields: [] };
            return {
              rows: Array.from({ length: 40 }, (_, i) => ({
                username: `USER_${i}`,
                blob: 'x'.repeat(300)
              })),
              fields: [{ name: 'username' }, { name: 'blob' }]
            };
          },
          release: () => {}
        });
        const byteBounded = await sourceRoutingService.executeValidatedQuery(
          'SELECT username FROM oracle_raw_users LIMIT 40',
          [],
          { maxPayloadBytes: 4096 }
        );
        assert.equal(byteBounded.success, true);
        assert.equal(byteBounded.truncated, true);
        assert.ok(Buffer.byteLength(JSON.stringify(byteBounded.rows), 'utf8') <= 4096);

        // 6c. Verify AbortSignal pre-cancelled aborts cleanly without hitting DB
        const ac = new AbortController();
        ac.abort();
        const aborted = await sourceRoutingService.executeValidatedQuery(
          'SELECT username FROM oracle_raw_users LIMIT 5',
          [],
          { signal: ac.signal }
        );
        assert.equal(aborted.success, false);
        assert.equal(aborted.rows.length, 0);
        assert.match(aborted.error || '', /cancelled/i);

        // 6d. Verify DB credential redaction & no fabricated rows on failure
        const dbPass = ['Canary', 'SqlPass123'].join('');
        (readOnlyPool as any).connect = async () => {
          throw new Error(`connect failed for ${['postgresql://', 'admin:', dbPass, '@db.internal:5433/veyra'].join('')}`);
        };
        const failedDb = await sourceRoutingService.executeValidatedQuery(
          'SELECT username FROM oracle_raw_users LIMIT 5'
        );
        assert.equal(failedDb.success, false);
        assert.equal(failedDb.rows.length, 0);
        assert.equal((failedDb.error || '').includes(dbPass), false);
        assert.match(failedDb.error || '', /\[REDACTED\]/);

        console.log('  [PASS] 6. READ ONLY txn, role scoping, timeouts, bounds, cancellation & safe errors verified');
      } finally {
        (readOnlyPool as any).connect = savedConnect;
        if (savedRole === undefined) delete process.env.DATABASE_READONLY_ROLE;
        else process.env.DATABASE_READONLY_ROLE = savedRole;
      }
    }

    // 7. Verify least-privilege PostgreSQL role migration grants match AI_SQL_ALLOWED_TABLES
    {
      const migPath = path.resolve(
        process.cwd(),
        '../database/migrations/1711000000033_create_veyra_ai_readonly_role.cjs'
      );
      const migContent = fs.readFileSync(migPath, 'utf8');
      assert.match(migContent, /NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT/);
      assert.match(migContent, /REVOKE ALL ON ALL TABLES IN SCHEMA public FROM veyra_ai_readonly/);
      for (const tbl of AI_SQL_ALLOWED_TABLES) {
        assert.ok(migContent.includes(`'${tbl}'`), `Migration must grant SELECT on allowlisted table ${tbl}`);
      }
      assert.equal(migContent.includes('veyra_user'), false, 'Migration must NOT grant SELECT on veyra_user');
      assert.equal(migContent.includes('veyra_signing_keys'), false, 'Migration must NOT grant SELECT on veyra_signing_keys');
      console.log('  [PASS] 7. Read-only database role migration & least-privilege grants verified');
    }

    // 8. End-to-end UniversalDatabaseChatbotService: safe logging & DB outage never fabricates rows
    {
      const savedGen = textToSqlService.generateSqlPlan;
      const savedExec = sourceRoutingService.executeValidatedQuery;

      try {
        (textToSqlService as any).generateSqlPlan = async () => ({
          sql: 'SELECT username, display_name FROM oracle_raw_users WHERE username = $1 LIMIT 10',
          parameters: ['ALICE.FIN', { accessToken: 'secret-token-xyz' }],
          explanation: 'Parameterized user query',
          targetEntity: 'users',
          isAnalytical: false,
          aggregations: []
        });
        (sourceRoutingService as any).executeValidatedQuery = async () => ({
          success: false,
          rows: [],
          rowCount: 0,
          columns: [],
          executionTimeMs: 12,
          databaseSource: 'PostgreSQL Database',
          sourceOfTruth: 'PostgreSQL',
          isCached: false,
          error: 'SQL statement timeout exceeded (5000ms).'
        });

        const chatRes = await universalDatabaseChatbotService.processQuery('Show user ALICE.FIN');
        assert.equal(chatRes.toolResult?.success, false);
        assert.equal(chatRes.toolResult?.status, 'unavailable');
        assert.ok(chatRes.parameters?.queryTemplateId?.startsWith('q_'));
        assert.equal(chatRes.parameters?.sql, undefined, 'Raw SQL must not be exposed when redacted template logging is active');

        const latestTrace = observabilityTraceService.getRecentTraces(1)[0];
        assert.ok(latestTrace);
        assert.ok(String(latestTrace.generatedSql || '').startsWith('q_'));
        assert.equal(JSON.stringify(latestTrace.sqlParametersRedacted).includes('secret-token-xyz'), false);
        console.log('  [PASS] 8. Safe query template/redacted logging & zero-fabrication DB error handling verified');
      } finally {
        (textToSqlService as any).generateSqlPlan = savedGen;
        (sourceRoutingService as any).executeValidatedQuery = savedExec;
      }
    }
  } finally {
    (schemaDiscoveryService as any).discoverSchema = savedDiscover;
  }

  console.log('\nVEYRA-503 safe, bounded & read-only SQL verification PASSED.\n');
}

runTests().catch((err) => {
  console.error('VEYRA-503 test suite failed:', err);
  process.exit(1);
});
