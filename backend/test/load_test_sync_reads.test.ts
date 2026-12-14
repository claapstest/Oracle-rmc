/**
 * VEYRA-702: Concurrent Reads During Candidate Sync & Atomic Publication Load Test
 *
 * Exercises representative endpoints under active candidate sync & publication:
 *   - GET  /api/overview/stats
 *   - GET  /api/dashboard/risk-trend
 *   - GET  /api/dashboard/product-activity
 *   - POST /api/chat
 *   - GET  /api/admin/sync/status
 *
 * Scenarios covered:
 *   1. Concurrent read burst during slow Oracle sync with transient 503 retry
 *   2. Atomic snapshot publish with in-flight pinned requests (single snapshot per request)
 *   3. Failed entity & validation rejection leaves active snapshot untouched with 0 read failures
 *   4. Measures p50/p95/p99/max latencies, error counts, lock/pool stats, sync duration & correctness
 *
 * Usage:
 *   npm --prefix backend run test:load-sync-reads
 */

process.env.TEST_OFFLINE = 'true';
process.env.LLM_EGRESS_MODE = 'DISABLED';

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import { apiRouter } from '../src/routes/api.js';
import { authService } from '../src/services/authService.js';
import { piiPolicyService } from '../src/pii/piiPolicyService.js';
import { snapshotStagingService } from '../src/services/snapshotStagingService.js';
import { snapshotValidationService } from '../src/services/snapshotValidationService.js';
import { snapshotPublicationService } from '../src/services/snapshotPublicationService.js';
import { syncCheckpointService } from '../src/services/syncCheckpointService.js';
import { oracleRequestLimiter, dbWriteLimiter } from '../src/services/syncConcurrencyLimiter.js';
import { ingestionPipeline } from '../src/services/ingestionPipelineService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { distributedLockService } from '../src/services/distributedLockService.js';
import { auditDashboardService } from '../src/services/auditDashboardService.js';
import { auditRawDbService } from '../src/services/auditRawDbService.js';

interface SampleResult {
  endpoint: string;
  status: number;
  latencyMs: number;
  snapshotHeader: string | null;
  ok: boolean;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeLatencies(samples: SampleResult[]) {
  const vals = samples.map((s) => s.latencyMs).sort((a, b) => a - b);
  return {
    count: samples.length,
    errors: samples.filter((s) => !s.ok).length,
    p50Ms: percentile(vals, 50),
    p95Ms: percentile(vals, 95),
    p99Ms: percentile(vals, 99),
    maxMs: vals.length > 0 ? Number(vals[vals.length - 1].toFixed(2)) : 0,
  };
}

async function timedHttp(
  method: 'GET' | 'POST',
  url: string,
  endpointLabel: string,
  token: string,
  body?: any
): Promise<SampleResult> {
  const start = performance.now();
  const payload = body !== undefined ? JSON.stringify(body) : undefined;

  return new Promise((resolve) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          const status = res.statusCode || 0;
          const latencyMs = performance.now() - start;
          const snapshotHeader = (res.headers['x-veyra-snapshot-id'] as string) || null;
          resolve({
            endpoint: endpointLabel,
            status,
            latencyMs,
            snapshotHeader,
            ok: status >= 200 && status < 400,
          });
        });
      }
    );
    req.on('error', () => {
      resolve({
        endpoint: endpointLabel,
        status: 0,
        latencyMs: performance.now() - start,
        snapshotHeader: null,
        ok: false,
      });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

async function runLoadTest() {
  console.log('=== VEYRA-702: Concurrent Reads During Candidate Sync & Publication Load Test ===\n');

  snapshotStagingService.setOfflineMode(true);
  syncCheckpointService.setOfflineMode(true);

  const envHost = 'fusion-702.oraclecloud.com';
  const origHost = process.env.ORACLE_HOST;
  process.env.ORACLE_HOST = envHost;

  const origValidateSession = authService.validateSession.bind(authService);
  const origIsReady = piiPolicyService.isReady.bind(piiPolicyService);
  const origSaveRoles = userRoleRawDbService.saveRawRolesBatch.bind(userRoleRawDbService);
  const origAcquireLock = distributedLockService.acquireLock.bind(distributedLockService);
  const origReleaseLock = distributedLockService.releaseLock.bind(distributedLockService);
  const origGetDashboard = auditDashboardService.getDashboardDataForUser.bind(auditDashboardService);
  const origGetRiskTrend = auditRawDbService.getRiskTrend.bind(auditRawDbService);
  const origGetProductActivity = auditRawDbService.getProductActivitySummary.bind(auditRawDbService);

  (authService as any).validateSession = async () => ({
    valid: true,
    session: {
      userId: 'load-admin-702',
      email: 'admin@veyra.test',
      displayName: 'Load Admin',
      role: 'SITE_ADMIN',
      permissions: ['ALL'],
      isAdmin: true,
    },
  });
  (piiPolicyService as any).isReady = () => true;
  (userRoleRawDbService as any).saveRawRolesBatch = async (batch: any[]) => batch.length;
  // Stub distributedLockService to avoid 9s offline PG ECONNREFUSED delays while preserving mutex semantics
  const heldLocks = new Set<string>();
  (distributedLockService as any).acquireLock = async (_task: string, _by: string, scope?: any) => {
    const key = `${scope?.tenantId || '__GLOBAL__'}:${scope?.domain || 'full'}`;
    if (heldLocks.has(key)) return { acquired: false, lockKey: key, holderId: 'active' };
    heldLocks.add(key);
    return { acquired: true, lockKey: key, holderId: 'load-worker-702' };
  };
  (distributedLockService as any).releaseLock = async (res: any) => {
    const key = typeof res === 'string' ? res : res?.lockKey;
    if (key) heldLocks.delete(key);
    return true;
  };
  (auditDashboardService as any).getDashboardDataForUser = async () => {
    const snapId = await snapshotPublicationService.resolveEffectiveSnapshotId(envHost);
    return { success: true, snapshotId: snapId, metrics: { totalRoles: 100 } };
  };
  (auditRawDbService as any).getRiskTrend = async () => {
    await new Promise((r) => setTimeout(r, 3));
    return [{ date: '2026-12-04', count: 12 }];
  };
  (auditRawDbService as any).getProductActivitySummary = async () => {
    await new Promise((r) => setTimeout(r, 3));
    return [{ product: 'Payables', count: 8 }];
  };

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/api`;

    // Seed baseline active snapshot
    const baseline = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: envHost,
      triggeredBy: 'SEED_702',
    });
    await snapshotStagingService.recordEntityStatus(baseline.snapshotId, 'roles', {
      status: 'COMPLETED',
      recordCount: 100,
    });
    await snapshotValidationService.validateCandidateSnapshot(baseline.snapshotId, {
      requiredDomains: ['roles'],
    });
    const basePub = await snapshotPublicationService.publishValidatedSnapshot(baseline.snapshotId, {
      actor: 'SEED_702',
    });
    assert.equal(basePub.success, true);

    // Scenario 1: Concurrent reads while slow Oracle sync (with transient 503 + retry) runs
    let page1Attempts = 0;
    const slowOracleClient = {
      getRoles: async ({ startIndex }: { count: number; startIndex: number }) => {
        if (startIndex === 1) {
          page1Attempts++;
          if (page1Attempts === 1) {
            const err: any = new Error('Simulated Oracle 503');
            err.response = { status: 503 };
            throw err;
          }
          await new Promise((r) => setTimeout(r, 80));
          return {
            Resources: Array.from({ length: 50 }, (_, i) => ({ id: `r-${i + 1}`, roleName: `ROLE_${i + 1}` })),
            totalResults: 75,
            itemsPerPage: 50,
          };
        }
        await new Promise((r) => setTimeout(r, 80));
        return {
          Resources: Array.from({ length: 25 }, (_, i) => ({ id: `r-${51 + i}`, roleName: `ROLE_${51 + i}` })),
          totalResults: 75,
          itemsPerPage: 50,
        };
      },
    };

    const syncStart = performance.now();
    const syncPromise = ingestionPipeline.run({
      triggeredBy: 'LOAD_TEST_SYNC',
      domains: ['roles'],
      oracleService: { client: slowOracleClient },
    });

    const readSamples: SampleResult[] = [];
    const burstRounds = 10;
    for (let round = 0; round < burstRounds; round++) {
      const batch = await Promise.all([
        timedHttp('GET', `${baseUrl}/overview/stats`, 'GET /api/overview/stats', 'tok'),
        timedHttp('GET', `${baseUrl}/dashboard/risk-trend`, 'GET /api/dashboard/risk-trend', 'tok'),
        timedHttp('GET', `${baseUrl}/dashboard/product-activity`, 'GET /api/dashboard/product-activity', 'tok'),
        timedHttp('POST', `${baseUrl}/chat`, 'POST /api/chat', 'tok', { message: 'How many roles are synced?' }),
        timedHttp('GET', `${baseUrl}/admin/sync/status`, 'GET /api/admin/sync/status', 'tok'),
      ]);
      readSamples.push(...batch);
      await new Promise((r) => setTimeout(r, 15));
    }

    const syncRes = await syncPromise;
    const syncDurationMs = Number((performance.now() - syncStart).toFixed(2));
    assert.equal(syncRes.success, true);
    assert.equal(syncRes.publishedSnapshot?.success, true);
    assert.ok(page1Attempts >= 2, 'Slow Oracle retry must have executed');

    const totalErrors = readSamples.filter((s) => !s.ok).length;
    assert.equal(totalErrors, 0, `Expected 0 read errors during active candidate sync, got ${totalErrors}`);

    // Verify per-endpoint stats
    const endpoints = [
      'GET /api/overview/stats',
      'GET /api/dashboard/risk-trend',
      'GET /api/dashboard/product-activity',
      'POST /api/chat',
      'GET /api/admin/sync/status',
    ];
    const statsByEndpoint: Record<string, ReturnType<typeof summarizeLatencies>> = {};
    for (const ep of endpoints) {
      statsByEndpoint[ep] = summarizeLatencies(readSamples.filter((s) => s.endpoint === ep));
    }

    // Scenario 2: Mid-flight pinning consistency across publish boundary
    const snapBefore = syncRes.publishedSnapshot!.snapshotId;
    const nextCandidate = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: envHost,
      triggeredBy: 'LOAD_TEST_PUBLISH_BOUNDARY',
    });
    await snapshotStagingService.recordEntityStatus(nextCandidate.snapshotId, 'roles', {
      status: 'COMPLETED',
      recordCount: 80,
    });
    await snapshotValidationService.validateCandidateSnapshot(nextCandidate.snapshotId, {
      requiredDomains: ['roles'],
    });

    await snapshotPublicationService.runWithPinnedSnapshot(envHost, async () => {
      const firstRead = await snapshotPublicationService.resolveEffectiveSnapshotId(envHost);
      assert.equal(firstRead, snapBefore);
      const pubNext = await snapshotPublicationService.publishValidatedSnapshot(nextCandidate.snapshotId, {
        actor: 'LOAD_TEST',
      });
      assert.equal(pubNext.success, true);
      const secondRead = await snapshotPublicationService.resolveEffectiveSnapshotId(envHost);
      assert.equal(secondRead, snapBefore, 'In-flight request must not mix versions after mid-request publish');
    });
    assert.equal(await snapshotPublicationService.resolveEffectiveSnapshotId(envHost), nextCandidate.snapshotId);

    // Scenario 3: Failed entity & validation rejection leaves active snapshot unchanged
    const failedSync = await ingestionPipeline.run({
      triggeredBy: 'LOAD_TEST_FAILED_ENTITY',
      domains: ['roles'],
      oracleService: {
        client: {
          getRoles: async () => {
            const err: any = new Error('Unauthorized');
            err.response = { status: 401 };
            throw err;
          },
        },
      },
    });
    assert.equal(failedSync.validationReport, undefined);
    assert.equal(
      await snapshotStagingService.getActiveSnapshotId(envHost),
      nextCandidate.snapshotId,
      'Failed candidate sync must leave active snapshot unchanged'
    );

    const postFailCheck = await timedHttp('GET', `${baseUrl}/overview/stats`, 'GET /api/overview/stats', 'tok');
    assert.equal(postFailCheck.ok, true);
    assert.equal(postFailCheck.snapshotHeader, nextCandidate.snapshotId);

    console.log('\n--- VEYRA-702 Measured Summary ---');
    console.log(JSON.stringify({
      syncDurationMs,
      totalReadRequests: readSamples.length,
      totalReadErrors: totalErrors,
      oracleLimiter: oracleRequestLimiter.getStats(),
      dbWriteLimiter: dbWriteLimiter.getStats(),
      endpoints: statsByEndpoint,
    }, null, 2));
    console.log('\nALL VEYRA-702 LOAD TEST SCENARIOS PASSED');
  } finally {
    (authService as any).validateSession = origValidateSession;
    (piiPolicyService as any).isReady = origIsReady;
    (userRoleRawDbService as any).saveRawRolesBatch = origSaveRoles;
    (distributedLockService as any).acquireLock = origAcquireLock;
    (distributedLockService as any).releaseLock = origReleaseLock;
    (auditDashboardService as any).getDashboardDataForUser = origGetDashboard;
    (auditRawDbService as any).getRiskTrend = origGetRiskTrend;
    (auditRawDbService as any).getProductActivitySummary = origGetProductActivity;
    if (origHost === undefined) delete process.env.ORACLE_HOST;
    else process.env.ORACLE_HOST = origHost;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runLoadTest()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-702 load test failed:', err);
    process.exit(1);
  });
