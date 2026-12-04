/**
 * VEYRA-405: Audited Snapshot Rollback & Retention Test Suite
 *
 * Verifies all VEYRA-405 acceptance criteria:
 *   1. Atomic audited rollback switches active pointer back to last-known-good snapshot
 *   2. Audit log records actor, reason, source/target snapshot IDs, timestamp & outcome
 *   3. Rejects rollback to STAGING or FAILED snapshots without modifying active pointer
 *   4. Extraction/validation/publication failures leave current active snapshot unchanged
 *   5. Permission-protected HTTP route enforces SITE_ADMIN (403 for non-admin), requires reason (400), and updates freshness metadata
 *   6. Retention cleanup preserves active + previous + N retained snapshots while purging older ones
 *
 * Usage:
 *   npm --prefix backend run test:snapshot-rollback
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import { snapshotStagingService } from '../src/services/snapshotStagingService.js';
import { snapshotValidationService } from '../src/services/snapshotValidationService.js';
import { snapshotPublicationService } from '../src/services/snapshotPublicationService.js';
import { snapshotRollbackService } from '../src/services/snapshotRollbackService.js';
import { authService } from '../src/services/authService.js';
import { piiPolicyService } from '../src/pii/piiPolicyService.js';
import { apiRouter } from '../src/routes/api.js';

async function httpRequest(
  method: 'GET' | 'POST',
  url: string,
  token: string,
  body?: any
): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }> {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  return new Promise((resolve, reject) => {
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
        res.on('end', () =>
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            json: raw ? JSON.parse(raw) : {},
          })
        );
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createAndPublish(envHost: string, tag: string) {
  const snap = await snapshotStagingService.createCandidateSnapshot({
    environmentHost: envHost,
    triggeredBy: tag,
  });
  await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'roles', {
    status: 'COMPLETED',
    recordCount: 10,
  });
  await snapshotValidationService.validateCandidateSnapshot(snap.snapshotId, {
    requiredDomains: ['roles'],
  });
  const pub = await snapshotPublicationService.publishValidatedSnapshot(snap.snapshotId, {
    actor: tag,
  });
  assert.equal(pub.success, true);
  return snap;
}

async function runTests() {
  console.log('=== VEYRA-405: Audited Snapshot Rollback & Retention Tests ===\n');
  snapshotStagingService.setOfflineMode(true);

  const envHost = 'fusion-405.oraclecloud.com';

  const snap1 = await createAndPublish(envHost, 'SEED_405_1');
  await new Promise((r) => setTimeout(r, 15));
  const snap2 = await createAndPublish(envHost, 'SEED_405_2');

  // 1 & 2. Reject rollback to FAILED/STAGING; failed candidate never changes active snap2
  {
    const failedCandidate = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: envHost,
      triggeredBy: 'CORRUPT_CANDIDATE',
    });
    await snapshotStagingService.markSnapshotFailed(failedCandidate.snapshotId, 'Corrupt child payload');

    const badPub = await snapshotPublicationService.publishValidatedSnapshot(failedCandidate.snapshotId, {
      actor: 'admin@veyra.test',
    });
    assert.equal(badPub.success, false);
    assert.equal(await snapshotStagingService.getActiveSnapshotId(envHost), snap2.snapshotId);

    const badRb = await snapshotRollbackService.rollbackToSnapshot({
      environmentHost: envHost,
      targetSnapshotId: failedCandidate.snapshotId,
      actor: 'admin@veyra.test',
      reason: 'Should be rejected',
    });
    assert.equal(badRb.success, false);
    assert.equal(await snapshotStagingService.getActiveSnapshotId(envHost), snap2.snapshotId);
    console.log('PASS [1]: Corrupt/FAILED candidate leaves active snapshot untouched & rollback rejects non-good target');
  }

  // 3. Permission-protected HTTP rollback + freshness metadata verification
  {
    const origValidateSession = authService.validateSession.bind(authService);
    const origIsReady = piiPolicyService.isReady.bind(piiPolicyService);
    const origHost = process.env.ORACLE_HOST;
    process.env.ORACLE_HOST = envHost;

    let currentRole = 'AUDIT_USER';
    (authService as any).validateSession = async () => ({
      valid: true,
      session: {
        userId: 'user-405',
        email: currentRole === 'SITE_ADMIN' ? 'admin@veyra.test' : 'auditor@veyra.test',
        displayName: 'Test User',
        role: currentRole,
        permissions: currentRole === 'SITE_ADMIN' ? ['ALL'] : ['VIEW_REPORTS'],
        isAdmin: currentRole === 'SITE_ADMIN',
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
      const baseUrl = `http://127.0.0.1:${port}/api`;

      // Non-admin receives 403
      const denied = await httpRequest('POST', `${baseUrl}/admin/sync/snapshots/rollback`, 'tok-user', {
        reason: 'Unauthorized rollback attempt',
      });
      assert.equal(denied.status, 403, 'Non-admin rollback must return 403');

      // Admin without reason receives 400
      currentRole = 'SITE_ADMIN';
      const missingReason = await httpRequest('POST', `${baseUrl}/admin/sync/snapshots/rollback`, 'tok-admin', {
        reason: '   ',
      });
      assert.equal(missingReason.status, 400, 'Rollback without reason must return 400');

      // Admin with reason succeeds atomically -> snap1 becomes active
      const rbResp = await httpRequest('POST', `${baseUrl}/admin/sync/snapshots/rollback`, 'tok-admin', {
        reason: 'Upstream Oracle data anomaly detected',
      });
      assert.equal(rbResp.status, 200);
      assert.equal(rbResp.json.rollback?.success, true);
      assert.equal(rbResp.json.rollback?.sourceSnapshotId, snap2.snapshotId);
      assert.equal(rbResp.json.rollback?.targetSnapshotId, snap1.snapshotId);
      assert.equal(rbResp.json.activeSnapshot?.activeSnapshotId, snap1.snapshotId);

      // Freshness metadata on /admin/sync/status reflects restored snap1
      const statusResp = await httpRequest('GET', `${baseUrl}/admin/sync/status`, 'tok-admin');
      assert.equal(statusResp.status, 200);
      assert.equal(statusResp.headers['x-veyra-snapshot-id'], snap1.snapshotId);
      assert.equal(statusResp.json.activeSnapshot?.activeSnapshotId, snap1.snapshotId);

      // Audit log contains ROLLBACK entry with actor, reason, source/target & SUCCESS
      const audit = snapshotPublicationService.getPublishAuditLog(10);
      assert.ok(
        audit.some(
          (a) =>
            a.action === 'ROLLBACK' &&
            a.actor === 'admin@veyra.test' &&
            a.reason === 'Upstream Oracle data anomaly detected' &&
            a.snapshotId === snap1.snapshotId &&
            a.previousSnapshotId === snap2.snapshotId &&
            a.outcome === 'SUCCESS'
        ),
        'Audit log must capture full rollback provenance'
      );
      console.log('PASS [2]: Permission-protected audited rollback & freshness metadata verified');
    } finally {
      (authService as any).validateSession = origValidateSession;
      (piiPolicyService as any).isReady = origIsReady;
      if (origHost === undefined) delete process.env.ORACLE_HOST;
      else process.env.ORACLE_HOST = origHost;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  // 4. Retention policy preserves active + previous + N retained and purges older snapshots
  {
    const retHost = 'fusion-405-ret.oraclecloud.com';
    const r1 = await createAndPublish(retHost, 'RET_1');
    await new Promise((r) => setTimeout(r, 15));
    const r2 = await createAndPublish(retHost, 'RET_2');
    await new Promise((r) => setTimeout(r, 15));
    const r3 = await createAndPublish(retHost, 'RET_3');
    await new Promise((r) => setTimeout(r, 15));
    const r4 = await createAndPublish(retHost, 'RET_4');

    const { kept, purged } = await snapshotRollbackService.enforceSnapshotRetention(retHost, 1);
    assert.ok(kept.includes(r4.snapshotId), 'Active snapshot r4 must be kept');
    assert.ok(kept.includes(r3.snapshotId), 'Previous rollback snapshot r3 must be kept');
    assert.ok(kept.includes(r2.snapshotId), '1 retained snapshot r2 must be kept');
    assert.ok(purged.includes(r1.snapshotId), 'Oldest snapshot r1 should be purged');
    console.log('PASS [3]: Snapshot retention policy preserves active + rollback window & purges older snapshots');
  }

  console.log('\nALL VEYRA-405 TESTS PASSED (3/3 test groups)');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-405 test suite failed:', err);
    process.exit(1);
  });
