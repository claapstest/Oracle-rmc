/**
 * VEYRA-402 (ADR-001 VEYRA-401): Candidate Snapshot Staging Service
 *
 * Isolates in-flight Oracle ingestion runs into a candidate `snapshot_id`:
 *   - Persists run/snapshot metadata & per-entity completion markers (`veyra_sync_snapshots`)
 *   - Performs idempotent candidate writes keyed by verified stable source keys (`veyra_snapshot_candidate_records`)
 *   - Keeps VEYRA-owned auth/session/privilege/audit and PII tables strictly outside snapshot replacement
 *   - Keeps candidate rows invisible to normal readers until VEYRA-404 atomic publication
 *   - Dual-mode PostgreSQL + in-memory fallback for offline testing
 */

import crypto from 'crypto';
import { query } from '../db.js';
import { safePipelineError } from './ingestionEncryptionGuard.js';

export type SnapshotStatus =
  | 'STAGING'
  | 'VALIDATING'
  | 'VALIDATED'
  | 'ACTIVE'
  | 'RETAINED'
  | 'ROLLED_BACK'
  | 'FAILED';

export type CandidateEntityType =
  | 'users'
  | 'roles'
  | 'roleHierarchy'
  | 'userAccess'
  | 'controls'
  | 'controlIncidents'
  | 'rolePrivilegeSummary'
  | 'accessCertifications'
  | 'certifierWorksheets';

export interface EntityStagingStatus {
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  recordCount: number;
  checkpointCursor?: string | null;
  sanitizedError?: string | null;
  confirmedEmpty?: boolean;
  childFetchFailed?: boolean;
  updatedAt: string;
}

export interface SyncSnapshotRecord {
  snapshotId: string;
  environmentHost: string;
  mode: 'ORACLE_FUSION' | 'DEMO';
  status: SnapshotStatus;
  triggeredBy: string;
  workerHolderId?: string | null;
  createdAt: string;
  validatedAt?: string | null;
  publishedAt?: string | null;
  rolledBackAt?: string | null;
  entityStatus: Record<string, EntityStagingStatus>;
  validationReport?: Record<string, unknown> | null;
  updatedAt: string;
}

export interface StagedCandidateRecord {
  snapshotId: string;
  environmentHost: string;
  entityType: CandidateEntityType;
  sourceKey: string;
  payload: Record<string, unknown>;
  updatedAt: string;
}

export const PROTECTED_PLATFORM_TABLES = new Set([
  'veyra_user',
  'veyra_role',
  'veyra_privilege',
  'veyra_user_role',
  'veyra_role_privilege',
  'veyra_session',
  'veyra_user_identity_mapping',
  'veyra_application',
  'veyra_user_application_scope',
  'veyra_audit_event',
  'veyra_crypto_audit_event',
  'veyra_signing_keys',
  'veyra_report',
  'veyra_report_execution',
  'pii_field_registry',
  'pii_field_rules',
]);

/**
 * Extracts a verified stable natural key for an Oracle entity.
 * Throws if the record lacks a verified identity key (never falls back to record_unique_hash).
 */
export function extractStableSourceKey(entityType: CandidateEntityType, record: Record<string, any>): string {
  if (!record || typeof record !== 'object') {
    throw new Error(`Invalid record payload for entity "${entityType}"`);
  }

  let key = '';
  switch (entityType) {
    case 'users':
      key = String(record.userName || record.username || record.id || record.email || '').trim();
      break;
    case 'roles':
      key = String(record.roleCode || record.role_code || record.name || record.roleName || record.id || '').trim();
      break;
    case 'roleHierarchy': {
      const parent = String(record.parentRoleName || record.parent_role_name || record.parentRoleId || '').trim();
      const child = String(record.childRoleName || record.child_role_name || record.childRoleId || '').trim();
      if (parent && child) key = `${parent}::${child}`;
      break;
    }
    case 'userAccess': {
      const user = String(record.username || record.userName || '').trim();
      const role = String(record.roleCode || record.role_code || record.roleName || '').trim();
      if (user && role) key = `${user}::${role}`;
      break;
    }
    case 'controls':
      key = String(record.controlId || record.control_id || record.Id || record.id || '').trim();
      break;
    case 'controlIncidents': {
      const ctrl = String(record.controlId || record.control_id || '').trim();
      const inc = String(record.resultId || record.ResultId || record.ord || record.id || '').trim();
      if (ctrl && inc) key = `${ctrl}::${inc}`;
      break;
    }
    case 'rolePrivilegeSummary':
      key = String(record.roleCode || record.role_code || '').trim();
      break;
    case 'accessCertifications':
      key = String(record.certificationId || record.certification_id || record.id || '').trim();
      break;
    case 'certifierWorksheets': {
      const cert = String(record.certificationId || record.certification_id || '').trim();
      const row = String(record.id || record.worksheetId || record.rowKey || '').trim();
      if (cert && row) key = `${cert}::${row}`;
      break;
    }
  }

  if (!key) {
    throw new Error(`Missing verified stable source key for candidate entity "${entityType}"`);
  }
  return key.slice(0, 512);
}

export class SnapshotStagingService {
  private inMemorySnapshots = new Map<string, SyncSnapshotRecord>();
  private inMemoryActivePointer = new Map<string, { activeSnapshotId: string | null; previousSnapshotId: string | null }>();
  private inMemoryCandidateRecords = new Map<string, StagedCandidateRecord>();
  private isDbAvailable: boolean | null = null;
  private lastDbFailureTime = 0;

  private shouldAttemptDb(): boolean {
    if (process.env.OFFLINE_MODE === 'true' || process.env.TEST_OFFLINE === 'true') {
      return false;
    }
    if (this.isDbAvailable === false && Date.now() - this.lastDbFailureTime < 30000) {
      return false;
    }
    return true;
  }

  public setOfflineMode(offline: boolean): void {
    this.isDbAvailable = !offline;
    this.lastDbFailureTime = offline ? Date.now() + 86400000 : 0;
  }

  public async createCandidateSnapshot(params: {
    environmentHost: string;
    mode?: 'ORACLE_FUSION' | 'DEMO';
    triggeredBy: string;
    workerHolderId?: string | null;
  }): Promise<SyncSnapshotRecord> {
    const now = new Date().toISOString();
    const snapshotId = `snap_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const record: SyncSnapshotRecord = {
      snapshotId,
      environmentHost: params.environmentHost || 'default',
      mode: params.mode || 'ORACLE_FUSION',
      status: 'STAGING',
      triggeredBy: params.triggeredBy,
      workerHolderId: params.workerHolderId || null,
      createdAt: now,
      validatedAt: null,
      publishedAt: null,
      rolledBackAt: null,
      entityStatus: {},
      validationReport: null,
      updatedAt: now,
    };

    if (this.shouldAttemptDb()) {
      try {
        await query(
          `INSERT INTO veyra_sync_snapshots (
             snapshot_id, environment_host, mode, status, triggered_by, worker_holder_id,
             created_at, entity_status, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $7)`,
          [
            record.snapshotId,
            record.environmentHost,
            record.mode,
            record.status,
            record.triggeredBy,
            record.workerHolderId,
            now,
            JSON.stringify(record.entityStatus),
          ]
        );
        this.isDbAvailable = true;
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    this.inMemorySnapshots.set(snapshotId, record);
    return record;
  }

  public async getSnapshot(snapshotId: string): Promise<SyncSnapshotRecord | null> {
    if (this.shouldAttemptDb()) {
      try {
        const res = await query(
          `SELECT snapshot_id, environment_host, mode, status, triggered_by, worker_holder_id,
                  created_at, validated_at, published_at, rolled_back_at, entity_status,
                  validation_report, updated_at
           FROM veyra_sync_snapshots
           WHERE snapshot_id = $1`,
          [snapshotId]
        );
        this.isDbAvailable = true;
        if (res.rows.length > 0) {
          const r = res.rows[0];
          return {
            snapshotId: r.snapshot_id,
            environmentHost: r.environment_host,
            mode: r.mode,
            status: r.status,
            triggeredBy: r.triggered_by,
            workerHolderId: r.worker_holder_id,
            createdAt: new Date(r.created_at).toISOString(),
            validatedAt: r.validated_at ? new Date(r.validated_at).toISOString() : null,
            publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
            rolledBackAt: r.rolled_back_at ? new Date(r.rolled_back_at).toISOString() : null,
            entityStatus: r.entity_status || {},
            validationReport: r.validation_report || null,
            updatedAt: new Date(r.updated_at).toISOString(),
          };
        }
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    return this.inMemorySnapshots.get(snapshotId) || null;
  }

  public async getActivePointerInfo(environmentHost: string): Promise<{
    activeSnapshotId: string | null;
    previousSnapshotId: string | null;
    publishedAt?: string | null;
    updatedAt?: string | null;
    updatedBy?: string | null;
  }> {
    if (this.shouldAttemptDb()) {
      try {
        const res = await query(
          `SELECT a.active_snapshot_id, a.previous_snapshot_id, a.updated_at, a.updated_by, s.published_at
           FROM veyra_active_snapshot a
           LEFT JOIN veyra_sync_snapshots s ON s.snapshot_id = a.active_snapshot_id
           WHERE a.environment_host = $1`,
          [environmentHost]
        );
        this.isDbAvailable = true;
        if (res.rows.length > 0) {
          const r = res.rows[0];
          return {
            activeSnapshotId: r.active_snapshot_id || null,
            previousSnapshotId: r.previous_snapshot_id || null,
            publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
            updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
            updatedBy: r.updated_by || null,
          };
        }
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    const mem = this.inMemoryActivePointer.get(environmentHost);
    const activeSnap = mem?.activeSnapshotId ? this.inMemorySnapshots.get(mem.activeSnapshotId) : null;
    return {
      activeSnapshotId: mem?.activeSnapshotId || null,
      previousSnapshotId: mem?.previousSnapshotId || null,
      publishedAt: activeSnap?.publishedAt || null,
      updatedAt: activeSnap?.updatedAt || null,
      updatedBy: activeSnap?.triggeredBy || null,
    };
  }

  public async commitAtomicPointerSwitch(params: {
    environmentHost: string;
    targetSnapshotId: string;
    actor: string;
    priorSnapshotStatus: SnapshotStatus;
    targetSnapshotStatus: SnapshotStatus;
    isRollback?: boolean;
  }): Promise<{
    previousSnapshotId: string | null;
    activeSnapshotId: string;
    switchedAt: string;
  }> {
    const now = new Date().toISOString();
    const currentPtr = await this.getActivePointerInfo(params.environmentHost);
    const oldActiveId = currentPtr.activeSnapshotId;

    if (this.shouldAttemptDb()) {
      try {
        await query('BEGIN');
        if (oldActiveId && oldActiveId !== params.targetSnapshotId) {
          await query(
            `UPDATE veyra_sync_snapshots
             SET status = $2,
                 rolled_back_at = CASE WHEN $3 THEN $4 ELSE rolled_back_at END,
                 updated_at = $4
             WHERE snapshot_id = $1`,
            [oldActiveId, params.priorSnapshotStatus, Boolean(params.isRollback), now]
          );
        }
        await query(
          `UPDATE veyra_sync_snapshots
           SET status = $2,
               published_at = CASE WHEN $3 THEN published_at ELSE COALESCE(published_at, $4) END,
               updated_at = $4
           WHERE snapshot_id = $1`,
          [params.targetSnapshotId, params.targetSnapshotStatus, Boolean(params.isRollback), now]
        );
        await query(
          `INSERT INTO veyra_active_snapshot (
             environment_host, active_snapshot_id, previous_snapshot_id, updated_at, updated_by
           ) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (environment_host) DO UPDATE SET
             previous_snapshot_id = veyra_active_snapshot.active_snapshot_id,
             active_snapshot_id = EXCLUDED.active_snapshot_id,
             updated_at = EXCLUDED.updated_at,
             updated_by = EXCLUDED.updated_by`,
          [params.environmentHost, params.targetSnapshotId, oldActiveId, now, params.actor]
        );
        await query('COMMIT');
        this.isDbAvailable = true;
      } catch (err) {
        try {
          await query('ROLLBACK');
        } catch {}
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
        throw err;
      }
    }

    if (oldActiveId && oldActiveId !== params.targetSnapshotId) {
      const oldSnap = this.inMemorySnapshots.get(oldActiveId);
      if (oldSnap) {
        this.inMemorySnapshots.set(oldActiveId, {
          ...oldSnap,
          status: params.priorSnapshotStatus,
          rolledBackAt: params.isRollback ? now : oldSnap.rolledBackAt || null,
          updatedAt: now,
        });
      }
    }

    const targetSnap = this.inMemorySnapshots.get(params.targetSnapshotId);
    if (targetSnap) {
      this.inMemorySnapshots.set(params.targetSnapshotId, {
        ...targetSnap,
        status: params.targetSnapshotStatus,
        publishedAt: params.isRollback ? targetSnap.publishedAt || now : now,
        updatedAt: now,
      });
    }

    this.inMemoryActivePointer.set(params.environmentHost, {
      activeSnapshotId: params.targetSnapshotId,
      previousSnapshotId: oldActiveId === params.targetSnapshotId ? currentPtr.previousSnapshotId : oldActiveId,
    });

    return {
      previousSnapshotId: oldActiveId === params.targetSnapshotId ? currentPtr.previousSnapshotId : oldActiveId,
      activeSnapshotId: params.targetSnapshotId,
      switchedAt: now,
    };
  }

  public async getActiveSnapshotId(environmentHost: string): Promise<string | null> {
    if (this.shouldAttemptDb()) {
      try {
        const res = await query(
          `SELECT active_snapshot_id FROM veyra_active_snapshot WHERE environment_host = $1`,
          [environmentHost]
        );
        this.isDbAvailable = true;
        return res.rows[0]?.active_snapshot_id || null;
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }
    return this.inMemoryActivePointer.get(environmentHost)?.activeSnapshotId || null;
  }

  public async recordEntityStatus(
    snapshotId: string,
    entityKey: string,
    statusUpdate: {
      status: EntityStagingStatus['status'];
      recordCount: number;
      checkpointCursor?: string | null;
      confirmedEmpty?: boolean;
      childFetchFailed?: boolean;
      error?: unknown;
    }
  ): Promise<SyncSnapshotRecord | null> {
    const snap = await this.getSnapshot(snapshotId);
    if (!snap) return null;

    const now = new Date().toISOString();
    const sanitizedError = statusUpdate.error ? safePipelineError(statusUpdate.error) : null;
    const nextEntityStatus: Record<string, EntityStagingStatus> = {
      ...(snap.entityStatus || {}),
      [entityKey]: {
        status: statusUpdate.status,
        recordCount: statusUpdate.recordCount,
        checkpointCursor: statusUpdate.checkpointCursor ?? snap.entityStatus?.[entityKey]?.checkpointCursor ?? null,
        sanitizedError,
        ...(statusUpdate.confirmedEmpty !== undefined ? { confirmedEmpty: statusUpdate.confirmedEmpty } : {}),
        ...(statusUpdate.childFetchFailed !== undefined ? { childFetchFailed: statusUpdate.childFetchFailed } : {}),
        updatedAt: now,
      },
    };

    const updated: SyncSnapshotRecord = {
      ...snap,
      entityStatus: nextEntityStatus,
      updatedAt: now,
    };

    if (this.shouldAttemptDb()) {
      try {
        await query(
          `UPDATE veyra_sync_snapshots
           SET entity_status = $2, updated_at = $3
           WHERE snapshot_id = $1`,
          [snapshotId, JSON.stringify(nextEntityStatus), now]
        );
        this.isDbAvailable = true;
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    this.inMemorySnapshots.set(snapshotId, updated);
    return updated;
  }

  /**
   * Idempotently stages candidate records into `veyra_snapshot_candidate_records`
   * keyed by (snapshot_id, entity_type, stable source_key).
   */
  public async stageEntityBatch(
    snapshotId: string,
    environmentHost: string,
    entityType: CandidateEntityType,
    records: Record<string, any>[]
  ): Promise<{ staged: number; deduplicated: number }> {
    const snap = await this.getSnapshot(snapshotId);
    if (!snap) {
      throw new Error(`Candidate snapshot "${snapshotId}" does not exist`);
    }
    if (snap.status !== 'STAGING') {
      throw new Error(`Cannot stage records into snapshot "${snapshotId}" in status "${snap.status}"`);
    }

    const deduped = new Map<string, Record<string, any>>();
    for (const rec of records) {
      const sourceKey = extractStableSourceKey(entityType, rec);
      deduped.set(sourceKey, rec);
    }

    const now = new Date().toISOString();
    for (const [sourceKey, payload] of deduped.entries()) {
      const memKey = `${snapshotId}::${entityType}::${sourceKey}`;
      if (this.shouldAttemptDb()) {
        try {
          await query(
            `INSERT INTO veyra_snapshot_candidate_records (
               snapshot_id, environment_host, entity_type, source_key, payload, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (snapshot_id, entity_type, source_key) DO UPDATE SET
               payload = EXCLUDED.payload,
               updated_at = EXCLUDED.updated_at`,
            [snapshotId, environmentHost, entityType, sourceKey, JSON.stringify(payload), now]
          );
          this.isDbAvailable = true;
        } catch {
          this.isDbAvailable = false;
          this.lastDbFailureTime = Date.now();
        }
      }

      this.inMemoryCandidateRecords.set(memKey, {
        snapshotId,
        environmentHost,
        entityType,
        sourceKey,
        payload,
        updatedAt: now,
      });
    }

    return {
      staged: deduped.size,
      deduplicated: Math.max(0, records.length - deduped.size),
    };
  }

  public async getCandidateRecords(
    snapshotId: string,
    entityType?: CandidateEntityType
  ): Promise<StagedCandidateRecord[]> {
    if (this.shouldAttemptDb()) {
      try {
        const res = entityType
          ? await query(
              `SELECT snapshot_id, environment_host, entity_type, source_key, payload, updated_at
               FROM veyra_snapshot_candidate_records
               WHERE snapshot_id = $1 AND entity_type = $2
               ORDER BY id ASC`,
              [snapshotId, entityType]
            )
          : await query(
              `SELECT snapshot_id, environment_host, entity_type, source_key, payload, updated_at
               FROM veyra_snapshot_candidate_records
               WHERE snapshot_id = $1
               ORDER BY id ASC`,
              [snapshotId]
            );
        this.isDbAvailable = true;
        return res.rows.map((r) => ({
          snapshotId: r.snapshot_id,
          environmentHost: r.environment_host,
          entityType: r.entity_type,
          sourceKey: r.source_key,
          payload: r.payload,
          updatedAt: new Date(r.updated_at).toISOString(),
        }));
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    const out: StagedCandidateRecord[] = [];
    for (const rec of this.inMemoryCandidateRecords.values()) {
      if (rec.snapshotId === snapshotId && (!entityType || rec.entityType === entityType)) {
        out.push(rec);
      }
    }
    return out;
  }

  public async updateSnapshotValidation(
    snapshotId: string,
    params: {
      status: 'VALIDATING' | 'VALIDATED' | 'FAILED';
      validationReport: Record<string, unknown>;
    }
  ): Promise<SyncSnapshotRecord | null> {
    const snap = await this.getSnapshot(snapshotId);
    if (!snap) return null;

    const now = new Date().toISOString();
    const validatedAt = params.status === 'VALIDATED' ? now : snap.validatedAt || null;
    const updated: SyncSnapshotRecord = {
      ...snap,
      status: params.status,
      validatedAt,
      validationReport: params.validationReport,
      updatedAt: now,
    };

    if (this.shouldAttemptDb()) {
      try {
        await query(
          `UPDATE veyra_sync_snapshots
           SET status = $2,
               validated_at = COALESCE($3, validated_at),
               validation_report = $4,
               updated_at = $5
           WHERE snapshot_id = $1`,
          [snapshotId, params.status, params.status === 'VALIDATED' ? now : null, JSON.stringify(params.validationReport), now]
        );
        this.isDbAvailable = true;
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    this.inMemorySnapshots.set(snapshotId, updated);
    return updated;
  }

  public async markSnapshotFailed(snapshotId: string, reason: string): Promise<SyncSnapshotRecord | null> {
    const snap = await this.getSnapshot(snapshotId);
    if (!snap) return null;

    const now = new Date().toISOString();
    const updated: SyncSnapshotRecord = {
      ...snap,
      status: 'FAILED',
      validationReport: { ...(snap.validationReport || {}), failureReason: safePipelineError(reason) },
      updatedAt: now,
    };

    if (this.shouldAttemptDb()) {
      try {
        await query(
          `UPDATE veyra_sync_snapshots
           SET status = 'FAILED', validation_report = $2, updated_at = $3
           WHERE snapshot_id = $1`,
          [snapshotId, JSON.stringify(updated.validationReport), now]
        );
        this.isDbAvailable = true;
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    this.inMemorySnapshots.set(snapshotId, updated);
    return updated;
  }

  public async listSnapshots(environmentHost?: string, limit = 25): Promise<SyncSnapshotRecord[]> {
    if (this.shouldAttemptDb()) {
      try {
        const res = environmentHost
          ? await query(
              `SELECT snapshot_id, environment_host, mode, status, triggered_by, worker_holder_id,
                      created_at, validated_at, published_at, rolled_back_at, entity_status,
                      validation_report, updated_at
               FROM veyra_sync_snapshots
               WHERE environment_host = $1
               ORDER BY created_at DESC
               LIMIT $2`,
              [environmentHost, limit]
            )
          : await query(
              `SELECT snapshot_id, environment_host, mode, status, triggered_by, worker_holder_id,
                      created_at, validated_at, published_at, rolled_back_at, entity_status,
                      validation_report, updated_at
               FROM veyra_sync_snapshots
               ORDER BY created_at DESC
               LIMIT $1`,
              [limit]
            );
        this.isDbAvailable = true;
        return res.rows.map((r) => ({
          snapshotId: r.snapshot_id,
          environmentHost: r.environment_host,
          mode: r.mode,
          status: r.status,
          triggeredBy: r.triggered_by,
          workerHolderId: r.worker_holder_id,
          createdAt: new Date(r.created_at).toISOString(),
          validatedAt: r.validated_at ? new Date(r.validated_at).toISOString() : null,
          publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
          rolledBackAt: r.rolled_back_at ? new Date(r.rolled_back_at).toISOString() : null,
          entityStatus: r.entity_status || {},
          validationReport: r.validation_report || null,
          updatedAt: new Date(r.updated_at).toISOString(),
        }));
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }

    const all = Array.from(this.inMemorySnapshots.values()).filter(
      (s) => !environmentHost || s.environmentHost === environmentHost
    );
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return all.slice(0, limit);
  }

  public async deleteSnapshot(snapshotId: string): Promise<boolean> {
    if (this.shouldAttemptDb()) {
      try {
        await query(`DELETE FROM veyra_sync_snapshots WHERE snapshot_id = $1`, [snapshotId]);
        this.isDbAvailable = true;
      } catch {
        this.isDbAvailable = false;
        this.lastDbFailureTime = Date.now();
      }
    }
    const existed = this.inMemorySnapshots.delete(snapshotId);
    for (const [k, rec] of this.inMemoryCandidateRecords.entries()) {
      if (rec.snapshotId === snapshotId) {
        this.inMemoryCandidateRecords.delete(k);
      }
    }
    return existed;
  }
}

export const snapshotStagingService = new SnapshotStagingService();
