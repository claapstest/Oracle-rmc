/**
 * VEYRA-403: Candidate Snapshot Completeness & Relationship Validation Test Suite
 *
 * Verifies all VEYRA-403 acceptance criteria:
 *   1. Complete candidate snapshot with valid parent-child relationships transitions to VALIDATED
 *   2. Incomplete required entity or failed child fetch blocks publication (status=FAILED)
 *   3. Legitimate confirmed-empty collections pass; unconfirmed empty collections are blocked
 *   4. Parent-child referential integrity violations (orphan incidents/worksheets) block publication
 *   5. Approved count bounds block publication when violated
 *   6. End-to-end ingestionPipeline.run() produces VALIDATED snapshot + validationReport
 *
 * Usage:
 *   npm --prefix backend run test:snapshot-validation
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';

import { snapshotStagingService } from '../src/services/snapshotStagingService.js';
import { snapshotValidationService } from '../src/services/snapshotValidationService.js';
import { syncCheckpointService } from '../src/services/syncCheckpointService.js';
import { ingestionPipeline } from '../src/services/ingestionPipelineService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';

async function runTests() {
  console.log('=== VEYRA-403: Candidate Snapshot Validation Tests ===\n');
  snapshotStagingService.setOfflineMode(true);
  syncCheckpointService.setOfflineMode(true);

  // 1. Valid complete snapshot with parent-child integrity passes and becomes eligible
  {
    const snap = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: 'fusion-403.oraclecloud.com',
      triggeredBy: 'TEST_403_VALID',
    });

    await snapshotStagingService.stageEntityBatch(snap.snapshotId, snap.environmentHost, 'controls', [
      { controlId: 'CTRL-1', name: 'AP Duplicate Payment' },
    ]);
    await snapshotStagingService.stageEntityBatch(snap.snapshotId, snap.environmentHost, 'controlIncidents', [
      { controlId: 'CTRL-1', resultId: 'INC-100' },
    ]);
    await snapshotStagingService.stageEntityBatch(snap.snapshotId, snap.environmentHost, 'accessCertifications', [
      { certificationId: 'CERT-1', name: 'Q4 Access Review' },
    ]);
    await snapshotStagingService.stageEntityBatch(snap.snapshotId, snap.environmentHost, 'certifierWorksheets', [
      { certificationId: 'CERT-1', id: 'WS-1' },
    ]);

    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'controls', { status: 'COMPLETED', recordCount: 1 });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'controlIncidents', { status: 'COMPLETED', recordCount: 1 });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'accessCertifications', { status: 'COMPLETED', recordCount: 1 });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'certifierWorksheets', { status: 'COMPLETED', recordCount: 1 });

    const report = await snapshotValidationService.validateCandidateSnapshot(snap.snapshotId, {
      requiredDomains: ['controls', 'controlIncidents', 'accessCertifications', 'certifierWorksheets'],
    });

    assert.equal(report.valid, true, 'Valid complete snapshot must pass validation');
    assert.equal(report.blockingFailures.length, 0);
    const elig = await snapshotValidationService.isSnapshotEligibleForPublication(snap.snapshotId);
    assert.equal(elig.eligible, true, 'VALIDATED snapshot must be eligible for publication');
    console.log('PASS [1]: Complete snapshot with valid parent-child integrity transitions to VALIDATED');
  }

  // 2. Incomplete required entity or failed child fetch blocks publication
  {
    const snap = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: 'fusion-403.oraclecloud.com',
      triggeredBy: 'TEST_403_CHILD_FAIL',
    });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'controls', {
      status: 'COMPLETED',
      recordCount: 5,
      childFetchFailed: true,
    });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'roles', {
      status: 'FAILED',
      recordCount: 0,
      error: 'Timeout fetching roles',
    });

    const report = await snapshotValidationService.validateCandidateSnapshot(snap.snapshotId, {
      requiredDomains: ['controls', 'roles'],
    });

    assert.equal(report.valid, false);
    assert.ok(report.blockingFailures.length >= 2);
    const elig = await snapshotValidationService.isSnapshotEligibleForPublication(snap.snapshotId);
    assert.equal(elig.eligible, false, 'Failed/incomplete snapshot must be blocked from publication');
    console.log('PASS [2]: Incomplete entity and failed child fetch block publication');
  }

  // 3. Confirmed empty collection passes; unconfirmed empty rejected
  {
    const snapOk = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: 'fusion-403.oraclecloud.com',
      triggeredBy: 'TEST_403_EMPTY_OK',
    });
    await snapshotStagingService.recordEntityStatus(snapOk.snapshotId, 'controlIncidents', {
      status: 'COMPLETED',
      recordCount: 0,
      confirmedEmpty: true,
    });
    const rOk = await snapshotValidationService.validateCandidateSnapshot(snapOk.snapshotId, {
      requiredDomains: ['controlIncidents'],
    });
    assert.equal(rOk.valid, true, 'Confirmed empty child collection (e.g. GTG-3660354) must pass');

    const snapBad = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: 'fusion-403.oraclecloud.com',
      triggeredBy: 'TEST_403_EMPTY_BAD',
    });
    await snapshotStagingService.recordEntityStatus(snapBad.snapshotId, 'controlIncidents', {
      status: 'COMPLETED',
      recordCount: 0,
      confirmedEmpty: false,
    });
    const rBad = await snapshotValidationService.validateCandidateSnapshot(snapBad.snapshotId, {
      requiredDomains: ['controlIncidents'],
    });
    assert.equal(rBad.valid, false, 'Unconfirmed empty collection must be rejected');
    console.log('PASS [3]: Confirmed-empty contract accepted; unconfirmed empty rejected');
  }

  // 4. Parent-child referential integrity violation blocks publication
  {
    const snap = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: 'fusion-403.oraclecloud.com',
      triggeredBy: 'TEST_403_ORPHAN',
    });
    await snapshotStagingService.stageEntityBatch(snap.snapshotId, snap.environmentHost, 'controls', [
      { controlId: 'CTRL-1', name: 'Valid Control' },
    ]);
    await snapshotStagingService.stageEntityBatch(snap.snapshotId, snap.environmentHost, 'controlIncidents', [
      { controlId: 'CTRL-MISSING', resultId: 'INC-999' },
    ]);
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'controls', { status: 'COMPLETED', recordCount: 1 });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'controlIncidents', { status: 'COMPLETED', recordCount: 1 });

    const report = await snapshotValidationService.validateCandidateSnapshot(snap.snapshotId, {
      requiredDomains: ['controls', 'controlIncidents'],
    });
    assert.equal(report.valid, false, 'Orphan child incident must fail referential integrity');
    assert.ok(report.blockingFailures.some((m) => m.includes('Orphan controlIncident')));
    console.log('PASS [4]: Parent-child referential integrity violation blocks publication');
  }

  // 5. Approved count bounds enforcement
  {
    const snap = await snapshotStagingService.createCandidateSnapshot({
      environmentHost: 'fusion-403.oraclecloud.com',
      triggeredBy: 'TEST_403_BOUNDS',
    });
    await snapshotStagingService.recordEntityStatus(snap.snapshotId, 'roles', { status: 'COMPLETED', recordCount: 3 });

    const report = await snapshotValidationService.validateCandidateSnapshot(snap.snapshotId, {
      requiredDomains: ['roles'],
      approvedMinCounts: { roles: 10 },
    });
    assert.equal(report.valid, false);
    assert.ok(report.blockingFailures.some((m) => m.includes('below approved minimum 10')));
    console.log('PASS [5]: Approved count bounds enforced');
  }

  // 6. End-to-end ingestionPipeline.run() produces VALIDATED snapshot + validationReport
  {
    const origSaveRoles = userRoleRawDbService.saveRawRolesBatch.bind(userRoleRawDbService);
    (userRoleRawDbService as any).saveRawRolesBatch = async (batch: any[]) => batch.length;
    try {
      const mockClient = {
        getRoles: async () => ({
          Resources: [{ id: 'r1', roleName: 'ROLE_TEST_403' }],
          totalResults: 1,
        }),
      };
      const pipeRes = await ingestionPipeline.run({
        triggeredBy: 'TEST_403_PIPELINE',
        domains: ['roles'],
        oracleService: { client: mockClient },
      });
      assert.equal(pipeRes.success, true);
      assert.ok(pipeRes.validationReport, 'PipelineResult must include validationReport');
      assert.equal(pipeRes.validationReport?.valid, true);
      const finalSnap = await snapshotStagingService.getSnapshot(pipeRes.snapshotId!);
      assert.ok(finalSnap?.status === 'VALIDATED' || finalSnap?.status === 'ACTIVE', 'Snapshot must be VALIDATED or ACTIVE');
      console.log('PASS [6]: End-to-end pipeline produces VALIDATED/ACTIVE snapshot with passing validationReport');
    } finally {
      (userRoleRawDbService as any).saveRawRolesBatch = origSaveRoles;
    }
  }

  console.log('\nALL VEYRA-403 TESTS PASSED (6/6 scenarios)');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-403 test suite failed:', err);
    process.exit(1);
  });
