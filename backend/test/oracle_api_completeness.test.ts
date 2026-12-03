/**
 * VEYRA-105: Oracle API Completeness, Pagination & Error Semantics Verification
 *
 * Tests current branch behaviour across mock Oracle Fusion REST/SCIM scenarios:
 *   1. Roles SCIM path single-request behaviour (API Comm Doc p.65 verification)
 *   2. Multi-page pagination on Advanced Control child incidents (offset/limit/totalResults/hasMore)
 *   3. Audit Trail getaudithistory pageNumber=1 param omission & single-page limitation
 *   4. Zero-child legitimate empty response (GTG-3660354) vs hard failures (401/403/5xx/timeout/429)
 *   5. Resilience/retry classification for 429 (Retry-After), 5xx, timeout, and 401/403,
 *      including verified OracleFusionClient.handleError() metadata-stripping finding (VEYRA-303 blocker)
 *   6. Mid-pagination failure returns syncStatus='PARTIAL' rather than 'READY'
 *
 * Usage:
 *   npm --prefix backend run test:oracle-completeness
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AxiosError, AxiosHeaders } from 'axios';
import { OracleFusionClient } from '../src/oracle/client.js';
import {
  executeWithRetry,
  getRetryAfterMs,
  isTransientError
} from '../src/oracle/resilienceService.js';
import { ControlRawDbService } from '../src/services/controlRawDbService.js';
import { AuditRawDbService } from '../src/services/auditRawDbService.js';
import { config } from '../src/config.js';
import { oracleService } from '../src/services/oracleService.js';

function makeAxiosHttpError(status: number, data: any = {}, headers: Record<string, string> = {}): AxiosError {
  const cfg = { headers: new AxiosHeaders(), url: '/test' } as any;
  const err = new AxiosError(`Request failed with status code ${status}`, status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST', cfg, null, {
    status,
    statusText: String(status),
    headers,
    config: cfg,
    data
  });
  return err;
}

function makeTimeoutError(): AxiosError {
  const cfg = { headers: new AxiosHeaders(), url: '/test' } as any;
  return new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED', cfg);
}

async function runTests() {
  console.log('\n============================================================================');
  console.log('  VEYRA-105: Oracle API Completeness, Pagination & Error Semantics Suite');
  console.log('============================================================================\n');

  const prevMode = config.environmentMode;
  const prevUrl = config.oracle.baseUrl;
  config.environmentMode = 'ORACLE_FUSION';
  config.oracle.baseUrl = 'https://mock-fusion.example.oraclecloud.com';

  try {
    // -----------------------------------------------------------------------
    // 1. Verify p.65 Finding: SCIM Roles single-request behaviour in oracleService.getRoles
    // -----------------------------------------------------------------------
    {
      const savedRoles = (oracleService as any).authoritativeRoles;
      const savedClient = (oracleService as any).client;
      const scimCalls: Array<any> = [];

      (oracleService as any).authoritativeRoles = [];
      (oracleService as any).queryCache?.clear?.();
      (oracleService as any).client = {
        getRoles: async (params: any) => {
          scimCalls.push(params);
          return {
            totalResults: 5,
            itemsPerPage: 2,
            startIndex: 1,
            Resources: [
              { id: 'R1', name: 'ORA_TEST_ROLE_1', displayName: 'Test Role 1' },
              { id: 'R2', name: 'ORA_TEST_ROLE_2', displayName: 'Test Role 2' }
            ]
          };
        }
      };

      const res = await oracleService.getRoles({ startIndex: 1, count: 2 });
      (oracleService as any).authoritativeRoles = savedRoles;
      (oracleService as any).client = savedClient;

      assert.equal(scimCalls.length, 1, 'Live SCIM getRoles path must make exactly 1 upstream request (no page loop)');
      assert.equal(res.roles.length, 2, 'Returns only Resources in that single response');
      assert.equal(res.totalResults, 5, 'Upstream totalResults reported as 5 while returning 2 items');
      console.log('  [PASS] 1. SCIM Roles live fallback makes 1 upstream request (p.65 finding confirmed)');
    }

    // -----------------------------------------------------------------------
    // 2. Verify OracleClient.getAuditHistory query-param behavior + single-page limit
    // -----------------------------------------------------------------------
    {
      const client = new OracleFusionClient();
      const postCalls: Array<{ path: string; body: any }> = [];
      (client as any).client = {
        post: async (url: string, body: any) => {
          postCalls.push({ path: url, body });
          const items = Array.from({ length: 500 }, (_, i) => ({ eventId: i + 1, username: 'U1' }));
          return { data: { auditData: items, totalCount: 1200, hasMore: true } };
        }
      };

      // Page 1 omits query params per 6aa9cf9 fix; Page 2 passes ?pageNumber=2&pageSize=500
      await client.getAuditHistory({ product: 'General Ledger' }, { pageNumber: 1, pageSize: 500 });
      await client.getAuditHistory({ product: 'General Ledger' }, { pageNumber: 2, pageSize: 500 });
      assert.equal(postCalls[0].path, '/fscmRestApi/fndAuditRESTService/audittrail/getaudithistory');
      assert.equal(postCalls[1].path, '/fscmRestApi/fndAuditRESTService/audittrail/getaudithistory?pageNumber=2&pageSize=500');

      // AuditRawDbService.syncProductAuditToDb makes only 1 request even when 500 items + hasMore=true return
      const auditSvc = new AuditRawDbService();
      (auditSvc as any).getLastSyncTime = async () => new Date('2026-12-01T00:00:00Z');
      (auditSvc as any).saveRawAuditRecords = async (_p: string, _b: string, rows: any[]) => rows.length;
      (auditSvc as any).updateSyncState = async () => {};
      postCalls.length = 0;

      const fakeCatalog = {
        getAllProducts: () => [],
        resolveAuditRequest: () => ({ status: 'CONFIRMED', businessObjectType: 'ORA_GL_JOURNAL', includeAttributes: 'false' })
      };
      const syncOut = await auditSvc.syncProduct('General Ledger', client, fakeCatalog);
      assert.equal(postCalls.length, 1, 'syncProduct currently stops after 1 page (pageNumber=1)');
      assert.equal(syncOut.syncedCount, 500);
      console.log('  [PASS] 2. Audit getaudithistory p1 param omission & single-page limit verified');
    }

    // -----------------------------------------------------------------------
    // 3. Verify zero-child success (GTG-3660354) vs HTTP 401/403/5xx/timeout/429
    // -----------------------------------------------------------------------
    {
      const client = new OracleFusionClient();

      // Valid zero-child response (GTG-3660354)
      (client as any).client = {
        get: async () => {
          throw makeAxiosHttpError(400, { detail: 'GTG-3660354: The control analysis has not been run yet.' });
        }
      };
      const emptyOk = await client.getAdvancedControlIncidents('99001');
      assert.deepEqual(emptyOk, { items: [], totalResults: 0, count: 0, hasMore: false });

      // Permanent failures: 401 and 403 must throw, NOT return empty zero-child
      for (const status of [401, 403, 500, 429]) {
        (client as any).client = {
          get: async () => {
            throw makeAxiosHttpError(status, { detail: `Mock HTTP ${status}` }, status === 429 ? { 'retry-after': '2' } : {});
          }
        };
        await assert.rejects(
          () => client.getAdvancedControlIncidents('99001'),
          (err: Error) => err instanceof Error && err.message.length > 0,
          `HTTP ${status} must throw rather than return empty child list`
        );
      }

      // Timeout must throw
      (client as any).client = {
        get: async () => {
          throw makeTimeoutError();
        }
      };
      await assert.rejects(() => client.getAdvancedControlIncidents('99001'), /timeout/i);
      console.log('  [PASS] 3. Zero-child GTG-3660354 returns empty while 401/403/429/500/timeout throw');
    }

    // -----------------------------------------------------------------------
    // 4. Verify multi-page incidents loop + mid-pagination PARTIAL (never READY)
    // -----------------------------------------------------------------------
    {
      const ctrlSvc = new ControlRawDbService();
      (ctrlSvc as any).upsertWatermark = async () => {};
      let savedIncidents: any[] = [];
      (ctrlSvc as any).saveControlRawIncidents = async (_id: string, items: any[]) => {
        savedIncidents = items;
      };

      // Multi-page success (2 pages: 2 + 1 = 3 total)
      const calls: number[] = [];
      const fakeClientMulti: any = {
        getAdvancedControlIncidents: async (_id: string, opts: any) => {
          calls.push(opts.offset);
          if (opts.offset === 0) {
            return {
              items: [{ Id: 'I1', LastUpdateDate: '2026-12-01T10:00:00Z' }, { Id: 'I2', LastUpdateDate: '2026-12-01T11:00:00Z' }],
              totalResults: 3,
              hasMore: true
            };
          }
          return {
            items: [{ Id: 'I3', LastUpdateDate: '2026-12-02T12:00:00Z' }],
            totalResults: 3,
            hasMore: false
          };
        }
      };
      const okRes = await ctrlSvc.syncControlIncidents('91001', fakeClientMulti, 'Ctrl A');
      assert.equal(okRes.syncStatus, 'READY');
      assert.equal(okRes.totalSynced, 3);
      assert.deepEqual(calls, [0, 2]);
      assert.equal(savedIncidents.length, 3);

      // Multi-page with failure on page 2 -> must return PARTIAL (never READY)
      const fakeClientPartialFail: any = {
        getAdvancedControlIncidents: async (_id: string, opts: any) => {
          if (opts.offset === 0) {
            return {
              items: [{ Id: 'I1' }, { Id: 'I2' }],
              totalResults: 5,
              hasMore: true
            };
          }
          throw new Error('Oracle Fusion server failure occurred while processing this request.');
        }
      };
      const partialRes = await ctrlSvc.syncControlIncidents('91001', fakeClientPartialFail, 'Ctrl A');
      assert.equal(partialRes.syncStatus, 'PARTIAL', 'Incomplete page fetch must report PARTIAL, not READY');
      assert.equal(partialRes.totalSynced, 2);

      // Missing continuation / empty page 1 valid empty
      const fakeClientEmpty: any = {
        getAdvancedControlIncidents: async () => ({ items: [], totalResults: 0, hasMore: false })
      };
      const emptyRes = await ctrlSvc.syncControlIncidents('91002', fakeClientEmpty, 'Ctrl Empty');
      assert.equal(emptyRes.syncStatus, 'READY');
      assert.equal(emptyRes.totalSynced, 0);
      console.log('  [PASS] 4. Multi-page incidents, valid empty zero-child, and partial-failure -> PARTIAL verified');
    }

    // -----------------------------------------------------------------------
    // 5. Verify resilienceService retry vs OracleFusionClient handleError stripping
    // -----------------------------------------------------------------------
    {
      // Direct Axios errors: 429 & 503 are transient, 401 & 403 fast-fail, Retry-After parsed
      assert.equal(isTransientError(makeAxiosHttpError(429, {}, { 'retry-after': '3' })), true);
      assert.equal(getRetryAfterMs(makeAxiosHttpError(429, {}, { 'retry-after': '3' })), 3000);
      assert.equal(isTransientError(makeAxiosHttpError(503)), true);
      assert.equal(isTransientError(makeAxiosHttpError(401)), false);
      assert.equal(isTransientError(makeAxiosHttpError(403)), false);
      assert.equal(isTransientError(makeTimeoutError()), true);

      let attempts = 0;
      const retried = await executeWithRetry(
        async () => {
          attempts++;
          if (attempts === 1) throw makeAxiosHttpError(503);
          return 'ok';
        },
        { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 5, jitter: false },
        'Raw-503'
      );
      assert.equal(retried.attempts, 2);

      // Verify actual OracleFusionClient.handleError() output against isTransientError():
      const client = new OracleFusionClient();
      const catchErr = async (axErr: AxiosError): Promise<Error> => {
        (client as any).client = { get: async () => { throw axErr; } };
        try {
          await client.getRoles();
          throw new Error('Expected throw');
        } catch (e: any) {
          return e;
        }
      };

      const errTimeout = await catchErr(makeTimeoutError());
      const err429 = await catchErr(makeAxiosHttpError(429, {}, { 'retry-after': '5' }));
      const err503 = await catchErr(makeAxiosHttpError(503));
      const err401 = await catchErr(makeAxiosHttpError(401));

      assert.equal(isTransientError(errTimeout), true, 'Timeout wrapped by handleError still contains "timeout"');
      assert.equal(isTransientError(err401), false, 'HTTP 401 remains non-transient');
      // Documented VEYRA-303 blocker: handleError strips Axios response & status on 429/5xx
      assert.equal(isTransientError(err429), false, 'VEYRA-303 gap: client.handleError strips status/Retry-After from 429');
      assert.equal(getRetryAfterMs(err429), null, 'VEYRA-303 gap: Retry-After header lost after client.handleError');
      assert.equal(isTransientError(err503), false, 'VEYRA-303 gap: client.handleError turns 503 into non-transient Error');
      console.log('  [PASS] 5. Retry/error taxonomy & VEYRA-303 client.handleError metadata loss verified');
    }

    // -----------------------------------------------------------------------
    // 6. Static check confirming single-call controls fallback & empty worksheet delete skip
    // -----------------------------------------------------------------------
    {
      const repoRoot = path.resolve(process.cwd(), '..');
      const ctrlSrc = fs.readFileSync(path.join(repoRoot, 'backend/src/services/controlRawDbService.ts'), 'utf8');
      const certSrc = fs.readFileSync(path.join(repoRoot, 'backend/src/services/accessCertRawDbService.ts'), 'utf8');
      assert.ok(ctrlSrc.includes('client.getAdvancedControls({ limit: 100 })'), 'Confirmed single-call controls catalog fallback limit: 100');
      assert.ok(certSrc.includes('if (rows.length === 0) return;'), 'Confirmed accessCertRawDbService skips stale-row DELETE when rows.length === 0');
      console.log('  [PASS] 6. Controls single-page fallback & empty-worksheet stale retention verified');
    }

    console.log('\nVEYRA-105 Oracle API completeness & edge-case checks PASSED.\n');
  } finally {
    config.environmentMode = prevMode;
    config.oracle.baseUrl = prevUrl;
  }
}

runTests().catch((err) => {
  console.error('VEYRA-105 test failed:', err);
  process.exit(1);
});
