/**
 * VEYRA-404 (ADR-001 VEYRA-401): Atomic Snapshot Publication & Request Pinning Service
 *
 * Guarantees:
 *   1. Only VALIDATED candidate snapshots (`VEYRA-403`) can be published.
 *   2. Publication atomically flips `veyra_active_snapshot.active_snapshot_id`
 *      and preserves `previous_snapshot_id` for rollback (`VEYRA-405`).
 *   3. Every HTTP/read request resolves ONE active snapshot at request entry via
 *      `AsyncLocalStorage` (`runWithPinnedSnapshot`), preventing cross-entity
 *      version mixing even if a new snapshot publishes mid-request.
 *   4. Audits every publication (run, snapshotId, previousSnapshotId, actor, time, outcome)
 *      and invalidates backend read caches immediately upon publication.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { snapshotStagingService } from './snapshotStagingService.js';
import { snapshotValidationService } from './snapshotValidationService.js';

export interface PinnedSnapshotContext {
  environmentHost: string;
  activeSnapshotId: string | null;
  pinnedAt: string;
}

export interface SnapshotPublishAuditRecord {
  action: 'PUBLISH' | 'ROLLBACK';
  snapshotId: string;
  previousSnapshotId: string | null;
  environmentHost: string;
  actor: string;
  reason: string;
  timestamp: string;
  outcome: 'SUCCESS' | 'REJECTED' | 'FAILED';
  error?: string;
}

export interface PublishSnapshotResult {
  success: boolean;
  snapshotId: string;
  previousSnapshotId: string | null;
  environmentHost: string;
  publishedAt?: string;
  error?: string;
}

const snapshotContextStorage = new AsyncLocalStorage<PinnedSnapshotContext>();

export class SnapshotPublicationService {
  private publishAuditLog: SnapshotPublishAuditRecord[] = [];
  private cacheInvalidationHooks: Array<() => void> = [];

  public registerCacheInvalidationHook(hook: () => void): void {
    this.cacheInvalidationHooks.push(hook);
  }

  public getPinnedSnapshotContext(): PinnedSnapshotContext | null {
    return snapshotContextStorage.getStore() || null;
  }

  /**
   * Resolves the active snapshot ONCE for the duration of `fn`, pinning it in
   * AsyncLocalStorage so all downstream dashboard, report, and Ask VEYRA queries
   * read from the exact same snapshot version.
   */
  public async runWithPinnedSnapshot<T>(
    environmentHost: string,
    fn: () => Promise<T>
  ): Promise<{ result: T; pinned: PinnedSnapshotContext }> {
    const existing = snapshotContextStorage.getStore();
    if (existing && existing.environmentHost === environmentHost) {
      const result = await fn();
      return { result, pinned: existing };
    }

    const activeSnapshotId = await snapshotStagingService.getActiveSnapshotId(environmentHost);
    const pinned: PinnedSnapshotContext = {
      environmentHost,
      activeSnapshotId,
      pinnedAt: new Date().toISOString(),
    };

    const result = await snapshotContextStorage.run(pinned, fn);
    return { result, pinned };
  }

  public async resolveEffectiveSnapshotId(environmentHost: string): Promise<string | null> {
    const pinned = snapshotContextStorage.getStore();
    if (pinned && pinned.environmentHost === environmentHost) {
      return pinned.activeSnapshotId;
    }
    return await snapshotStagingService.getActiveSnapshotId(environmentHost);
  }

  public expressPinningMiddleware(resolveHost: () => string = () => process.env.ORACLE_HOST || 'default') {
    return async (_req: any, res: any, next: any) => {
      try {
        const environmentHost = resolveHost();
        const activeSnapshotId = await snapshotStagingService.getActiveSnapshotId(environmentHost);
        const pinned: PinnedSnapshotContext = {
          environmentHost,
          activeSnapshotId,
          pinnedAt: new Date().toISOString(),
        };
        if (activeSnapshotId && typeof res?.setHeader === 'function') {
          res.setHeader('X-Veyra-Snapshot-Id', activeSnapshotId);
        }
        snapshotContextStorage.run(pinned, () => next());
      } catch (err) {
        next(err);
      }
    };
  }

  public async publishValidatedSnapshot(
    snapshotId: string,
    options: { actor: string; reason?: string }
  ): Promise<PublishSnapshotResult> {
    const now = new Date().toISOString();
    const eligibility = await snapshotValidationService.isSnapshotEligibleForPublication(snapshotId);

    if (!eligibility.eligible || !eligibility.snapshot) {
      const audit: SnapshotPublishAuditRecord = {
        action: 'PUBLISH',
        snapshotId,
        previousSnapshotId: null,
        environmentHost: eligibility.snapshot?.environmentHost || 'unknown',
        actor: options.actor,
        reason: options.reason || 'Pipeline post-validation publish',
        timestamp: now,
        outcome: 'REJECTED',
        error: eligibility.reason || 'Snapshot not eligible for publication',
      };
      this.publishAuditLog.unshift(audit);
      return {
        success: false,
        snapshotId,
        previousSnapshotId: null,
        environmentHost: audit.environmentHost,
        error: audit.error,
      };
    }

    const snap = eligibility.snapshot;
    try {
      const switched = await snapshotStagingService.commitAtomicPointerSwitch({
        environmentHost: snap.environmentHost,
        targetSnapshotId: snap.snapshotId,
        actor: options.actor,
        priorSnapshotStatus: 'RETAINED',
        targetSnapshotStatus: 'ACTIVE',
        isRollback: false,
      });

      this.invalidateReadCaches();

      this.publishAuditLog.unshift({
        action: 'PUBLISH',
        snapshotId: switched.activeSnapshotId,
        previousSnapshotId: switched.previousSnapshotId,
        environmentHost: snap.environmentHost,
        actor: options.actor,
        reason: options.reason || 'Validated candidate snapshot published atomically',
        timestamp: switched.switchedAt,
        outcome: 'SUCCESS',
      });

      return {
        success: true,
        snapshotId: switched.activeSnapshotId,
        previousSnapshotId: switched.previousSnapshotId,
        environmentHost: snap.environmentHost,
        publishedAt: switched.switchedAt,
      };
    } catch (err: any) {
      const msg = err?.message || 'Atomic snapshot publish failed';
      this.publishAuditLog.unshift({
        action: 'PUBLISH',
        snapshotId,
        previousSnapshotId: null,
        environmentHost: snap.environmentHost,
        actor: options.actor,
        reason: options.reason || 'Pipeline post-validation publish',
        timestamp: now,
        outcome: 'FAILED',
        error: msg,
      });
      return {
        success: false,
        snapshotId,
        previousSnapshotId: null,
        environmentHost: snap.environmentHost,
        error: msg,
      };
    }
  }

  public recordAuditEntry(entry: SnapshotPublishAuditRecord): void {
    this.publishAuditLog.unshift(entry);
  }

  public getPublishAuditLog(limit = 50): SnapshotPublishAuditRecord[] {
    return this.publishAuditLog.slice(0, limit);
  }

  public invalidateReadCaches(): void {
    for (const hook of this.cacheInvalidationHooks) {
      try {
        hook();
      } catch {}
    }
  }
}

export const snapshotPublicationService = new SnapshotPublicationService();
