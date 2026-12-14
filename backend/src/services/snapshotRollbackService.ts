/**
 * VEYRA-405 (ADR-001 VEYRA-401): Audited Snapshot Rollback & Retention Service
 *
 * Implements:
 *   1. Permission-protected atomic rollback to the last-known-good (`RETAINED` / `VALIDATED`) snapshot
 *   2. Full audit trail (actor, reason, sourceSnapshotId, targetSnapshotId, timestamp, outcome)
 *   3. Bounded snapshot retention preserving active + previous rollback target + N retained snapshots
 */

import { snapshotStagingService } from './snapshotStagingService.js';
import { snapshotPublicationService } from './snapshotPublicationService.js';

export interface RollbackRequestOptions {
  environmentHost: string;
  targetSnapshotId?: string;
  actor: string;
  reason: string;
}

export interface RollbackResult {
  success: boolean;
  environmentHost: string;
  sourceSnapshotId: string | null;
  targetSnapshotId: string | null;
  rolledBackAt?: string;
  error?: string;
}

export class SnapshotRollbackService {
  public async rollbackToSnapshot(options: RollbackRequestOptions): Promise<RollbackResult> {
    const now = new Date().toISOString();
    const envHost = options.environmentHost || 'default';
    const currentPtr = await snapshotStagingService.getActivePointerInfo(envHost);
    const sourceSnapshotId = currentPtr.activeSnapshotId;
    const targetSnapshotId = options.targetSnapshotId || currentPtr.previousSnapshotId;

    if (!targetSnapshotId) {
      const msg = 'No previous or target snapshot available for rollback';
      snapshotPublicationService.recordAuditEntry({
        action: 'ROLLBACK',
        snapshotId: 'none',
        previousSnapshotId: sourceSnapshotId,
        environmentHost: envHost,
        actor: options.actor,
        reason: options.reason,
        timestamp: now,
        outcome: 'REJECTED',
        error: msg,
      });
      return {
        success: false,
        environmentHost: envHost,
        sourceSnapshotId,
        targetSnapshotId: null,
        error: msg,
      };
    }

    const targetSnap = await snapshotStagingService.getSnapshot(targetSnapshotId);
    if (!targetSnap || targetSnap.environmentHost !== envHost) {
      const msg = `Target rollback snapshot "${targetSnapshotId}" not found for environment "${envHost}"`;
      snapshotPublicationService.recordAuditEntry({
        action: 'ROLLBACK',
        snapshotId: targetSnapshotId,
        previousSnapshotId: sourceSnapshotId,
        environmentHost: envHost,
        actor: options.actor,
        reason: options.reason,
        timestamp: now,
        outcome: 'REJECTED',
        error: msg,
      });
      return {
        success: false,
        environmentHost: envHost,
        sourceSnapshotId,
        targetSnapshotId,
        error: msg,
      };
    }

    const allowedRollbackStatuses = new Set(['RETAINED', 'VALIDATED', 'ACTIVE', 'ROLLED_BACK']);
    if (!allowedRollbackStatuses.has(targetSnap.status)) {
      const msg = `Cannot roll back to snapshot "${targetSnapshotId}" in status "${targetSnap.status}"`;
      snapshotPublicationService.recordAuditEntry({
        action: 'ROLLBACK',
        snapshotId: targetSnapshotId,
        previousSnapshotId: sourceSnapshotId,
        environmentHost: envHost,
        actor: options.actor,
        reason: options.reason,
        timestamp: now,
        outcome: 'REJECTED',
        error: msg,
      });
      return {
        success: false,
        environmentHost: envHost,
        sourceSnapshotId,
        targetSnapshotId,
        error: msg,
      };
    }

    try {
      const switched = await snapshotStagingService.commitAtomicPointerSwitch({
        environmentHost: envHost,
        targetSnapshotId,
        actor: options.actor,
        priorSnapshotStatus: 'ROLLED_BACK',
        targetSnapshotStatus: 'ACTIVE',
        isRollback: true,
      });

      snapshotPublicationService.invalidateReadCaches();

      snapshotPublicationService.recordAuditEntry({
        action: 'ROLLBACK',
        snapshotId: switched.activeSnapshotId,
        previousSnapshotId: switched.previousSnapshotId,
        environmentHost: envHost,
        actor: options.actor,
        reason: options.reason,
        timestamp: switched.switchedAt,
        outcome: 'SUCCESS',
      });

      return {
        success: true,
        environmentHost: envHost,
        sourceSnapshotId: switched.previousSnapshotId,
        targetSnapshotId: switched.activeSnapshotId,
        rolledBackAt: switched.switchedAt,
      };
    } catch (err: any) {
      const msg = err?.message || 'Atomic snapshot rollback failed';
      snapshotPublicationService.recordAuditEntry({
        action: 'ROLLBACK',
        snapshotId: targetSnapshotId,
        previousSnapshotId: sourceSnapshotId,
        environmentHost: envHost,
        actor: options.actor,
        reason: options.reason,
        timestamp: now,
        outcome: 'FAILED',
        error: msg,
      });
      return {
        success: false,
        environmentHost: envHost,
        sourceSnapshotId,
        targetSnapshotId,
        error: msg,
      };
    }
  }

  public async enforceSnapshotRetention(
    environmentHost: string,
    retainCount = Number(process.env.SNAPSHOT_RETENTION_COUNT || 2)
  ): Promise<{ kept: string[]; purged: string[] }> {
    const ptr = await snapshotStagingService.getActivePointerInfo(environmentHost);
    const all = await snapshotStagingService.listSnapshots(environmentHost, 200);

    const protectedIds = new Set<string>();
    if (ptr.activeSnapshotId) protectedIds.add(ptr.activeSnapshotId);
    if (ptr.previousSnapshotId) protectedIds.add(ptr.previousSnapshotId);

    const safeRetain = Math.max(1, Number.isFinite(retainCount) ? retainCount : 2);
    let retainedSeen = 0;
    for (const s of all) {
      if (protectedIds.has(s.snapshotId)) continue;
      if ((s.status === 'RETAINED' || s.status === 'VALIDATED') && retainedSeen < safeRetain) {
        protectedIds.add(s.snapshotId);
        retainedSeen++;
      }
    }

    const kept: string[] = [];
    const purged: string[] = [];
    for (const s of all) {
      if (protectedIds.has(s.snapshotId)) {
        kept.push(s.snapshotId);
      } else {
        await snapshotStagingService.deleteSnapshot(s.snapshotId);
        purged.push(s.snapshotId);
      }
    }

    return { kept, purged };
  }
}

export const snapshotRollbackService = new SnapshotRollbackService();
