# VEYRA-405: Snapshot Rollback, Retention & Failure Recovery Runbook

**Story:** VEYRA-405 · **Epic:** VEYRA-EPIC-04 (Snapshot Staging & Publication)  
**Architecture Reference:** [VEYRA-401_snapshot_publication_adr.md](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/docs/architecture/VEYRA-401_snapshot_publication_adr.md)

---

## 1. Retention Policy
- By default (`SNAPSHOT_RETENTION_COUNT=2`), VEYRA retains:
  1. The current `ACTIVE` snapshot (`veyra_active_snapshot.active_snapshot_id`)
  2. The immediate `previous_snapshot_id` for one-step rollback
  3. Up to `N = 2` additional recent `RETAINED`/`VALIDATED` snapshots
- Older `STAGING`, `FAILED`, or expired snapshots are purged in bounded batches by `snapshotRollbackService.enforceSnapshotRetention()` without touching `veyra_*` platform/auth/audit or `pii_*` tables.

---

## 2. Failure & Crash Recovery Procedures

### A. Worker Crash Mid-Staging
1. **Impact on Live Users:** **None.** The crashed run only wrote to an isolated `STAGING` `snapshot_id`; `veyra_active_snapshot` remains untouched.
2. **Lock Recovery:** Distributed locks carry a bounded TTL (`SYNC_LOCK_TTL_SECONDS`, default `1800s` full / `600s` domain) and are released on graceful `SIGTERM`. If a worker dies abruptly (`SIGKILL`), run `POST /api/admin/locks/recover-stale` or wait for TTL expiry.
3. **Checkpoint Resume:** Re-run `npm --prefix backend run worker:sync -- --once`; `paginateWithCheckpoints()` automatically resumes from the last committed batch cursor (`VEYRA-303`).

### B. PostgreSQL Restart or Transient Disconnect
1. **Impact on Live Users:** **None.** Atomic pointer publication (`commitAtomicPointerSwitch`) executes inside a single `BEGIN ... COMMIT` transaction. Any DB drop rolls back the transaction cleanly, leaving `veyra_active_snapshot` on the previous active snapshot.
2. **Lock Safety:** In multi-replica production, set `SYNC_REQUIRE_DISTRIBUTED_LOCK=true` so workers fail closed (`DB_LOCK_UNAVAILABLE`) if PostgreSQL is unreachable.
3. **Recovery:** Once PostgreSQL is back online, re-trigger the sync worker.

### C. Corrupt or Validation-Failed Candidate Snapshot
1. **Detection:** `SnapshotValidationService` (`VEYRA-403`) blocks any snapshot with failed entities, failed child calls, missing/duplicate stable keys, or broken parent-child integrity, setting `status = 'FAILED'` and persisting `validation_report`.
2. **Impact on Live Users:** **None.** `publishValidatedSnapshot()` strictly rejects non-`VALIDATED` snapshots.
3. **Inspection:** Query `GET /api/admin/sync/snapshots` (Admin only) to inspect `entity_status` and `validation_report.blockingFailures`, fix upstream Oracle connectivity/data, and re-run sync.

---

## 3. Audited Rollback Procedure
1. **Trigger Rollback (SITE_ADMIN only):**
   ```http
   POST /api/admin/sync/snapshots/rollback
   Authorization: Bearer <admin-jwt>
   Content-Type: application/json

   {
     "reason": "Upstream Oracle data anomaly detected post-publish",
     "targetSnapshotId": "<optional; defaults to previous_snapshot_id>"
   }
   ```
2. **Auditability:** Actor, reason, source snapshot ID, target snapshot ID, timestamp, and outcome are recorded in `snapshotPublicationService.getPublishAuditLog()` and `ADMIN_SNAPSHOT_ROLLBACK` in `veyra_audit_event` / `oracle_audit.log`.
3. **Freshness Verification:** Call `GET /api/admin/sync/status` — verify `X-Veyra-Snapshot-Id` header and `activeSnapshot.activeSnapshotId` now match the restored snapshot ID. Frontend clients automatically clear their 120s GET cache on snapshot ID change.
