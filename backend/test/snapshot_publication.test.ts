/**
 * VEYRA-404: Atomic Snapshot Publication & Request Pinning Test Suite
 *
 * Verifies all VEYRA-404 acceptance criteria:
 *   1. Unvalidated (STAGING / FAILED) snapshots are strictly rejected from publication
 *   2. Validated snapshot publishes atomically, retains previous snapshot, audits & busts caches
 *   3. In-flight request pinning (`runWithPinnedSnapshot`) prevents cross-entity version mixing
 *   4. Express `GET /api/admin/sync/status` returns `Cache-Control: no-store`, `X-Veyra-Snapshot-Id`, and `activeSnapshot`
 *   5. End-to-end `ingestionPipeline.run()` atomically publishes validated snapshot
 *
 * Usage:
 *   npm --prefix backend run test:snapshot-publish
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import { snapshotStagingService } from '../src/services/snapshotStagingService.js';
import { snapshotValidationService } from '../src/services/snapshotValidationService.js';
import { snapshotPublicationService } from '../src/services/snapshotPublicationService.js';
import { syncCheckpointService } from '../src/services/syncCheckpointService.js';
import { ingestionPipeline } from '../src/services/ingestionPipelineService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { authService } from '../src/services/authService.js';
import { piiPolicyService } from '../src/pii/piiPolicyService.js';
import { apiRouter } from '../src/routes/api.js';

async function httpGet(url: string, token: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () =>
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          json: raw ? JSON.parse(raw) : {},
        })
      );
    });
    req.on('error', reject);
    req.end();
  });
}

async function runTests() {
  console.log('=== VEYRA-404: Atomic Snapshot Publication & Request Pinning Tests ===\n');
  snapshotStagingService.setOfflineMode(true);
  syncCheckpointService.setOfflineMode(true);

  const envHost = 'fusion-404.oraclecloud.com';

  // 1. Reject unvalidated STAGING snapshot
  {
    const unvalidated = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: envHost,
      triggeredBy: 'TEST_404_UNVALIDATED',
    });
    const res = await snapshotPublicationService.publishValidatedSnapshot(unvalidated.snapshotId, {
      actor: 'admin@veyra.test',
    });
    assert.equal(res.success, false, 'Unvalidated snapshot must not publish');
    assert.equal(await snapshotStagingService.getActiveSnapshotId(envHost), null);
    console.log('PASS [1]: Unvalidated snapshot rejected without touching active pointer');
  }

  // 2. Atomic publish of snap1 -> snap2 retains snap1, audits, and busts caches
  let cacheInvalidations = 0;
  snapshotPublicationService.registerCacheInvalidationHook(() => {
    cacheInvalidations++;
  });

  const snap1 = await snapshotStagingService.createCandidateSnapshot({
    environmentHost: envHost,
    triggeredBy: 'TEST_404_1',
  });
  await snapshotStagingService.recordEntityStatus(snap1.snapshotId, 'roles', { status: 'COMPLETED', recordCount: 10 });
  await snapshotValidationService.validateCandidateSnapshot(snap1.snapshotId, { requiredDomains: ['roles'] });

  const pub1 = await snapshotPublicationService.publishValidatedSnapshot(snap1.snapshotId, {
    actor: 'admin@veyra.test',
  });
  assert.equal(pub1.success, true);
  assert.equal(pub1.snapshotId, snap1.snapshotId);
  assert.equal(pub1.previousSnapshotId, null);
  assert.equal(cacheInvalidations, 1);

  const snap2 = await snapshotStagingService.createCandidateSnapshot({
    environmentHost: envHost,
    triggeredBy: 'TEST_404_2',
  });
  await snapshotStagingService.recordEntityStatus(snap2.snapshotId, 'roles', { status: 'COMPLETED', recordCount: 12 });
  await snapshotValidationService.validateCandidateSnapshot(snap2.snapshotId, { requiredDomains: ['roles'] });

  // 3. In-flight request pinning prevents mid-request version mixing
  await snapshotPublicationService.runWithPinnedSnapshot(envHost, async () => {
    const beforePublish = await snapshotPublicationService.resolveEffectiveSnapshotId(envHost);
    assert.equal(beforePublish, snap1.snapshotId);

    // Publish snap2 while this request is still in-flight
    const pub2 = await snapshotPublicationService.publishValidatedSnapshot(snap2.snapshotId, {
      actor: 'admin@veyra.test',
    });
    assert.equal(pub2.success, true);
    assert.equal(pub2.previousSnapshotId, snap1.snapshotId);

    // Same in-flight request must STILL see snap1
    const duringInFlight = await snapshotPublicationService.resolveEffectiveSnapshotId(envHost);
    assert.equal(duringInFlight, snap1.snapshotId, 'In-flight request must remain pinned to snap1');
  });

  // New request sees snap2, and snap1 is RETAINED
  const afterRequest = await snapshotPublicationService.resolveEffectiveSnapshotId(envHost);
  assert.equal(afterRequest, snap2.snapshotId);
  const retainedSnap1 = await snapshotStagingService.getSnapshot(snap1.snapshotId);
  assert.equal(retainedSnap1?.status, 'RETAINED');
  const auditLog = snapshotPublicationService.getPublishAuditLog(5);
  assert.ok(auditLog.some((a) => a.snapshotId === snap2.snapshotId && a.outcome === 'SUCCESS' && a.actor === 'admin@veyra.test'));
  console.log('PASS [2 & 3]: Atomic publish, retention, audit log, cache busting & request pinning verified');

  // 4. Express GET /api/admin/sync/status exposes activeSnapshot, X-Veyra-Snapshot-Id & no-store
  {
    const origValidateSession = authService.validateSession.bind(authService);
    const origIsReady = piiPolicyService.isReady.bind(piiPolicyService);
    const origHost = process.env.ORACLE_HOST;
    process.env.ORACLE_HOST = envHost;

    (authService as any).validateSession = async () => ({
      valid: true,
      session: {
        userId: 'admin-404',
        email: 'admin@veyra.test',
        displayName: 'Admin',
        role: 'SITE_ADMIN',
        permissions: ['ALL'],
        isAdmin: true,
      },
    });
    (piiPolicyService as any).isReady = () => true;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as { port: number }).port;
      const resp = await httpGet(`http://127.0.0.1:${port}/api/admin/sync/status`, 'admin-tok');
      assert.equal(resp.status, 200);
      assert.equal(resp.headers['cache-control'], 'no-store');
      assert.equal(resp.headers['x-veyra-snapshot-id'], snap2.snapshotId);
      assert.equal(resp.json.activeSnapshot?.activeSnapshotId, snap2.snapshotId);
      assert.equal(resp.json.activeSnapshot?.previousSnapshotId, snap1.snapshotId);
      console.log('PASS [4]: GET /api/admin/sync/status returns activeSnapshot, X-Veyra-Snapshot-Id & no-store');
    } finally {
      (authService as any).validateSession = origValidateSession;
      (piiPolicyService as any).isReady = origIsReady;
      if (origHost === undefined) delete process.env.ORACLE_HOST;
      else process.env.ORACLE_HOST = origHost;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  // 5. End-to-end pipeline publishes validated snapshot automatically
  {
    const origSaveRoles = userRoleRawDbService.saveRawRolesBatch.bind(userRoleRawDbService);
    (userRoleRawDbService as any).saveRawRolesBatch = async (batch: any[]) => batch.length;
    try {
      const mockClient = {
        getRoles: async () => ({
          Resources: [{ id: 'r1', roleName: 'ROLE_TEST_404' }],
          totalResults: 1,
        }),
      };
      const pipeRes = await ingestionPipeline.run({
        triggeredBy: 'TEST_404_PIPELINE',
        domains: ['roles'],
        oracleService: { client: mockClient },
      });
      assert.equal(pipeRes.success, true);
      assert.equal(pipeRes.publishedSnapshot?.success, true);
      assert.equal(pipeRes.publishedSnapshot?.snapshotId, pipeRes.snapshotId);
      console.log('PASS [5]: End-to-end pipeline stages, validates, and atomically publishes snapshot');
    } finally {
      (userRoleRawDbService as any).saveRawRolesBatch = origSaveRoles;
    }
  }

  console.log('\nALL VEYRA-404 TESTS PASSED (5/5 scenarios)');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-404 test suite failed:', err);
    process.exit(1);
  });
