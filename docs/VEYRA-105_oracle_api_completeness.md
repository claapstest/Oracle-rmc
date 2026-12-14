# VEYRA-105 — Oracle API Completeness, Pagination & Deletion Semantics

**Story:** VEYRA-105 · **Epic:** VEYRA-EPIC-01 (Stabilisation & Baseline)  
**Branch:** `veyra-application-dev` (AI-Enabled Ask VEYRA)  
**Verified Base Commit:** `b0b6b16` (plus `VEYRA-105` completeness harness)  
**Repeatable Verification Suite:** `npm --prefix backend run test:oracle-completeness` ([oracle_api_completeness.test.ts](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/test/oracle_api_completeness.test.ts))

---

## 1. Per-Entity Oracle API & Completeness Contract Matrix

All endpoints authenticate via `OracleFusionClient` (`BASIC` or `BEARER` token configured in `oracleCredentialProvider`, default HTTP timeout `30000 ms`) or `BipClient` (`WS-Security` UsernameToken SOAP over `/xmlpserver/services/ExternalReportWSSService`).

| Entity / Domain | Method & Upstream Path | Auth & Timeout | Filters / Payload | Page Params & Size | Completion Signal / Total Count | Stable ID & Watermark Timestamp | Child Fetches |
|---|---|---|---|---|---|---|---|
| **Controls (Parent Catalog)** | `GET /fscmRestApi/resources/11.13.18.05/advancedControls` (+ `/{controlId}`) | `BASIC`/`BEARER`, `30s` | `q`, `orderBy` | `offset` (`0`-based), `limit` (`100` in client/scheduler fallback) | `items` array; `hasMore` exists in Oracle ADF REST **but fallback only calls once with `limit: 100`** | `control_id` (`Id` / `id`), `LastUpdateDate`, `LastRunDate` | Child incidents (`/child/incidents`) |
| **Control Incidents (Child)** | `GET /fscmRestApi/resources/11.13.18.05/advancedControls/{controlId}/child/incidents` | `BASIC`/`BEARER`, `120s` | `q`, `orderBy`, `fields`, `onlyData`, `totalResults` | `offset` (`0`-based), `limit` (`500`, steps down `500->100->25` on batch error) | First page sets `totalResults=true`; stops on `res.hasMore !== true \|\| allRawItems.length >= totalResults \|\| rawItems.length === 0` | Composite `(environment_host, control_id)` + `ord` / `ResultId`; `LastUpdateDate` | Leaf child of `advancedControls` |
| **Users (SCIM Directory)** | `GET /hcmRestApi/scim/Users` (+ `/{userId}`) | `BASIC`/`BEARER`, `30s` | SCIM `filter` (`userName eq`, `displayName eq`, `name.familyName eq`) | `startIndex` (`1`-based), `count` (`100` in live list; `500` in `ingestionPipeline`) | `totalResults`, `Resources.length`; loop stops when `startIndex > totalResults \|\| rawBatch.length === 0 \|\| rawBatch.length < count` | `userName` (natural key) + SCIM UUID `id`; meta timestamps | Supplemented by `publicWorkers` (`/child/assignments`, `/child/managers`) & `userAccounts` (`expand=userAccountRoles`) |
| **Roles (SCIM & Live Fallback)** | `GET /hcmRestApi/scim/Roles` | `BASIC`/`BEARER`, `30s` | SCIM `filter` (`displayName eq/co`, `name eq/co`, `category eq`) | `startIndex` (`1`-based), `count` (`50` default, `100`/`500` in crawl) | Live `oracleService.getRoles()` makes **1 request only**; `syncRolesOnly` fallback loops `500` if BIP fails | `name` (`role_code`) & SCIM `id` | `members[]` embedded array |
| **Roles (Authoritative BIP)** | `POST /xmlpserver/services/ExternalReportWSSService` (`/Custom/Claaps_All_Module_Roles.xdo`) | WS-Security, `120s`+ | `reportAbsolutePath`, `attributeFormat` | Single SOAP report payload (`sizeOfDataChunkDownload: -1`) | XML reportBytes parsed completely | `ROLE_CODE` | Enriches `oracle_raw_roles.module` |
| **Role Hierarchy (BIP)** | `POST /xmlpserver/services/ExternalReportWSSService` (`/Custom/Claaps_All_Module_Roles.xdo`) | WS-Security, SOAP | `reportAbsolutePath` | Single unpaginated SOAP report download | Full report bytes decoded | `(environment_host, parent_role_name, child_role_name)` | None |
| **Role Privileges (BIP CSV)** | `POST /xmlpserver/services/ExternalReportWSSService` (`/Custom/privilege Count check Report.xdo`) | WS-Security / Basic, `300s` | `p_offset`, `p_limit` | Streaming CSV pages of `PAGE_LIMIT = 25000` (`offset += 25000`) | Stops when `rawRowCount < 25000` **only** (requires Oracle BIP Data Model to honour `p_offset`/`p_limit`) | `(environment_host, role_code)` | Details JSON array aggregated per `role_code` |
| **User Access (BIP)** | `/shared/Custom/User Status Report.xdo` + `/Custom/CLAAPS_User_Role_AutoProvisioning_Report.xdo` | WS-Security SOAP | Full environment extraction | Unpaginated single report run (`-1`) | Full CSV/XML parsed; wrapped in DB Tx | `(username, role_code)` | None |
| **Access Certifications & Worksheets (BIP)** | `/shared/Custom/Access certification summary report.xdo` + `...worksheet.xdo` | WS-Security SOAP | `certification_id` filter on worksheet | Unpaginated report bytes | Full report parsed | `certification_id`; worksheet row `id` | Campaign -> Worksheets by `certification_id` |
| **Audit Trail** | `POST /fscmRestApi/fndAuditRESTService/audittrail/getaudithistory` | `BASIC`/`BEARER`, `30s` | JSON body (`fromDate`, `toDate`, `product`, `businessObjectType`, `eventType`) | `pageNumber=1` **omits query params** (`6aa9cf9`); `pageNumber > 1` sends `?pageNumber=N&pageSize=500` | `auditData[]` — **caller only issues 1 request (`pageNumber: 1`), never loops pages 2+** | SHA-256 `record_unique_hash` + `event_timestamp` | `includeChildObjects: "false"` in scheduled sync |

---

## 2. Verification of Source Finding (API Comm Doc p.65 — Roles SCIM Single-Request Behaviour)

**Verified TRUE in current `veyra-application-dev` source** ([oracleService.ts:1926-1965](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/src/services/oracleService.ts#L1926-L1965) & verified in [oracle_api_completeness.test.ts](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/test/oracle_api_completeness.test.ts)):
- When `oracleService.getRoles({ filterText, category, module, startIndex, count })` takes the live SCIM path (`this.authoritativeRoles.length === 0`), it sends **exactly 1 upstream request** (`await this.client.getRoles({ filter, startIndex, count })`) and returns only `Resources` from that response.
- Furthermore, on error (`catch` at `oracleService.ts:1931`), it silently returns `{ roles: [], totalResults: this.cachedTotalRoles || 6938 }` rather than failing visibly.
- Meanwhile, `ingestionPipelineService.syncRolesOnly()` ([ingestionPipelineService.ts:186-249](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/src/services/ingestionPipelineService.ts#L186-L249)) prioritizes BIP (`syncAuthoritativeRoles()`) first and only enters the multi-page `client.getRoles({ count: 500, startIndex })` loop if BIP returns nothing (`authoritativeRolesCount === null`).

---

## 3. Deletion Semantics per Oracle Entity

> Per VEYRA-105 guidelines, upstream Oracle deletion behaviour that is not proven by repository code or API contract is explicitly marked **`UNKNOWN`** — never inferred.

| Entity / Destination Table | Observed Local Refresh Behaviour | Explicit Upstream Delete Event? | Current Handling of Upstream Deletions |
|---|---|---|---|
| **Users (`oracle_raw_users`)** | SCIM `ON CONFLICT DO UPDATE` (`is_active` boolean updated when user remains in SCIM) | **UNKNOWN** | Inactive flag preserved if still returned; **permanently deleted Oracle users remain in `oracle_raw_users` indefinitely** |
| **User Access (`oracle_raw_user_access`)** | Full-snapshot replacement (`DELETE FROM oracle_raw_user_access WHERE environment_host = $1` inside Tx before insert) | **N/A (Full-snapshot replace)** | Absent assignments/users are cleared atomically per full BIP report run |
| **Roles (`oracle_raw_roles`)** | `ON CONFLICT DO UPDATE` + `deleteHierarchyDutyRoles()` (prunes synthetic `DUTY_%` only) | **UNKNOWN** | Deleted Fusion custom roles remain stale in `oracle_raw_roles` |
| **Role Privilege Summary (`oracle_role_privilege_summary`)** | Atomic staging swap from `_staging` (`rolePrivilegeSummaryService.ts`) | **N/A (Full-snapshot swap)** | Removed roles disappear automatically when full CSV swap completes |
| **Role Hierarchy (`oracle_raw_role_hierarchy`)** | `INSERT ... ON CONFLICT DO NOTHING` (skips if table non-empty on startup) | **UNKNOWN** | Removed parent-child edges are not pruned |
| **Controls (`oracle_raw_controls`)** | `ON CONFLICT (environment_host, control_id) DO UPDATE` | **UNKNOWN** | Deleted/retired controls remain in `oracle_raw_controls` |
| **Control Incidents (`oracle_control_incidents`, `oracle_incident_rows`)** | Control-scoped replacement (`DELETE` + insert on `oracle_incident_rows`; full `raw_incidents` array overwrite on `oracle_control_incidents`); tracks `status`/`lifecycle` (`ASSIGNED`/`ACCEPTED`/`REMEDIATE`/`RESOLVED`) | **UNKNOWN** (for deleted controls or unreturned closed rows without status transitions) | Individual incidents resolved/removed within an existing control are reflected if control sync returns updated list; **0-incident legitimate responses clear rows on clean `syncControlIncidents`** |
| **Access Certifications (`oracle_raw_access_certifications`)** | `ON CONFLICT (environment_host, certification_id) DO UPDATE` (`status` column updated) | **UNKNOWN** | Deleted campaigns remain in DB |
| **Certifier Worksheets (`oracle_raw_certifier_worksheets`)** | `DELETE ... WHERE environment_host = $1 AND certification_id = $2` + insert — **BUG at [accessCertRawDbService.ts:228](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/src/services/accessCertRawDbService.ts#L228)**: `if (rows.length === 0) return;` skips `DELETE`, keeping stale rows if a cert goes to 0 rows | **UNKNOWN** | Stale rows retained if row count becomes `0` |
| **Audit Trail (`oracle_raw_audit_records`)** | Append-only `ON CONFLICT DO NOTHING` | **Not expected / UNKNOWN** (immutable audit log) | Records retained permanently by hash |

---

## 4. Zero-Child Success vs Failure Taxonomy & Critical Completeness Gaps (`VEYRA-303` Blockers)

Verified in [oracle_api_completeness.test.ts](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/test/oracle_api_completeness.test.ts):

| Scenario / Condition | Current Behavior on `veyra-application-dev` | Meets Completeness Bar? |
|---|---|---|
| **Legitimate Zero-Child Incidents (`GTG-3660354` / `"no incidents to view"`)** | `OracleFusionClient.getAdvancedControlIncidents()` ([client.ts:523-530](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/src/oracle/client.ts#L523-L530)) returns clean `{ items: [], totalResults: 0, hasMore: false }`; watermark set `READY` | **YES** |
| **HTTP `401` / `403` Auth/Authz Errors** | Throws fast error (`isTransientError === false`), never treated as zero rows | **YES** |
| **HTTP `429` (`Retry-After`) & `5xx` through `OracleFusionClient.handleError()`** | **`resilienceService.ts` checks `err.response?.status` and `Retry-After`, BUT `OracleFusionClient.handleError()` ([client.ts:67-123](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/src/oracle/client.ts#L67-L123)) strips `axiosError.response` and `status`, turning `429`/`500`/`503` into `isTransientError() === false` with `getRetryAfterMs() === null` (`0` retries)** | **NO (Blocker for `VEYRA-303`)** |
| **Network/Request Timeout (`ECONNABORTED`)** | `handleError()` message retains `'timeout'`; `isTransientError()` returns `true` and `executeWithRetry` retries up to `maxAttempts` (`3`) | **YES** |
| **Mid-Pagination Failure on Child Incidents** | `syncControlIncidents()` returns `syncStatus: 'PARTIAL'` (not `'READY'`), **HOWEVER** `runAutoSyncCycle()` ignores individual control errors/PARTIAL statuses and records `RISK_CONTROLS` `SUCCESS` ([controlRawDbService.ts:1975-1984](file:///c:/Users/SrikarBalemarthy/.gemini/antigravity-ide/scratch/Oracle-rmc/backend/src/services/controlRawDbService.ts#L1975-L1984)) | **NO (`runAutoSyncCycle` marks `SUCCESS` on partial failures)** |
| **Controls Parent Catalog Pagination** | `controlRawDbService.ts:1902` calls `getAdvancedControls({ limit: 100 })` once (`offset=0`) without looping pages | **NO (Truncates at 100 controls if catalog service bypassed)** |
| **Audit History Multi-Page & Failure Marking** | `auditRawDbService.ts:870,1020` calls `pageNumber: 1` once without pagination loop and logs `updateSyncState(..., 'SUCCESS')` even after catching per-target errors | **NO (Single-page + false `SUCCESS`)** |
| **SCIM `syncUsersOnly` / `syncRolesOnly` Short Page** | Breaks on `rawBatch.length < 500` even if `startIndex <= totalResults` (if Oracle caps server page size below `500`, e.g. `100` or `200`, sync truncates silently after page 1!) | **NO (Early termination risk)** |
| **BIP CSV `rolePrivilegeSummaryService` Paging** | Assumes BIP Data Model `/Custom/privilege Count check Report.xdo` honours `p_offset` & `p_limit=25000`; unhonoured params would loop if `rawRowCount >= 25000` | **UNVERIFIED (Needs Oracle SME check)** |

---

## 5. Evidence Required to Mark Each Entity Complete (`VEYRA-303` / `VEYRA-403` Acceptance Gate)

Before marking any sync run `COMPLETE` / eligible for snapshot publish (`VEYRA-403`):
1. **No Uncaught Transport/HTTP/Timeout Failures**: Zero `401/403/404`, exhausted `429/5xx`, or socket timeouts on parent OR any child call (preserve `status`, `code`, `retryAfterMs` across `OracleFusionClient.handleError()`).
2. **Explicit End-of-Stream Signal Verified**:
   - **ADF REST (`advancedControls`, `child/incidents`, `advancedAccessRequests`)**: Loop until `hasMore === false` AND collected count matches `totalResults` (when reported), distinguishing `GTG-3660354` valid empty from `5xx`/`429`.
   - **SCIM (`/Users`, `/Roles`)**: Advance `startIndex += Resources.length` until `Resources.length === 0` or `extractedCount >= totalResults` (do NOT stop solely on `< 500` when `totalResults` exceeds fetched count).
   - **Audit REST (`getaudithistory`)**: Iterate `pageNumber` until empty `auditData` or `fetched >= totalCount` (verify with Oracle SME whether page 1 omission returns complete set or page-1 cap).
   - **BIP SOAP Reports**: Confirm XML `<reportBytes>` decoded cleanly, CSV headers present, non-fault SOAP envelope, and confirm whether `/Custom/privilege Count check Report.xdo` enforces SQL `p_offset`/`p_limit`.
3. **Quarantine & Run Summary Check**: `syncCheckpointService` checkpoint committed cleanly only after full entity pagination completes; partial failures surface `PARTIAL`/`FAILED` on parent run & product policy state.

| Review Role | Scope Reviewed | Status | Reviewer / Date |
|---|---|---|---|
| Backend / Integration | Client/service pagination trace, deletion audit, `test:oracle-completeness` (`6/6` passed) | Verified | Srikar / Dec 2026 |
| Oracle Integration SME / Owner | Confirm upstream SCIM page max, Audit REST max rows/pagination, BIP `p_offset`/`p_limit` SQL binds, & upstream deletion semantics (`UNKNOWN` items) | **Pending Oracle SME Sign-Off** | TBD |
