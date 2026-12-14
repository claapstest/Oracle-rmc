# VEYRA-702 — Concurrent Reads During Candidate Sync & Atomic Publication Load Test Report

**Story:** VEYRA-702 · **Epic:** VEYRA-EPIC-07 (Performance & Quality Gates)  
**Branch:** `veyra-application-dev`  
**Repeatable Command:** `npm --prefix backend run test:load-sync-reads` ([load_test_sync_reads.test.ts](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/test/load_test_sync_reads.test.ts))  
**Execution Environment:** Offline test mode (`TEST_OFFLINE=true`, `LLM_EGRESS_MODE=DISABLED`; local PostgreSQL `127.0.0.1:5433` offline; dashboard read queries stubbed with 3ms async delay; Ask VEYRA `/api/chat` exercised live deterministic orchestrator + offline PG timeout).

---

## 1. Scenarios Exercised

1. **Concurrent Read Burst Under Active Candidate Sync + Slow Oracle Retry:**
   - Simulated slow Oracle `getRoles` (transient `503` on page 1 attempt 1 triggering `1000ms` bounded retry + `80ms` per-page latency) running concurrently with **50** HTTP requests across 5 representative endpoints (`10` bursts × `5` endpoints).
2. **Mid-Flight Atomic Publish & Single-Snapshot Pinning:**
   - Executed `runWithPinnedSnapshot()` across an atomic `publishValidatedSnapshot()` transition (`snapBefore` -> `nextCandidate`), verifying the in-flight request never mixed snapshot versions while subsequent requests immediately resolved `nextCandidate`.
3. **Failed Entity & Validation Rejection Isolation:**
   - Executed a failing candidate sync (`401 Unauthorized` permanent fast-fail) and verified `veyra_active_snapshot` remained on `nextCandidate` with `0` read errors and `X-Veyra-Snapshot-Id` unchanged.
4. **No Live-Table Truncate/Reload Contention:**
   - Verified `oracleRequestLimiter` (`maxConcurrency=3`) and `dbWriteLimiter` (`maxConcurrency=2`) bounded sync concurrency while candidate writes isolated to `STAGING` (`VEYRA-402`).

---

## 2. Measured Latency Percentiles & Error Summary

- **Total Concurrent Read Requests:** `50`
- **Total Read Errors:** `0` (`0.0%` error rate)
- **Candidate Sync Duration (including `503` retry & offline DB timeouts):** `55,636.75 ms`
- **Concurrency Limiters:** `OracleApiRequests` (`maxConcurrency=3`, `peakActive=1`, `totalExecuted=2`), `PostgresSyncWrites` (`maxConcurrency=2`, `peakActive=1`, `totalExecuted=2`)

| Endpoint | Count | Errors | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Notes |
|---|---:|---:|---:|---:|---:|---:|---|
| `GET /api/overview/stats` | 10 | 0 | 16.00 | 46.24 | 46.24 | 46.24 | Stubbed DB read + live Express/RBAC/pinning |
| `GET /api/dashboard/risk-trend` | 10 | 0 | 18.99 | 46.00 | 46.00 | 46.00 | Stubbed DB read + live Express/RBAC/pinning |
| `GET /api/dashboard/product-activity` | 10 | 0 | 19.91 | 45.93 | 45.93 | 45.93 | Stubbed DB read + live Express/RBAC/pinning |
| `POST /api/chat` | 10 | 0 | 3050.00 | 6100.54 | 6100.54 | 6100.54 | Includes `ECONNREFUSED 127.0.0.1:5433` connect timeout |
| `GET /api/admin/sync/status` | 10 | 0 | 17.62 | 45.20 | 45.20 | 45.20 | Live handler (`Cache-Control: no-store` + `activeSnapshot`) |

> **Staging/Pre-Prod Note:** Live-PostgreSQL latency percentiles (`VEYRA-103` target comparison) should be re-measured in staging with PostgreSQL online by running `TEST_OFFLINE=false npm --prefix backend run test:load-sync-reads`.
