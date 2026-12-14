/**
 * VEYRA-402: Candidate Snapshot Staging Test Suite
 *
 * Verifies all VEYRA-402 acceptance criteria:
 *   1. Candidate snapshot creation (`STAGING`) with run/environment metadata
 *   2. Idempotent staging writes keyed by verified stable source keys
 *   3. Rejection of records missing a verified stable source key
 *   4. Protected VEYRA platform & PII tables remain outside Oracle snapshot replacement
 *   5. Candidate rows remain invisible to normal readers (`activeSnapshotId` untouched)
 *   6. Per-entity status, counts, checkpoint cursor & sanitized errors persisted
 *   7. Ingestion pipeline creates candidate snapshot and records entity status end-to-end
 *
 * Usage:
 *   npm --prefix backend run test:snapshot-staging
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';

import {
  snapshotStagingService,
  extractStableSourceKey,
  PROTECTED_PLATFORM_TABLES,
} from '../src/services/snapshotStagingService.js';
import { syncCheckpointService } from '../src/services/syncCheckpointService.js';
import { ingestionPipeline } from '../src/services/ingestionPipelineService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';

async function runTests() {
  console.log('=== VEYRA-402: Candidate Snapshot Staging Tests ===\n');
  snapshotStagingService.setOfflineMode(true);
  syncCheckpointService.setOfflineMode(true);

  // 1. Candidate snapshot creation
  const snap = await snapshotStagingService.createCandidateSnapshot({
    environmentHost: 'fusion-test.oraclecloud.com',
    mode: 'ORACLE_FUSION',
    triggeredBy: 'TEST_402',
    workerHolderId: 'worker-402',
  });
  assert.ok(snap.snapshotId.startsWith('snap_'));
  assert.equal(snap.status, 'STAGING');
  assert.equal(snap.environmentHost, 'fusion-test.oraclecloud.com');
  console.log('PASS [1]: Candidate snapshot created in STAGING state');

  // 2. Idempotent candidate writes using verified stable source keys
  const batch1 = await snapshotStagingService.stageEntityBatch(
    snap.snapshotId,
    snap.environmentHost,
    'roles',
    [
      { roleCode: 'FIN_AP_MGR', roleName: 'Accounts Payable Manager' },
      { roleCode: 'FIN_GL_SPEC', roleName: 'General Ledger Specialist' },
      { roleCode: 'FIN_AP_MGR', roleName: 'Accounts Payable Manager (Updated)' },
    ]
  );
  assert.equal(batch1.staged, 2);
  assert.equal(batch1.deduplicated, 1);

  // Re-staging the same stable key updates idempotently without growing row count
  await snapshotStagingService.stageEntityBatch(
    snap.snapshotId,
    snap.environmentHost,
    'roles',
    [{ roleCode: 'FIN_AP_MGR', roleName: 'Accounts Payable Manager v2' }]
  );
  const stagedRoles = await snapshotStagingService.getCandidateRecords(snap.snapshotId, 'roles');
  assert.equal(stagedRoles.length, 2);
  const apMgr = stagedRoles.find((r) => r.sourceKey === 'FIN_AP_MGR');
  assert.equal(apMgr?.payload.roleName, 'Accounts Payable Manager v2');
  console.log('PASS [2]: Idempotent staging writes keyed by verified stable source keys');

  // 3. Reject records missing verified stable source key
  assert.throws(
    () => extractStableSourceKey('controls', { name: 'Control without ID' }),
    /Missing verified stable source key/
  );
  assert.equal(
    extractStableSourceKey('roleHierarchy', { parentRoleName: 'JOB_A', childRoleName: 'DUTY_B' }),
    'JOB_A::DUTY_B'
  );
  console.log('PASS [3]: Missing stable source keys rejected; composite natural keys enforced');

  // 4. Protected platform & PII tables excluded
  for (const tbl of ['veyra_user', 'veyra_role', 'veyra_session', 'veyra_audit_event', 'pii_field_registry']) {
    assert.ok(PROTECTED_PLATFORM_TABLES.has(tbl), `${tbl} must remain protected outside Oracle snapshot`);
  }
  console.log('PASS [4]: Protected VEYRA platform & PII tables verified outside snapshot scope');

  // 5. Candidate rows remain invisible to normal active-snapshot readers until publish
  const activeBeforePublish = await snapshotStagingService.getActiveSnapshotId(snap.environmentHost);
  assert.equal(activeBeforePublish, null, 'Active snapshot pointer must remain null while candidate is STAGING');
  console.log('PASS [5]: Candidate snapshot invisible to normal active-snapshot readers');

  // 6. Per-entity status, counts, checkpoint cursor & sanitized error tracking
  await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'roles', {
    status: 'COMPLETED',
    recordCount: 2,
    checkpointCursor: 'roles:3',
  });
  await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'controls', {
    status: 'FAILED',
    recordCount: 0,
    error: 'Upstream failed with transient error 503 during extraction',
  });
  const updatedSnap = await snapshotStagingService.getSnapshot(snap.snapshotId);
  assert.equal(updatedSnap?.entityStatus.roles.status, 'COMPLETED');
  assert.equal(updatedSnap?.entityStatus.roles.recordCount, 2);
  assert.equal(updatedSnap?.entityStatus.controls.status, 'FAILED');
  assert.ok(updatedSnap?.entityStatus.controls.sanitizedError);
  console.log('PASS [6]: Per-entity status, counts, checkpoint & sanitized errors recorded');

  // 7. End-to-end pipeline run creates candidate snapshot and records entity status
  const origSaveRoles = userRoleRawDbService.saveRawRolesBatch.bind(userRoleRawDbService);
  (userRoleRawDbService as any).saveRawRolesBatch = async (batch: any[]) => batch.length;
  try {
    const mockClient = {
      getRoles: async () => ({
        Resources: [{ id: 'r1', roleName: 'ROLE_TEST_402' }],
        totalResults: 1,
      }),
    };
    const pipeRes = await ingestionPipeline.run({
      triggeredBy: 'TEST_402_PIPELINE',
      domains: ['roles'],
      oracleService: { client: mockClient },
    });
    assert.equal(pipeRes.success, true);
    assert.ok(pipeRes.snapshotId, 'PipelineResult must expose candidate snapshotId');
    const pipeSnap = await snapshotStagingService.getSnapshot(pipeRes.snapshotId!);
    assert.equal(pipeSnap?.entityStatus.roles?.status, 'COMPLETED');
    console.log('PASS [7]: Pipeline run creates candidate snapshot and records entity completion');
  } finally {
    (userRoleRawDbService as any).saveRawRolesBatch = origSaveRoles;
  }

  console.log('\nALL VEYRA-402 TESTS PASSED (7/7 scenarios)');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-402 test suite failed:', err);
    process.exit(1);
  });
