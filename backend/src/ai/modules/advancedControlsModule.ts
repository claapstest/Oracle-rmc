import { config, DEFAULT_LLM_MODEL } from '../../config.js';
import {
  invokeApprovedLlmCompletion,
  getLlmEgressPolicy
} from '../../security/llmEgressGateway.js';
import { sqlValidatorService, computeQueryTemplateId } from '../../services/sqlValidatorService.js';
import { sourceRoutingService } from '../../services/sourceRoutingService.js';
import { resultVerificationService } from '../../services/resultVerificationService.js';
import { groundedAnswerService } from '../../services/groundedAnswerService.js';
import { observabilityTraceService } from '../../services/observabilityTraceService.js';
import { redactForAuditLog } from '../../security/auditRedaction.js';
import type { AIResponse } from '../orchestrator.js';

/**
 * Isolated AI module for Oracle Advanced Controls (AAC & TC).
 *
 * Exposes ONLY the 3 normalized tables (no raw JSONB blobs) and embeds data-backed
 * rules derived from live PostgreSQL profiling:
 * - oracle_raw_controls      : 67 controls (no control_type column)
 * - oracle_control_incidents : 67 per-control summary count rows
 * - oracle_incident_rows     : 169,326 flattened incident rows (42 AAC + 4 TC)
 */
const ADVANCED_CONTROLS_SCHEMA = `
TABLE: "oracle_raw_controls" (Advanced Control catalog / metadata — 55 catalog controls; exclude NULL name/status stub rows when counting controls)
  COLUMNS:
    - "control_id": varchar — Unique control identifier (join key to incidents)
    - "name": varchar — Control display name (authoritative source for control name)
    - "status": varchar — Control status (e.g. 'INACTIVE', or NULL)
    - "state": varchar — Control state (e.g. 'APPROVED', or NULL)
    - "oracle_last_run_date": timestamptz — When the control last ran
    - "oracle_last_update_date": timestamptz — When the control was last updated

TABLE: "oracle_control_incidents" (Per-control summary totals ONLY — 67 rows)
  COLUMNS:
    - "control_id": varchar — Join key to oracle_raw_controls
    - "control_name": varchar — Control name
    - "total_incidents": integer — Total incident count for this control
    - "assigned_incidents": integer — Count in ASSIGNED lifecycle
    - "accepted_incidents": integer — Count in ACCEPTED lifecycle
    - "remediate_incidents": integer — Count in REMEDIATE lifecycle
    - "resolved_incidents": integer — Count in RESOLVED lifecycle

TABLE: "oracle_incident_rows" (Flattened incident details — 169,326 rows; ALL column-to-column questions run here)
  COLUMNS:
    - "control_id": text — Join key to oracle_raw_controls.control_id
    - "control_name": text — WARNING: NULL/empty on 78% of Access Control rows! Always LEFT JOIN oracle_raw_controls c ON c.control_id = r.control_id and use COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) when returning or filtering by control name.
    - "result_id": text — Incident result ID (100% populated)
    - "lifecycle": varchar — Exact values: 'ASSIGNED', 'RESOLVED', 'ACCEPTED', 'REMEDIATE'
    - "status": text — Exact values: 'ASSIGNED', 'CONTROL_INACTIVE', 'CLOSED', 'RESOLVED', 'ACCEPTED', 'REMEDIATION'
    - "state": text — Exact values: 'IN_INVESTIGATION', 'CLOSED', 'APPROVED'
    - "priority": text — Priority value (currently '1')
    - "global_user": text — [AAC ONLY: 100% populated; TC: empty ''] Flagged user in Access Control incidents
    - "role_name": text — [AAC ONLY: 100% populated; TC: empty ''] Role associated with the Access Control violation
    - "access_point_name": text — [AAC ONLY: 100% populated; TC: empty ''] Specific Oracle access point name (e.g. 'Create User', 'Create Position')
    - "access_point_type": text — [AAC ONLY] Exact values: 'Privilege', 'Role' (empty '' on TC rows)
    - "access_entitlement": text — [AAC ONLY: 98% populated; TC: empty ''] Access entitlement grouping
    - "group_name": text — [AAC: 22%, TC: 77%] Rule/condition group name
    - "grouping_value": text — [TC ONLY: 77%; AAC: empty ''] Grouping key value for Transaction Control matches
    - "incident_information": text — Detailed incident text (100% populated; on TC rows this holds the person name, e.g. 'Person.Full Name: MD Employee')
    - "data_source": text — Source system ('Oracle Cloud')
    - "investigator": text — Analyst/investigator assigned to the incident (NOT the violating user)
    - "created_by": text — Record creator (NOT the violating user)
    - "last_updated_by": text — Last updater

VERIFIED JOIN PATHS:
  - "oracle_incident_rows"."control_id" = "oracle_raw_controls"."control_id"
  - "oracle_control_incidents"."control_id" = "oracle_raw_controls"."control_id"
`.trim();

const ADVANCED_CONTROLS_SYSTEM_PROMPT = `You are a PostgreSQL Text-to-SQL compiler dedicated EXCLUSIVELY to the Oracle Advanced Controls module (Controls & Incidents).

SCHEMA:
${ADVANCED_CONTROLS_SCHEMA}

STRICT RULES:
1. Output a single valid PostgreSQL SELECT statement only. Never use INSERT, UPDATE, DELETE, DROP, ALTER, or semicolons.
2. NEVER select or reference raw JSONB columns ("raw", "raw_incidents", "raw_payload") or encryption columns.
3. Use positional parameters ($1, $2, ...) in "parameters" for all user-supplied filter values.
4. For ANY question about users, roles, access points, access entitlements, investigators, statuses, lifecycles, or grouping values on incidents, query "oracle_incident_rows" (NEVER "oracle_control_incidents").
5. When asked "how many users ..." or a count of users, ALWAYS aggregate with COUNT(DISTINCT NULLIF(TRIM(r.global_user), '')) — NEVER return a LIMIT 50 row list.
6. Whenever returning or filtering by control name with incident rows, LEFT JOIN "oracle_raw_controls" c ON c.control_id = r.control_id and use COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) AS control_name.
7. Never confuse "access_point_name" (exact name, e.g. 'Create User') with "access_point_type" ('Privilege' or 'Role').
8. Never confuse "lifecycle" ('ASSIGNED', 'RESOLVED', 'ACCEPTED', 'REMEDIATE') with "status" ('ASSIGNED', 'CONTROL_INACTIVE', 'CLOSED', 'RESOLVED', 'ACCEPTED', 'REMEDIATION').
9. For Transaction Control questions (where global_user is empty), search "incident_information", "group_name", and "grouping_value".
10. For row-listing queries (not counts), include explicit column names (never SELECT *) and LIMIT at most 50.
11. Return strict JSON ONLY (no markdown fences):
{
  "sql": "SELECT ...",
  "parameters": [],
  "explanation": "Brief explanation",
  "targetEntity": "incident_rows" | "controls" | "control_incidents",
  "isAnalytical": true | false,
  "aggregations": [],
  "suggestedVisualization": "metric" | "table" | "chart"
}

FEW-SHOT EXAMPLES:
Q: "how many users have the Create User access point?"
{
  "sql": "SELECT COUNT(DISTINCT NULLIF(TRIM(r.global_user), '')) AS user_count, COUNT(*)::int AS incident_count, COUNT(DISTINCT r.control_id)::int AS control_count FROM oracle_incident_rows r WHERE r.access_point_name ILIKE $1",
  "parameters": ["Create User"],
  "explanation": "Counts distinct flagged users holding the exact 'Create User' access point in oracle_incident_rows.",
  "targetEntity": "incident_rows",
  "isAnalytical": false,
  "aggregations": ["COUNT"],
  "suggestedVisualization": "metric"
}

Q: "which controls have the Create User access point?"
{
  "sql": "SELECT r.control_id, COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) AS control_name, COUNT(DISTINCT NULLIF(TRIM(r.global_user), ''))::int AS distinct_users, COUNT(*)::int AS incident_count FROM oracle_incident_rows r LEFT JOIN oracle_raw_controls c ON c.control_id = r.control_id WHERE r.access_point_name ILIKE $1 GROUP BY r.control_id, COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) ORDER BY incident_count DESC LIMIT 50",
  "parameters": ["Create User"],
  "explanation": "Lists controls containing the 'Create User' access point with distinct user and incident counts.",
  "targetEntity": "incident_rows",
  "isAnalytical": false,
  "aggregations": ["COUNT", "GROUP BY"],
  "suggestedVisualization": "table"
}

Q: "show transaction control incidents for MD Employee"
{
  "sql": "SELECT r.control_id, COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) AS control_name, r.result_id, r.status, r.lifecycle, r.group_name, r.grouping_value, r.incident_information FROM oracle_incident_rows r LEFT JOIN oracle_raw_controls c ON c.control_id = r.control_id WHERE COALESCE(NULLIF(TRIM(r.global_user), ''), '') = '' AND r.incident_information ILIKE $1 LIMIT 50",
  "parameters": ["%MD Employee%"],
  "explanation": "Searches Transaction Control incidents via incident_information since global_user is empty on TC rows.",
  "targetEntity": "incident_rows",
  "isAnalytical": false,
  "aggregations": [],
  "suggestedVisualization": "table"
}`;

/**
 * Natural-language alias -> exact oracle_incident_rows column name (longest-match first).
 */
const INCIDENT_DISTINCT_COLUMN_MAP: Array<{ pattern: RegExp; column: string; label: string }> = [
  { pattern: /\bincident\s+information\s+codes?\b|\binfo\s+codes?\b/i, column: 'incident_information', label: 'Incident Information Codes' },
  { pattern: /\bincident\s+information\b/i, column: 'incident_information', label: 'Incident Information' },
  { pattern: /\bgrouping\s+values?\b/i, column: 'grouping_value', label: 'Grouping Value' },
  { pattern: /\bgroup\s+names?\b|\bgroups?\b/i, column: 'group_name', label: 'Group' },
  { pattern: /\baccess\s+point\s+types?\b/i, column: 'access_point_type', label: 'Access Point Type' },
  { pattern: /\baccess\s+points?\b/i, column: 'access_point_name', label: 'Access Point' },
  { pattern: /\b(?:access\s+)?entitlements?\b/i, column: 'access_entitlement', label: 'Entitlement' },
  { pattern: /\b(?:conflicting\s+roles?|role\s+names?|roles?)\b/i, column: 'role_name', label: 'Role' },
  { pattern: /\b(?:global\s+users?|users?)\b/i, column: 'global_user', label: 'User' },
  { pattern: /\binvestigators?\b/i, column: 'investigator', label: 'Investigator' },
  { pattern: /\b(?:created\s+by|creators?)\b/i, column: 'created_by', label: 'Created By' },
  { pattern: /\b(?:last\s+updated\s+by|updated\s+by)\b/i, column: 'last_updated_by', label: 'Last Updated By' },
  { pattern: /\bstatus(?:es)?\b/i, column: 'status', label: 'Status' },
  { pattern: /\bstates?\b/i, column: 'state', label: 'State' },
  { pattern: /\blifecycles?\b/i, column: 'lifecycle', label: 'Lifecycle' },
  { pattern: /\bpriorit(?:y|ies)\b/i, column: 'priority', label: 'Priority' },
  { pattern: /\bdata\s+sources?\b/i, column: 'data_source', label: 'Data Source' },
  { pattern: /\b(?:result\s+ids?|incident\s+ids?)\b/i, column: 'result_id', label: 'Result ID' }
];

export interface DistinctColumnForControlRequest {
  column: string;
  label: string;
  controlRef: string;
}

/**
 * Detects questions asking for distinct values of ANY incident column for a SPECIFIC control.
 * Returns null whenever:
 *   - No specific control is named (leaves general / incident-ID questions untouched), OR
 *   - An incident ID like 106263:1000 is present (so fieldFocus handles single incidents), OR
 *   - It is a count/total breakdown (handled by extractPerControlIncidentCountTarget).
 */
export function extractDistinctColumnForControl(message: string): DistinctColumnForControlRequest | null {
  const m = String(message || '').trim();
  if (!m) return null;
  // Never steal single-incident lookups like "user of incident 106263:1000"
  if (/\b\d{3,7}:\d+\b/.test(m)) return null;
  // Let count/breakdown questions go to extractPerControlIncidentCountTarget
  if (/\b(?:how\s+many|count|number\s+of|total\s+incidents?|breakdown)\b/i.test(m)) return null;
  // Must ask to list/get/show/find values of a column
  if (!/\b(?:what\s+are|which|list|show|give|get|fetch|find|all|distinct|unique)\b/i.test(m)) return null;
  // Must explicitly mention "control"
  if (!/\bcontrol\b/i.test(m)) return null;

  const colMatch = INCIDENT_DISTINCT_COLUMN_MAP.find(entry => entry.pattern.test(m));
  if (!colMatch) return null;

  // Pattern A: "... for/in/of/from <control name> control"
  const patA = m.match(/\b(?:for|in|of|from|under|on)\s+(?:the\s+)?["']?([a-z0-9][a-z0-9:_\-.,&/() ]{1,120}?)["']?\s+control\b/i);
  // Pattern B: "... for/in/of/from control [: # -] <id or name>"
  const patB = m.match(/\b(?:for|in|of|from|under|on)\s+(?:the\s+)?control\s*[:#\-]?\s*(?:id\s+|number\s+|#)?\s*[:#\-]?\s*["']?([a-z0-9][a-z0-9:_\-.,&/() ]{1,120}?)["']?(?:\s*[?.!]*$)/i);

  const rawRef = (patA?.[1] || patB?.[1] || '').trim();
  if (!rawRef) return null;
  if (/^(?:all|any|each|every|total|summary|catalog|this|that)\b/i.test(rawRef)) return null;

  return {
    column: colMatch.column,
    label: colMatch.label,
    controlRef: rawRef
  };
}

/**
 * Returns true when a question strongly belongs to the Advanced Controls module
 * and should NEVER be answered from Users & Roles (USER_ACCESS / USERS_BY_PRIVILEGE).
 */
export function isAccessPointOrEntitlementQuery(message: string): boolean {
  const m = String(message || '');
  return /\b(?:access\s+points?|access\s+entitlements?)\b/i.test(m) && !/\bprivileges?\b/i.test(m);
}

/**
 * Extracts a specific control reference when the user asks for incident counts
 * scoped to ONE control (e.g. "give me count of assigned, remdiate and resolved
 * incidents in control 4079: Sensitive Human Resource Privileges").
 */
export function extractPerControlIncidentCountTarget(message: string): string | null {
  const m = String(message || '').trim();
  if (!/\bincidents?\b/i.test(m)) return null;
  if (!/\b(?:how\s+many|count|number\s+of|total|breakdown)\b/i.test(m)) return null;

  const refMatch = m.match(/\b(?:in|for|of|under|on|from)\s+(?:the\s+)?control\s*[:#\-]?\s*(?:id\s+|number\s+|#)?\s*[:#\-]?\s*["']?([a-z0-9][a-z0-9:_\-.,&/() ]{1,120}?)["']?(?:\s*[?.!]*$)/i);
  if (refMatch && refMatch[1]) {
    const cleaned = refMatch[1].trim();
    if (!/^(?:all|any|each|every|total|summary|catalog)\b/i.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

/**
 * Detects all requested lifecycle statuses (including common typos like "remdiate").
 */
function detectRequestedLifecycleStatuses(message: string): Array<'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED'> {
  const out: Array<'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED'> = [];
  if (/\bassigned?\b/i.test(message)) out.push('ASSIGNED');
  if (/\baccepted?\b/i.test(message)) out.push('ACCEPTED');
  if (/\brem(?:e|a)?diat\w*\b|\bin\s+remediation\b/i.test(message)) out.push('REMEDIATE');
  if (/\b(?:resolved?|closed?)\b/i.test(message)) out.push('RESOLVED');
  return out;
}

/**
 * Extracts a quoted or phrased access point value for deterministic offline fallback.
 */
function extractAccessPointValue(message: string): string | null {
  const quoted = message.match(/["']([^"']{2,80})["']/);
  if (quoted && quoted[1]) return quoted[1].trim();

  const patterns = [
    /(?:the|this|that)\s+([a-z0-9][a-z0-9 _\-/]{1,60}?)\s+access\s+(?:point|entitlement)s?\b/i,
    /access\s+(?:point|entitlement)s?\s+(?:called|named|is|=)?\s*([a-z0-9][a-z0-9 _\-/]{1,60}?)(?:\s+in\b|\s+for\b|\s*\?|$)/i
  ];
  for (const re of patterns) {
    const match = message.match(re);
    if (match && match[1]) return match[1].trim();
  }
  return null;
}

interface SqlPlan {
  sql: string;
  parameters: any[];
  explanation: string;
  targetEntity: string;
  isAnalytical: boolean;
  aggregations: string[];
  suggestedVisualization?: 'metric' | 'table' | 'chart';
}

class AdvancedControlsModule {
  private buildFallbackPlan(userQuery: string): SqlPlan | null {
    const apValue = extractAccessPointValue(userQuery);
    const isCount = /\b(?:how many|count|number of|total)\b/i.test(userQuery);

    if (apValue && isCount && /\busers?\b/i.test(userQuery)) {
      return {
        sql: `SELECT COUNT(DISTINCT NULLIF(TRIM(r.global_user), ''))::int AS user_count, COUNT(*)::int AS incident_count, COUNT(DISTINCT r.control_id)::int AS control_count FROM oracle_incident_rows r WHERE r.access_point_name ILIKE $1`,
        parameters: [apValue],
        explanation: `Counts distinct users holding the "${apValue}" access point in oracle_incident_rows.`,
        targetEntity: 'incident_rows',
        isAnalytical: false,
        aggregations: ['COUNT'],
        suggestedVisualization: 'metric'
      };
    }

    if (apValue && /\bcontrols?\b/i.test(userQuery)) {
      return {
        sql: `SELECT r.control_id, COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) AS control_name, COUNT(DISTINCT NULLIF(TRIM(r.global_user), ''))::int AS distinct_users, COUNT(*)::int AS incident_count FROM oracle_incident_rows r LEFT JOIN oracle_raw_controls c ON c.control_id = r.control_id WHERE r.access_point_name ILIKE $1 GROUP BY r.control_id, COALESCE(NULLIF(TRIM(r.control_name), ''), c.name) ORDER BY incident_count DESC LIMIT 50`,
        parameters: [apValue],
        explanation: `Lists controls containing the "${apValue}" access point.`,
        targetEntity: 'incident_rows',
        isAnalytical: false,
        aggregations: ['COUNT', 'GROUP BY'],
        suggestedVisualization: 'table'
      };
    }

    return null;
  }

  private async generateSqlPlan(userQuery: string): Promise<SqlPlan> {
    if (!getLlmEgressPolicy().enabled) {
      const fb = this.buildFallbackPlan(userQuery);
      if (fb) return fb;
    }

    try {
      const model = config.togetherModel || config.groqModel || DEFAULT_LLM_MODEL;
      const response = await invokeApprovedLlmCompletion({
        purpose: 'TEXT_TO_SQL',
        model,
        messages: [
          { role: 'system', content: ADVANCED_CONTROLS_SYSTEM_PROMPT },
          { role: 'user', content: userQuery }
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: 2000,
        timeoutMs: 25000
      });

      const raw = String(response.data.choices[0]?.message?.content || '');
      let parsed: any = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        const m = raw.match(/\{[\s\S]*\}/);
        if (m) parsed = JSON.parse(m[0]);
      }

      if (parsed && typeof parsed.sql === 'string' && parsed.sql.trim()) {
        return {
          sql: parsed.sql.trim(),
          parameters: Array.isArray(parsed.parameters) ? parsed.parameters : [],
          explanation: String(parsed.explanation || 'Advanced Controls incident query.'),
          targetEntity: String(parsed.targetEntity || 'incident_rows'),
          isAnalytical: Boolean(parsed.isAnalytical),
          aggregations: Array.isArray(parsed.aggregations) ? parsed.aggregations : [],
          suggestedVisualization: parsed.suggestedVisualization
        };
      }
    } catch (err: any) {
      console.warn('[AdvancedControlsModule] LLM SQL generation failed, checking fallback:', err.message);
    }

    const fallback = this.buildFallbackPlan(userQuery);
    if (fallback) return fallback;

    throw new Error('Could not generate a safe SQL query for this Advanced Controls question.');
  }

  public async processQuery(userQuery: string, _context?: any): Promise<AIResponse> {
    const startTime = Date.now();
    const requestId = `ac_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

    // Generic DISTINCT <column> values for a specific control (AAC & TC)
    const distinctReq = extractDistinctColumnForControl(userQuery);
    if (distinctReq) {
      const ctrlRes = await sourceRoutingService.executeValidatedQuery(
        `SELECT control_id, name FROM oracle_raw_controls
         WHERE control_id = $1 OR name ILIKE $2
         ORDER BY (CASE WHEN control_id = $1 THEN 0 ELSE 1 END), LENGTH(COALESCE(name, '')) ASC
         LIMIT 1`,
        [distinctReq.controlRef, `%${distinctReq.controlRef}%`],
        { targetEntity: 'controls' }
      );
      if (ctrlRes.success && ctrlRes.rows.length > 0) {
        const ctrl = ctrlRes.rows[0];
        const col = distinctReq.column; // allowlisted from INCIDENT_DISTINCT_COLUMN_MAP
        const sql = `SELECT NULLIF(TRIM(r."${col}"), '') AS value, COUNT(*)::int AS incident_count FROM oracle_incident_rows r WHERE r.control_id = $1 AND NULLIF(TRIM(r."${col}"), '') IS NOT NULL GROUP BY 1 ORDER BY incident_count DESC, value ASC LIMIT 100`;
        const exec = await sourceRoutingService.executeValidatedQuery(sql, [ctrl.control_id], { targetEntity: 'incident_rows' });
        const controlTitle = ctrl.name ? `${ctrl.name} (${ctrl.control_id})` : `${ctrl.control_id}`;

        if (!exec.success || exec.rows.length === 0) {
          const emptyMsg = `No **${distinctReq.label}** values were found in the incidents of control **${controlTitle}**.`;
          return {
            message: emptyMsg,
            intent: 'ADVANCED_CONTROLS_QUERY',
            parameters: { query: userQuery, module: 'advanced_controls', controlId: ctrl.control_id, column: col },
            toolResult: {
              tool: 'advancedControlsModule',
              parameters: { controlId: ctrl.control_id, column: col },
              dataSource: exec.databaseSource,
              timestamp: new Date().toISOString(),
              success: true,
              status: 'success',
              data: []
            },
            structuredData: {
              title: `${distinctReq.label} — ${controlTitle}`,
              summary: emptyMsg,
              keyFindings: [],
              riskHighlights: []
            }
          };
        }

        const rows = exec.rows.map((r: any) => ({ value: String(r.value), incidentCount: Number(r.incident_count || 0) }));
        const inlineLimit = 25;
        const shownInline = rows.slice(0, inlineLimit).map((r: any) => `${r.value} (${r.incidentCount.toLocaleString()})`).join(', ');
        const suffix = rows.length > inlineLimit ? ` … and **${rows.length - inlineLimit}** more in the table below.` : '.';
        const msg = `Control **${controlTitle}** has **${rows.length.toLocaleString()}** distinct **${distinctReq.label}** value${rows.length === 1 ? '' : 's'}: ${shownInline}${suffix}`;

        const labelKey = distinctReq.label
          .split(/\s+/)
          .map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
          .join('');

        return {
          message: msg,
          intent: 'ADVANCED_CONTROLS_QUERY',
          parameters: { query: userQuery, module: 'advanced_controls', controlId: ctrl.control_id, column: col, distinctCount: rows.length },
          toolResult: {
            tool: 'advancedControlsModule',
            parameters: { controlId: ctrl.control_id, column: col },
            dataSource: exec.databaseSource,
            timestamp: new Date().toISOString(),
            success: true,
            status: 'success',
            data: rows
          },
          structuredData: {
            title: `${distinctReq.label} — ${controlTitle} (${rows.length})`,
            summary: msg,
            keyFindings: [],
            riskHighlights: [],
            table: {
              type: 'general',
              columns: [distinctReq.label, 'Incident Count'],
              rows: rows.map((r: any, idx: number) => ({ id: `dc${idx}`, [labelKey]: r.value, incidentCount: r.incidentCount }))
            },
            totalCount: rows.length,
            matchingCount: rows.length
          }
        };
      }
    }

    // Fast, deterministic per-control lifecycle breakdown path (never falls back to global totals)
    const perControlRef = extractPerControlIncidentCountTarget(userQuery);
    if (perControlRef) {
      const sql = `SELECT ci.control_id, COALESCE(NULLIF(TRIM(ci.control_name), ''), c.name) AS control_name, COALESCE(ci.total_incidents, 0)::int AS total_incidents, COALESCE(ci.assigned_incidents, 0)::int AS assigned_incidents, COALESCE(ci.accepted_incidents, 0)::int AS accepted_incidents, COALESCE(ci.remediate_incidents, 0)::int AS remediate_incidents, COALESCE(ci.resolved_incidents, 0)::int AS resolved_incidents FROM oracle_control_incidents ci LEFT JOIN oracle_raw_controls c ON c.control_id = ci.control_id WHERE ci.control_id = $1 OR COALESCE(NULLIF(TRIM(ci.control_name), ''), c.name) ILIKE $2 ORDER BY ci.total_incidents DESC LIMIT 5`;
      const params = [perControlRef, `%${perControlRef}%`];
      const exec = await sourceRoutingService.executeValidatedQuery(sql, params, { targetEntity: 'control_incidents' });
      const rows = exec.rows || [];
      if (exec.success && rows.length > 0) {
        const row = rows[0];
        const requested = detectRequestedLifecycleStatuses(userQuery);
        const statusesToShow = requested.length > 0 ? requested : (['ASSIGNED', 'ACCEPTED', 'REMEDIATE', 'RESOLVED'] as const);
        const valueByStatus: Record<string, { label: string; value: number }> = {
          ASSIGNED: { label: 'Assigned', value: Number(row.assigned_incidents || 0) },
          ACCEPTED: { label: 'Accepted', value: Number(row.accepted_incidents || 0) },
          REMEDIATE: { label: 'Remediate', value: Number(row.remediate_incidents || 0) },
          RESOLVED: { label: 'Resolved', value: Number(row.resolved_incidents || 0) }
        };
        const parts = statusesToShow.map(s => `**${valueByStatus[s].label}**: **${valueByStatus[s].value.toLocaleString()}**`);
        const controlTitle = row.control_name ? `${row.control_id} (${row.control_name})` : `${row.control_id}`;
        const msg = `For control **${controlTitle}** — ${parts.join(', ')} *(Total: **${Number(row.total_incidents || 0).toLocaleString()}** incidents)*.`;
        const tableRows = statusesToShow.map(s => ({
          status: valueByStatus[s].label,
          count: valueByStatus[s].value
        }));
        return {
          message: msg,
          intent: 'ADVANCED_CONTROLS_QUERY',
          parameters: { query: userQuery, module: 'advanced_controls', controlId: row.control_id, statuses: [...statusesToShow] },
          toolResult: {
            tool: 'advancedControlsModule',
            parameters: { controlId: row.control_id, statuses: [...statusesToShow] },
            dataSource: exec.databaseSource,
            timestamp: new Date().toISOString(),
            success: true,
            status: 'success',
            data: [row]
          },
          structuredData: {
            title: `Incident Counts — ${controlTitle}`,
            summary: msg,
            keyFindings: [],
            riskHighlights: [],
            table: {
              type: 'general',
              columns: ['Status', 'Count'],
              rows: tableRows
            },
            totalCount: tableRows.length,
            matchingCount: tableRows.length
          }
        };
      }
    }

    let sqlPlan: SqlPlan;
    try {
      sqlPlan = await this.generateSqlPlan(userQuery);
    } catch (err: any) {
      const msg = err.message || 'Unable to parse Advanced Controls question.';
      return {
        message: msg,
        intent: 'ADVANCED_CONTROLS_QUERY',
        parameters: { query: userQuery, module: 'advanced_controls' },
        toolResult: {
          tool: 'advancedControlsModule',
          parameters: { query: userQuery },
          dataSource: 'PostgreSQL Database',
          timestamp: new Date().toISOString(),
          success: false,
          error: msg
        }
      };
    }

    const validation = await sqlValidatorService.validateAndSanitizeSql(sqlPlan.sql);
    if (!validation.isValid) {
      const rejection = validation.rejectionReason || 'SQL validation failed.';
      // Try deterministic fallback if LLM SQL was rejected
      const fallback = this.buildFallbackPlan(userQuery);
      if (fallback) {
        const fbVal = await sqlValidatorService.validateAndSanitizeSql(fallback.sql);
        if (fbVal.isValid) {
          sqlPlan = fallback;
          Object.assign(validation, fbVal);
        }
      }
      if (!validation.isValid) {
        console.warn(`[AdvancedControlsModule] SQL rejected: ${rejection}`);
        return {
          message: "I couldn't build a safe Advanced Controls query for that question. Try naming the access point, role, user, or control ID.",
          intent: 'ADVANCED_CONTROLS_QUERY',
          parameters: { query: userQuery, module: 'advanced_controls' },
          toolResult: {
            tool: 'advancedControlsModule',
            parameters: { query: userQuery },
            dataSource: 'PostgreSQL Database',
            timestamp: new Date().toISOString(),
            success: false,
            error: rejection
          }
        };
      }
    }

    const queryTemplateId = computeQueryTemplateId(validation.sanitizedSql);
    const redactedParams = Array.isArray(sqlPlan.parameters)
      ? sqlPlan.parameters.map(p => redactForAuditLog(p))
      : [];

    const queryResult = await sourceRoutingService.executeValidatedQuery(
      validation.sanitizedSql,
      sqlPlan.parameters,
      { targetEntity: sqlPlan.targetEntity }
    );

    console.log(
      `[AdvancedControlsModule] template=${queryTemplateId} | tables=[${validation.tablesUsed.join(', ')}] | rows=${queryResult.rowCount} | latency=${Date.now() - startTime}ms`
    );

    const verification = resultVerificationService.verifyResult(queryResult, userQuery);
    const grounded = await groundedAnswerService.generateGroundedAnswer(
      userQuery,
      queryResult,
      verification,
      validation.sanitizedSql
    );

    observabilityTraceService.logTrace({
      requestId,
      timestamp: new Date().toISOString(),
      userQuestion: userQuery,
      identifiedIntent: 'ADVANCED_CONTROLS_QUERY',
      extractedEntities: ['advanced_controls', sqlPlan.targetEntity],
      relevantSchemaSelected: validation.tablesUsed,
      selectedDatabaseSource: queryResult.databaseSource,
      generatedSql: queryTemplateId,
      sqlParametersRedacted: redactedParams,
      sqlValidationPassed: true,
      executionTimeMs: queryResult.executionTimeMs,
      returnedRecordCount: queryResult.rowCount,
      dataFreshness: queryResult.isCached ? 'Cached Snapshot' : 'Live Synchronized',
      databaseErrors: queryResult.error || null,
      finalAnswerSummary: grounded.message,
      answerValidationStatus: verification.hasRows ? 'VERIFIED_FAITHFUL' : 'EMPTY_MATCH'
    });

    return {
      message: grounded.message,
      intent: 'ADVANCED_CONTROLS_QUERY',
      parameters: {
        query: userQuery,
        module: 'advanced_controls',
        queryTemplateId,
        databaseSource: queryResult.databaseSource
      },
      toolResult: {
        tool: 'advancedControlsModule',
        parameters: { query: userQuery, queryTemplateId },
        dataSource: queryResult.databaseSource,
        timestamp: new Date().toISOString(),
        success: queryResult.success,
        status: queryResult.success ? 'success' : 'failed',
        data: verification.cleanRows
      },
      structuredData: grounded.structuredData,
      aiExplanation: grounded.aiExplanation
    };
  }
}

export const advancedControlsModule = new AdvancedControlsModule();
