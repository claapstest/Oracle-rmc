/**
 * VEYRA-403: Candidate Snapshot Completeness & Relationship Validation Service
 *
 * Validates a staged candidate snapshot (`STAGING`) before it can be published (`VEYRA-404`):
 *   - Source completion signals & required entity completeness
 *   - Legitimate confirmed-empty collections vs failed/missing child fetches
 *   - Unique verified stable source keys (no duplicate pages/records)
 *   - Logical parent-child referential integrity (controls->incidents, certifications->worksheets)
 *   - Approved count bounds (when explicitly configured)
 *   - Persists structured validation report (`veyra_sync_snapshots.validation_report`)
 */

import {
  snapshotStagingService,
  extractStableSourceKey,
  type CandidateEntityType,
  type StagedCandidateRecord,
  type SyncSnapshotRecord,
} from './snapshotStagingService.js';
import { syncCheckpointService } from './syncCheckpointService.js';

export interface ValidationRuleResult {
  ruleId: string;
  name: string;
  passed: boolean;
  severity: 'BLOCKING' | 'WARNING';
  counts: Record<string, number>;
  errors: string[];
}

export interface SnapshotValidationReport {
  snapshotId: string;
  environmentHost: string;
  valid: boolean;
  validatedAt: string;
  blockingFailures: string[];
  warnings: string[];
  summaryCounts: Record<string, number>;
  rules: ValidationRuleResult[];
}

export interface ValidateSnapshotOptions {
  requiredDomains?: string[];
  approvedMinCounts?: Record<string, number>;
}

export class SnapshotValidationService {
  public async validateCandidateSnapshot(
    snapshotId: string,
    options: ValidateSnapshotOptions = {}
  ): Promise<SnapshotValidationReport> {
    const validatedAt = new Date().toISOString();
    const rules: ValidationRuleResult[] = [];
    const blockingFailures: string[] = [];
    const warnings: string[] = [];

    const snap = await snapshotStagingService.getSnapshot(snapshotId);
    if (!snap) {
      const missingRule: ValidationRuleResult = {
        ruleId: 'RULE-SNAPSHOT-EXISTS',
        name: 'Candidate snapshot exists in STAGING state',
        passed: false,
        severity: 'BLOCKING',
        counts: { found: 0 },
        errors: [`Candidate snapshot "${snapshotId}" not found`],
      };
      return {
        snapshotId,
        environmentHost: 'unknown',
        valid: false,
        validatedAt,
        blockingFailures: missingRule.errors,
        warnings,
        summaryCounts: {},
        rules: [missingRule],
      };
    }

    await snapshotStagingService.updateSnapshotValidation(snapshotId, {
      status: 'VALIDATING',
      validationReport: { inProgressAt: validatedAt },
    });

    // Rule 1: Snapshot status eligibility
    const statusOk = snap.status === 'STAGING' || snap.status === 'VALIDATING';
    rules.push({
      ruleId: 'RULE-SNAPSHOT-STATUS',
      name: 'Snapshot is in STAGING/VALIDATING state',
      passed: statusOk,
      severity: 'BLOCKING',
      counts: { eligible: statusOk ? 1 : 0 },
      errors: statusOk ? [] : [`Snapshot "${snapshotId}" has ineligible status "${snap.status}"`],
    });

    // Rule 2: Required entity groups completed without errors or failed child calls
    const requiredDomains =
      options.requiredDomains && options.requiredDomains.length > 0
        ? options.requiredDomains
        : Object.keys(snap.entityStatus || {});

    const entityErrors: string[] = [];
    const summaryCounts: Record<string, number> = {};
    let completedCount = 0;

    for (const domain of requiredDomains) {
      const st = snap.entityStatus?.[domain];
      if (!st) {
        entityErrors.push(`Required entity "${domain}" is missing from snapshot entity_status`);
        continue;
      }
      summaryCounts[domain] = st.recordCount;
      if (st.status !== 'COMPLETED') {
        entityErrors.push(
          `Required entity "${domain}" is incomplete (status=${st.status}${st.sanitizedError ? `, error=${st.sanitizedError}` : ''})`
        );
        continue;
      }
      if (st.childFetchFailed) {
        entityErrors.push(`Required entity "${domain}" reported a failed child fetch`);
        continue;
      }
      if (st.sanitizedError) {
        entityErrors.push(`Required entity "${domain}" recorded error: ${st.sanitizedError}`);
        continue;
      }
      const cp = await syncCheckpointService.getCheckpoint(domain);
      if (cp && cp.status === 'FAILED') {
        entityErrors.push(`Checkpoint for "${domain}" is marked FAILED`);
        continue;
      }
      completedCount++;
    }

    if (requiredDomains.length === 0) {
      entityErrors.push('Snapshot has no recorded required entities');
    }

    rules.push({
      ruleId: 'RULE-REQUIRED-ENTITIES-COMPLETE',
      name: 'All required entities completed without child or checkpoint failures',
      passed: entityErrors.length === 0,
      severity: 'BLOCKING',
      counts: { required: requiredDomains.length, completed: completedCount },
      errors: entityErrors,
    });

    // Rule 3: Legitimate empty collections vs unconfirmed empty
    const emptyErrors: string[] = [];
    let confirmedEmptyCount = 0;
    for (const domain of requiredDomains) {
      const st = snap.entityStatus?.[domain];
      if (st && st.status === 'COMPLETED' && st.recordCount === 0) {
        if (st.confirmedEmpty === false) {
          emptyErrors.push(`Entity "${domain}" returned 0 records without contract confirmation`);
        } else {
          confirmedEmptyCount++;
        }
      }
    }
    rules.push({
      ruleId: 'RULE-EMPTY-CONTRACT',
      name: 'Empty collections/children confirmed by Oracle contract',
      passed: emptyErrors.length === 0,
      severity: 'BLOCKING',
      counts: { confirmedEmpty: confirmedEmptyCount },
      errors: emptyErrors,
    });

    // Rule 4: Unique verified stable source keys across staged candidate records
    const stagedRecords = await snapshotStagingService.getCandidateRecords(snapshotId);
    const keyErrors: string[] = [];
    const seenByEntity = new Map<CandidateEntityType, Set<string>>();
    const stagedByEntity = new Map<CandidateEntityType, StagedCandidateRecord[]>();

    for (const rec of stagedRecords) {
      let list = stagedByEntity.get(rec.entityType);
      if (!list) {
        list = [];
        stagedByEntity.set(rec.entityType, list);
      }
      list.push(rec);

      let seen = seenByEntity.get(rec.entityType);
      if (!seen) {
        seen = new Set<string>();
        seenByEntity.set(rec.entityType, seen);
      }
      try {
        const verifiedKey = extractStableSourceKey(rec.entityType, rec.payload);
        if (seen.has(verifiedKey)) {
          keyErrors.push(`Duplicate stable key "${verifiedKey}" detected in entity "${rec.entityType}"`);
        } else {
          seen.add(verifiedKey);
        }
      } catch (e: any) {
        keyErrors.push(e?.message || `Invalid stable key in entity "${rec.entityType}"`);
      }
    }

    rules.push({
      ruleId: 'RULE-UNIQUE-STABLE-KEYS',
      name: 'All staged candidate records have unique verified stable source keys',
      passed: keyErrors.length === 0,
      severity: 'BLOCKING',
      counts: { stagedRecords: stagedRecords.length, duplicateOrInvalidKeys: keyErrors.length },
      errors: keyErrors,
    });

    // Rule 5: Parent-child referential integrity across staged entities
    const refErrors: string[] = [];
    let linksChecked = 0;

    const stagedControls = stagedByEntity.get('controls');
    const stagedIncidents = stagedByEntity.get('controlIncidents');
    if (stagedControls && stagedIncidents && stagedIncidents.length > 0) {
      const controlKeys = new Set(stagedControls.map((c) => c.sourceKey));
      for (const inc of stagedIncidents) {
        linksChecked++;
        const parentCtrl = String(inc.payload?.controlId || inc.payload?.control_id || '').trim();
        if (!parentCtrl || !controlKeys.has(parentCtrl)) {
          refErrors.push(
            `Orphan controlIncident "${inc.sourceKey}" references missing parent controlId "${parentCtrl || 'empty'}"`
          );
        }
      }
    }

    const stagedCerts = stagedByEntity.get('accessCertifications');
    const stagedWorksheets = stagedByEntity.get('certifierWorksheets');
    if (stagedCerts && stagedWorksheets && stagedWorksheets.length > 0) {
      const certKeys = new Set(stagedCerts.map((c) => c.sourceKey));
      for (const ws of stagedWorksheets) {
        linksChecked++;
        const parentCert = String(ws.payload?.certificationId || ws.payload?.certification_id || '').trim();
        if (!parentCert || !certKeys.has(parentCert)) {
          refErrors.push(
            `Orphan certifierWorksheet "${ws.sourceKey}" references missing parent certificationId "${parentCert || 'empty'}"`
          );
        }
      }
    }

    rules.push({
      ruleId: 'RULE-PARENT-CHILD-INTEGRITY',
      name: 'Parent-child referential integrity across staged entities',
      passed: refErrors.length === 0,
      severity: 'BLOCKING',
      counts: { linksChecked, orphanLinks: refErrors.length },
      errors: refErrors,
    });

    // Rule 6: Approved count anomaly bounds (only when explicitly configured)
    const countErrors: string[] = [];
    if (options.approvedMinCounts) {
      for (const [entity, minExpected] of Object.entries(options.approvedMinCounts)) {
        const actual = snap.entityStatus?.[entity]?.recordCount ?? 0;
        if (actual < minExpected) {
          countErrors.push(`Entity "${entity}" count ${actual} is below approved minimum ${minExpected}`);
        }
      }
    }
    rules.push({
      ruleId: 'RULE-APPROVED-COUNT-BOUNDS',
      name: 'Counts satisfy approved minimum thresholds',
      passed: countErrors.length === 0,
      severity: 'BLOCKING',
      counts: { checkedRules: options.approvedMinCounts ? Object.keys(options.approvedMinCounts).length : 0 },
      errors: countErrors,
    });

    for (const r of rules) {
      if (!r.passed) {
        if (r.severity === 'BLOCKING') blockingFailures.push(...r.errors);
        else warnings.push(...r.errors);
      }
    }

    const valid = blockingFailures.length === 0;
    const report: SnapshotValidationReport = {
      snapshotId,
      environmentHost: snap.environmentHost,
      valid,
      validatedAt,
      blockingFailures,
      warnings,
      summaryCounts,
      rules,
    };

    await snapshotStagingService.updateSnapshotValidation(snapshotId, {
      status: valid ? 'VALIDATED' : 'FAILED',
      validationReport: report as unknown as Record<string, unknown>,
    });

    return report;
  }

  public async isSnapshotEligibleForPublication(snapshotId: string): Promise<{
    eligible: boolean;
    snapshot: SyncSnapshotRecord | null;
    reason?: string;
  }> {
    const snap = await snapshotStagingService.getSnapshot(snapshotId);
    if (!snap) {
      return { eligible: false, snapshot: null, reason: `Snapshot "${snapshotId}" not found` };
    }
    if (snap.status !== 'VALIDATED') {
      return {
        eligible: false,
        snapshot: snap,
        reason: `Snapshot "${snapshotId}" has status "${snap.status}" (must be VALIDATED)`,
      };
    }
    if ((snap.validationReport as any)?.valid !== true) {
      return {
        eligible: false,
        snapshot: snap,
        reason: `Snapshot "${snapshotId}" does not have a passing validationReport`,
      };
    }
    return { eligible: true, snapshot: snap };
  }
}

export const snapshotValidationService = new SnapshotValidationService();
