# VEYRA-102 — Verified Ask VEYRA Golden Questions & Expected Outcomes

**Story:** VEYRA-102 · **Epic:** VEYRA-EPIC-01 (Stabilisation & Baseline)  
**Branch:** `veyra-application-dev` (AI-Enabled Ask VEYRA)  
**Priority:** P0 · **Depends On:** VEYRA-101  
**Baseline Fixed Dataset:** `backend/test/fixtures/golden/baseline_dataset.json` (`VEYRA_GOLDEN_BASELINE_2026_12`)  
**Golden Question Set:** `backend/test/fixtures/golden/golden_questions.json`  
**Independent SQL Calculator:** `backend/test/golden/sqlVerifier.ts`  
**Repeatable Runner:** `npm --prefix backend run test:golden` (`backend/test/golden_eval.test.ts`)

---

## 1. Purpose & Non-Example Sample Warning

This document establishes the version-controlled golden evaluation dataset and deterministic structured verification suite for **Ask VEYRA** (`POST /api/chat` → `processUserMessage()` → `TOOLS_REGISTRY`).

> **Important Rule on Sample Counts (`907`, `105`, `2054`, `3066`):**  
> Prior design examples (such as `ASK_VEYRA_FLOW`) cite sample numbers (`907` multi-role users, `105` single-role, `2054` zero-role, `3066` total users). Those are **examples, not reusable expected production values**.  
> Therefore, `baseline_dataset.json` deliberately uses an independent, small synthetic population (`12` users: `5` multi-role, `4` single-role, `3` unassigned; `10` roles; `4` controls; `7` incidents; `6` audit records; `3` certifications; `5` worksheet items) so any hardcoded fallback in application code is immediately surfaced.

---

## 2. Golden Evaluation Schema & Response Classes

Every golden case in `backend/test/fixtures/golden/golden_questions.json` captures:
- `id`: Canonical case ID (`GQ-*`)
- `wording` + `paraphrases`: Primary question and alternative phrasings (asserted to route consistently to the same intent/tool)
- `userRole` & `permissions`: Caller identity & Ask VEYRA permission context
- `expectedIntent` & `expectedTool`: Verified against `backend/src/ai/orchestrator.ts` and `TOOLS_REGISTRY` in `backend/src/tools/index.ts`
- `expectedParameters`: Normalized extraction parameters/filters
- `sourceTables` & `sqlVerificationRef`: Authoritative PostgreSQL table(s) and SQL verification query key
- `dataAsOf`: Snapshot freshness timestamp (`2026-12-03T08:00:00.000Z` baseline, `2026-10-01T00:00:00.000Z` stale test)
- `expectedResponseClass`:
  - `answered`: Authoritative non-empty structured result
  - `answered_zero`: Valid query returning `0` matching rows (`success: true`)
  - `clarification`: Multi-match ambiguity (`toolResult.ambiguous === true`) requiring user disambiguation
  - `not_found`: Missing entity lookup (`notFound: true`)
  - `stale`: Dataset older than `staleThresholdHours` (24h)
  - `unavailable`: Database connectivity failure (`toolResult.success === false`, `structuredData: undefined`)
  - `integration_required`: Unconfigured Oracle integration (`toolResult.integrationRequired === true`)
  - `provider_outage`: Upstream LLM timeout/outage (`callGroqCompletions` failure falling back safely)
  - `unauthenticated`: HTTP `401` before reaching orchestrator
  - `permission_denied`: HTTP `403` before reaching orchestrator (e.g. `AUDIT_SUPERVISOR` even with `ALL`, or non-AskVeyra roles)

---

## 3. Baseline Fixed Dataset Truth (Independently Computed via `sqlVerifier.ts`)

| Domain | Metric | Computed Baseline Value | Source PostgreSQL Table(s) |
|---|---|---:|---|
| Users | `totalUsers` | **12** | `oracle_raw_users` |
| Users | `multipleRoleUsersCount` | **5** | `oracle_raw_users` (`assigned_roles_count > 1`) |
| Users | `singleRoleUsersCount` | **4** | `oracle_raw_users` (`assigned_roles_count = 1`) |
| Users | `usersWithoutRolesCount` | **3** | `oracle_raw_users` (`assigned_roles_count = 0`) |
| Roles | `totalRoles` / `dutyRolesCount` | **10** / **4** | `oracle_raw_roles` |
| Controls | `totalControls` (`activeControls`) | **4** (`3`) | `oracle_raw_controls` |
| Incidents | `totalIncidents` (`ASSIGNED`/`ACCEPTED`/`REMEDIATE`/`RESOLVED`) | **7** (`4`/`1`/`1`/`1`) | `oracle_control_incidents`, `oracle_incident_rows` |
| Audit Trail | `totalAuditEvents` (`General Ledger` = `2`) | **6** | `oracle_raw_audit_records` |
| Certifications | `totalCertifications` (`Active` = `2`, `Completed` = `1`) | **3** | `oracle_raw_access_certifications`, `oracle_raw_certifier_worksheets` |

---

## 4. Independent SQL Verification Queries (For DBA / Audit SME Sign-Off)

DBAs and Audit SMEs can independently verify every numeric expectation in a target PostgreSQL environment using `SQL_VERIFICATION_QUERIES` (`backend/test/golden/sqlVerifier.ts`):

1. **User Role Distribution (`MULTIPLE_ROLE_USERS`):**
   ```sql
   SELECT COUNT(1) FILTER (WHERE assigned_roles_count > 1) AS multiple_role_users,
          COUNT(1) FILTER (WHERE assigned_roles_count = 1) AS single_role_users,
          COUNT(1) FILTER (WHERE assigned_roles_count = 0) AS users_without_roles,
          COUNT(1) AS total_users
   FROM oracle_raw_users
   WHERE environment_host = $1;
   ```
2. **Role Catalog Breakdown (`ROLE_CATEGORY_BREAKDOWN`):**
   ```sql
   SELECT COUNT(1) AS total_roles,
          COUNT(1) FILTER (WHERE category = 'Duty') AS duty_roles,
          COUNT(1) FILTER (WHERE category = 'Job') AS job_roles,
          COUNT(1) FILTER (WHERE category = 'Abstract') AS abstract_roles,
          COUNT(1) FILTER (WHERE category = 'Data') AS data_roles,
          COUNT(1) FILTER (WHERE category = 'GRC') AS grc_roles
   FROM oracle_raw_roles
   WHERE environment_host = $1;
   ```
3. **Multi-Role Intersection (`USERS_BY_ROLE_AND`):**
   ```sql
   SELECT username, display_name
   FROM oracle_raw_users
   WHERE environment_host = $1
     AND role_names_text ILIKE '%IT Security Manager%'
     AND role_names_text ILIKE '%Application Implementation Consultant%'
   ORDER BY username ASC;
   ```
4. **Controls & Incidents (`CONTROLS_AND_INCIDENTS` / `INCIDENTS_STATUS_FILTER`):**
   ```sql
   SELECT COUNT(DISTINCT c.control_id) AS total_controls,
          COUNT(DISTINCT c.control_id) FILTER (WHERE (c.raw_payload->>'Type')::int = 173) AS access_controls,
          COUNT(DISTINCT c.control_id) FILTER (WHERE (c.raw_payload->>'Type')::int = 174) AS transaction_controls,
          COALESCE(SUM(s.total_incidents), 0) AS total_incidents
   FROM oracle_raw_controls c
   LEFT JOIN oracle_control_incidents s
     ON s.control_id = c.control_id AND s.environment_host = c.environment_host
   WHERE c.environment_host = $1;
   ```
5. **Audit Trail & Certifications (`AUDIT_RECORDS_FILTER` / `CERTIFICATIONS_AND_WORKSHEETS`):**
   ```sql
   SELECT COUNT(1) AS total_audit_events,
          COUNT(1) FILTER (WHERE product = 'General Ledger' AND event_type = 'UPDATE') AS gl_updates
   FROM oracle_raw_audit_records
   WHERE environment_host = $1;
   ```

| Sign-Off Role | Verification Scope | Status | Reviewer / Date |
|---|---|---|---|
| DBA Reviewer | Verify SQL queries against `oracle_raw_*` schemas & counts | Pending Production SME Run | TBD |
| Audit SME | Verify `MULTIPLE_ROLE_USERS` / SoD incident / certification definitions | Pending Production SME Run | TBD |

---

## 5. Golden Evaluation Results & Baseline Defects Discovered (`VEYRA-102` Findings)

Executing `npm --prefix backend run test:golden` against the live `veyra-application-dev` codebase surfaced concrete, verifiable baseline defects to feed directly into **Phase 1 (`VEYRA-501`)**, **Phase 3 (`VEYRA-404`)**, and **Phase 4 (`VEYRA-502`, `VEYRA-505`)**:

1. **Hardcoded Example Metric Clamps (`VEYRA-501` / `VEYRA-505`):**
   - `backend/src/services/userRoleRawDbService.ts:798-801` runs the `SELECT` on `oracle_raw_users` and then ignores `uRes` rows, returning hardcoded `totalUsers: 3066, multipleRoleUsers: 907, usersWithoutRoles: 2054, singleRoleUsers: 105`.
   - `backend/src/tools/index.ts:2152` clamps `totalUsers` back to `3066` whenever `totalUsers < 3000`.
   - `backend/src/ai/orchestrator.ts:2803-2830` overrides `s.multipleRoleUsersCount <= 100` with `907` inside `structuredData.summary` / `message` prose even when `toolResult.data.multipleRoleUsersCount` is `5` (`GQ-STAT-01` & `GQ-STAT-06` catch both).
2. **Snapshot Freshness / Staleness Propagation Missing (`VEYRA-404` / `VEYRA-501`):**
   - When synced data is older than 24h (`GQ-STALE-01`), responses do not yet emit a `stale` indicator or `dataAsOf` warning.
3. **NLU Paraphrase & Extraction Edge Cases (`VEYRA-502`):**
   - *"Total number of users without assigned roles"* currently matches `"assigned roles"` (`ROLES_WITH_USERS` at `orchestrator.ts:808`) instead of `USERS_WITHOUT_ROLES` because `"assigned"` sits between `"without"` and `"roles"`.
   - *"Accounts Payable Manager"* triggers a double role push (`["Accounts Payable Manager", "AP Manager"]`) in `orchestrator.ts:1461`, breaking `AND` intersections if `'AP Manager'` is absent verbatim.
   - *"role access was revoked"* triggers the worksheet regex `roles? ...` (`orchestrator.ts:238`), capturing `"access"` as a role filter.

---

## 6. How to Run the Golden Evaluation Runner

```bash
npm --prefix backend run test:golden
```

This command runs offline in seconds with zero external Oracle or paid LLM API calls, asserting structured field parity across all primary questions, paraphrases, clarification/abstention cases, DB/Oracle/LLM outages, and `401`/`403` route guards.
