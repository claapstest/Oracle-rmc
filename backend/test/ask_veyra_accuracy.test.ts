/**
 * Ask VEYRA live accuracy regression.
 *
 * Runs real questions through processUserMessage() against the synced Postgres data and the
 * configured LLM, then checks that:
 *   - each question is routed to the right intent / insight (and parameters where it matters),
 *   - the numbers in the answer equal an independent SQL count over the same tables,
 *   - follow-up questions are rewritten using the previous turn,
 *   - answers never mention the internal data source.
 *
 * Expected numbers are computed at run time, never hard-coded, so the test stays valid after
 * every sync. Needs DATABASE_URL and the LLM key; audit-change checks also need the live
 * Oracle connection (they are reported as SKIP when Oracle is unreachable).
 *
 *   npm run test:ask-veyra-accuracy
 */
import 'dotenv/config';
import { query, pool } from '../src/db.js';
import { processUserMessage } from '../src/ai/orchestrator.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { userAccessReportService } from '../src/services/userAccessReportService.js';

const caller: any = {
  userId: 'accuracy-test', username: 'accuracy-test', role: 'ADMIN', roles: ['ADMIN'],
  privileges: ['ALL', 'ASK_VEYRA'], permissions: ['ALL', 'ASK_VEYRA'],
};

const fmt = (n: number) => Number(n).toLocaleString('en-US');
const HOST = () => userRoleRawDbService.getHost();
const HOST_CLAUSE = `(environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`;
const count = async (sql: string): Promise<number> => Number((await query<any>(sql, [HOST()])).rows[0]?.c ?? 0);

type Check = (r: any) => string | null; // null = ok, otherwise the failure reason
interface Case { q: string; session?: string; checks: Check[]; live?: boolean }

const intent = (want: string): Check => r => r.intent === want ? null : `intent ${r.intent}, expected ${want}`;
const notIntent = (bad: string): Check => r => r.intent !== bad ? null : `intent should not be ${bad}`;
const param = (key: string, want: string | RegExp): Check => r => {
  const v = String(r.parameters?.[key] ?? '');
  const ok = want instanceof RegExp ? want.test(v) : v.toLowerCase() === want.toLowerCase();
  return ok ? null : `parameters.${key}="${v}", expected ${want}`;
};
const says = (text: string | (() => Promise<string> | string)): Check => {
  const c: any = async (r: any) => {
    const t = typeof text === 'function' ? await text() : text;
    return String(r.message || '').includes(t) ? null : `answer does not contain "${t}"`;
  };
  return c;
};
const saysNumber = (n: () => Promise<number>) => says(async () => fmt(await n()));
// Active/inactive user counts follow the dashboard (account health report), which can be newer
// than the raw user sync; either source is accepted, but the number must be one of them.
const saysAnyNumber = (label: string, sources: Array<() => Promise<number | undefined>>): Check => (async (r: any) => {
  const values: string[] = [];
  for (const src of sources) {
    const v = await src().catch(() => undefined);
    if (typeof v === 'number') values.push(fmt(v));
  }
  return values.some(v => String(r.message || '').includes(v)) ? null : `answer does not contain ${label} (${values.join(' or ')})`;
}) as any;
const health = () => userAccessReportService.getAccountHealthCounts().catch(() => null) as Promise<any>;
const rewritten: Check = r => r.interpretedQuestion ? null : 'follow-up was not rewritten from the previous turn';
const succeeded: Check = r => r.toolResult?.success === false ? `tool failed: ${r.toolResult?.error || r.message}` : null;

const cases: Case[] = [
  { q: 'how many active users', session: 'fu-1', checks: [succeeded,
    saysAnyNumber('the active user count', [async () => (await health())?.activeUsers,
      () => count(`SELECT COUNT(*) c FROM oracle_raw_users WHERE ${HOST_CLAUSE} AND is_active = true`)])] },
  { q: 'and inactive?', session: 'fu-1', checks: [rewritten,
    saysAnyNumber('the inactive user count', [async () => (await health())?.inactiveUsers,
      () => count(`SELECT COUNT(*) c FROM oracle_raw_users WHERE ${HOST_CLAUSE} AND is_active = false`)])] },

  { q: 'which accounts are disabled but still have access', checks: [intent('SECURITY_INSIGHT'), param('insight', 'INACTIVE_USERS_WITH_ROLES'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_users WHERE ${HOST_CLAUSE} AND NOT is_active AND COALESCE(assigned_roles_count,0) > 0`))] },
  { q: 'how many privileges are there', checks: [intent('SECURITY_INSIGHT'), param('insight', 'PRIVILEGE_COUNT'),
    saysNumber(() => count(`SELECT COUNT(DISTINCT e->>'privilegeCode') c FROM oracle_role_privilege_summary s, jsonb_array_elements(s.details) e WHERE ${HOST_CLAUSE}`))] },
  { q: 'how many custom roles do we have', checks: [intent('SECURITY_INSIGHT'), param('insight', 'CUSTOM_ROLES'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_roles WHERE ${HOST_CLAUSE} AND left(upper(role_code), 4) <> 'ORA_'`))] },
  { q: 'how many open incidents are there', checks: [intent('SECURITY_INSIGHT'), param('insight', 'INCIDENT_STATUS'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_incident_rows WHERE ${HOST_CLAUSE} AND upper(status) IN ('ASSIGNED','REMEDIATION')`))] },
  { q: 'list the people with sod violations', checks: [intent('SECURITY_INSIGHT'), param('insight', 'SOD_CONFLICTS'),
    saysNumber(() => count(`SELECT COUNT(DISTINCT trim(global_user)) c FROM oracle_incident_rows WHERE ${HOST_CLAUSE} AND upper(status) IN ('ASSIGNED','REMEDIATION') AND trim(coalesce(global_user,'')) <> ''`))] },
  { q: 'most popular role', checks: [intent('SECURITY_INSIGHT'), param('insight', 'TOP_ROLES_BY_USERS'),
    says(async () => (await query<any>(`SELECT role_name FROM oracle_raw_roles WHERE ${HOST_CLAUSE} ORDER BY COALESCE(member_count,0) DESC, role_name LIMIT 1`, [HOST()])).rows[0].role_name)] },
  { q: 'roles with no users', checks: [intent('SECURITY_STATISTICS'), param('targetMetric', 'ROLES_WITHOUT_USERS'), succeeded] },
  { q: 'who has grc roles', checks: [intent('SECURITY_INSIGHT'), param('insight', 'USERS_BY_MODULE'), param('module', /grc/i)] },
  { q: 'list GRC roles', checks: [intent('LIST_ROLES'), param('module', /grc/i),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_roles WHERE ${HOST_CLAUSE} AND upper(module) = 'GRC'`))] },
  { q: 'what are the most common roles', checks: [notIntent('LIST_ROLES'), r => /\bcommon\b/i.test(String(r.parameters?.module || '')) ? 'read "most common" as the Common module' : null] },

  { q: 'what does the AP manager role do', checks: [intent('ROLE_DETAILS'), says('ORA_AP_ACCOUNTS_PAYABLE_MANAGER_JOB')] },
  { q: 'what does the IT Security Manager role do', checks: [intent('ROLE_DETAILS'), says('ORA_FND_IT_SECURITY_MANAGER_JOB')] },
  { q: 'what is segregation of duties', checks: [notIntent('SECURITY_INSIGHT')] },
  { q: 'list duplicate users', checks: [intent('LIST_USERS'), succeeded] },

  // ---- Support question bank (Dec 2026) ----
  { q: 'What is the count of abstract roles?', checks: [saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_roles WHERE ${HOST_CLAUSE} AND category = 'Abstract'`))] },
  { q: 'What is the count of multiple role users?', checks: [saysAnyNumber('the multi-role user count', [async () => (await health())?.multipleRoleUsersCount,
    () => count(`SELECT COUNT(*) c FROM oracle_raw_users WHERE ${HOST_CLAUSE} AND COALESCE(assigned_roles_count,0) > 1`)])] },
  { q: 'What is the count of  all controls?', checks: [saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_controls WHERE ${HOST_CLAUSE}`))] },
  { q: "List out the Transaction control with id's?", checks: [intent('CONTROLS_LIST'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_controls WHERE ${HOST_CLAUSE} AND raw_payload->>'Type' = '174'`))] },
  { q: "List out the control name's with id's?", checks: [intent('CONTROLS_LIST'),
    async r => (r.structuredData?.table?.rows?.length || 0) === await count(`SELECT COUNT(*) c FROM oracle_raw_controls WHERE ${HOST_CLAUSE}`) ? null : `table has ${r.structuredData?.table?.rows?.length} rows, not every control`] },
  { q: 'What is the count of assigned incident?', checks: [saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_incident_rows WHERE ${HOST_CLAUSE} AND upper(status) = 'ASSIGNED'`))] },
  { q: 'What is the total count of incidents for transaction controls?', checks: [saysNumber(() => count(
    `SELECT COUNT(*) c FROM oracle_incident_rows i JOIN oracle_raw_controls ctl ON ctl.control_id::text = i.control_id::text
      WHERE (i.environment_host = $1 OR i.environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com') AND ctl.raw_payload->>'Type' = '174'`))] },
  { q: 'Give me the list of user who have IT security manager and Application implementation consultant', checks: [intent('USERS_BY_ROLE'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_users WHERE ${HOST_CLAUSE} AND raw_user->'roles' @> '[{"value":"ORA_FND_IT_SECURITY_MANAGER_JOB"}]' AND raw_user->'roles' @> '[{"value":"ORA_ASM_APPLICATION_IMPLEMENTATION_CONSULTANT_JOB"}]'`))] },
  { q: 'What are the high risk role?', checks: [intent('SECURITY_INSIGHT'), param('insight', 'HIGH_RISK_ROLES'), says('IT Security Manager')] },
  { q: 'Give me the list of conflicting roles for Test1.claaps user.', checks: [intent('SECURITY_INSIGHT'), param('username', /test1\.claaps/i),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_incident_rows WHERE ${HOST_CLAUSE} AND lower(trim(global_user)) = 'test1.claaps'`))] },
  { q: 'Give me the list of users who having business unit US1', checks: [intent('SECURITY_INSIGHT'), says('US1 Business Unit'), says('US1 BU')] },
  { q: 'What is the role hierarchy of account payables supervisor?', checks: [intent('ROLE_HIERARCHY'), says('ORA_AP_ACCOUNTS_PAYABLE_SUPERVISOR_JOB'), r => /which one did you mean/i.test(r.message) ? 'asked which role instead of answering' : null] },
  { q: 'Give the count of closed access certifications', checks: [intent('CERTIFICATIONS_LIST'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_access_certifications WHERE ${HOST_CLAUSE} AND lower(status) = 'closed'`))] },
  { q: 'What are the certifications created by karthika.claaps?', checks: [intent('CERTIFICATIONS_LIST'),
    says(async () => (await query<any>(`SELECT certification_name FROM oracle_raw_access_certifications WHERE ${HOST_CLAUSE} AND lower(owner_name) = 'karthika.claaps' ORDER BY 1 LIMIT 1`, [HOST()])).rows[0]?.certification_name || 'none')] },
  { q: 'Give me the certifier name for FY26_QTR3_ Claaps Advanced Access control Certification', checks: [
    says(async () => (await query<any>(`SELECT certifier_name FROM oracle_raw_access_certifications WHERE ${HOST_CLAUSE} AND certification_name ILIKE 'FY26_QTR3_ Claaps Advanced Access control Certification'`, [HOST()])).rows[0]?.certifier_name || 'none')] },
  { q: 'Give me list of names who created the controls', checks: [intent('CONTROLS_LIST'), param('creatorsOnly', 'true'),
    says(async () => (await query<any>(`SELECT raw_payload->>'CreatedBy' c FROM oracle_raw_controls WHERE ${HOST_CLAUSE} GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`, [HOST()])).rows[0]?.c || 'none')] },
  { q: 'What are the types of status present in control?', checks: [intent('CONTROLS_LIST'), param('statusTypesOnly', 'true')] },
  { q: 'List out all the product names of audit trail?', checks: [intent('AUDIT_HISTORY'), param('productNamesOnly', 'true'), says('Payables'), says('General Ledger')] },
  { q: 'Give me the list of business objects of Audit policies product', checks: [intent('AUDIT_HISTORY'), param('businessObjectsOnly', 'true'), param('product', 'Audit Policies')] },
  // A named user asks about their own audited objects, not a product's catalog (VYR: "user name" is not a list request).
  { q: 'tell me the business object type of user name FIN BOOTCAMP', checks: [intent('AUDIT_HISTORY'), param('businessObjectsForUser', 'true'), param('username', /FIN[ _]BOOTCAMP/i),
    r => /business objects you can audit/i.test(String(r.message || '')) ? 'answered with the product catalog instead of the user' : null] },
  { q: 'which business objects did FIN BOOTCAMP user change', checks: [intent('AUDIT_HISTORY'), param('businessObjectsForUser', 'true'), param('username', /FIN[ _]BOOTCAMP/i)] },
  { q: 'What is the court of inserts and deletions of payables in audit?', checks: [intent('AUDIT_HISTORY'), param('product', 'Payables'), param('eventBreakdown', 'true')] },
  { q: 'Display the audit history of product general ledger and business object accounting Calander setup from 01-09-26 to 30-09-26?', checks: [intent('AUDIT_HISTORY'),
    param('product', 'General Ledger'), param('businessObjectType', 'Accounting Calendar Setup'), param('fromDate', '2026-09-01'), param('toDate', '2026-09-30')] },
  { q: 'Show me the old and new values for updated records in the Account business object in Student records between 1-10-2026 and 30-10-2026 done by Laila Farouk user', checks: [intent('AUDIT_HISTORY'),
    param('product', 'Student Records'), param('businessObjectType', 'Account'), param('action', 'UPDATE'), param('changedBy', 'Laila Farouk'), param('fromDate', '2026-10-01'), param('toDate', '2026-10-30'), param('requireValueChanges', 'true')] },
  { q: 'How many changes were made to payables product in last week?', checks: [intent('AUDIT_HISTORY'), param('product', 'Payables'), r => r.parameters?.businessObjectType ? `businessObjectType=${r.parameters.businessObjectType}, expected all of Payables` : null] },
  { q: 'Show audit record for hub integration user', checks: [intent('SECURITY_INSIGHT'), param('actor', /hub integration/i)] },
  { q: 'What is the person number of akorchmar@deloitte.com?', checks: [intent('GET_USER'),
    says(async () => (await query<any>(`SELECT max(person_number) p FROM oracle_raw_user_access WHERE ${HOST_CLAUSE} AND lower(username) = 'akorchmar@deloitte.com'`, [HOST()])).rows[0]?.p || 'none')] },
  // Live Oracle audit (REST, not stored): filtered by who made the change / which role changed.
  { q: 'what did cbarigala@deloitte.com change this week', checks: [intent('SECURITY_INSIGHT'), param('insight', 'SECURITY_CHANGES'), param('actor', /cbarigala/i),
    r => (r.structuredData?.table?.rows || []).some((x: any) => !/cbarigala/i.test(String(x.changedBy))) ? 'a row was made by someone else' : null] },
  { q: 'was IT Security Manager assigned to anyone recently', checks: [intent('SECURITY_INSIGHT'), param('insight', 'SECURITY_CHANGES'), param('roleName', /it security manager/i), param('eventFilter', 'ROLE_ADD'),
    r => (r.structuredData?.table?.rows || []).some((x: any) => !/ORA_FND_IT_SECURITY_MANAGER_JOB/.test(String(x.details))) ? 'a row is for another role' : null] },
  { q: 'show changes to supplier records last week', checks: [intent('AUDIT_HISTORY'), param('product', /supplier/i),
    r => {
      const d = new Date(Date.now() - 6 * 86400000);
      const want = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return r.parameters?.fromDate === want ? null : `fromDate ${r.parameters?.fromDate}, expected ${want}`;
    }] },

  // Inheritance: direct vs inherited privileges and hierarchy direction
  { q: 'what are the indirect privileges of IT Security Manager', checks: [intent('ROLE_PRIVILEGES'), param('scope', 'INDIRECT'),
    saysNumber(() => summaryCount('ORA_FND_IT_SECURITY_MANAGER_JOB', 'INDIRECT')), saysNumber(() => summaryCount('ORA_FND_IT_SECURITY_MANAGER_JOB', 'DIRECT'))] },
  { q: 'how many indirect privileges does the Buyer role have', checks: [intent('ROLE_PRIVILEGES'), param('scope', 'INDIRECT'),
    saysNumber(() => summaryCount('ORA_PO_BUYER_JOB', 'INDIRECT'))] },
  { q: 'direct vs indirect privileges for Accounts Payable Manager', checks: [intent('ROLE_PRIVILEGES'),
    saysNumber(() => summaryCount('ORA_AP_ACCOUNTS_PAYABLE_MANAGER_JOB', 'DIRECT')), saysNumber(() => summaryCount('ORA_AP_ACCOUNTS_PAYABLE_MANAGER_JOB', 'INDIRECT'))] },
  { q: 'which roles does Accounts Payable Manager inherit', checks: [intent('ROLE_HIERARCHY'), param('direction', 'DOWN'),
    saysNumber(() => count(`SELECT COUNT(DISTINCT child_role_code) c FROM oracle_inherited_role_edges WHERE ${HOST_CLAUSE} AND parent_role_code = 'ORA_AP_ACCOUNTS_PAYABLE_MANAGER_JOB'`))] },
  { q: 'what roles inherit the Employee role', checks: [intent('ROLE_HIERARCHY'), param('direction', 'UP'),
    saysNumber(() => count(`SELECT COUNT(DISTINCT parent_role_code) c FROM oracle_inherited_role_edges WHERE ${HOST_CLAUSE} AND child_role_code = 'ORA_PER_EMPLOYEE_ABSTRACT'`))] },
  { q: 'how many indirect privileges are there', checks: [intent('SECURITY_INSIGHT'), param('insight', 'PRIVILEGE_COUNT'),
    saysNumber(() => count(`SELECT COALESCE(SUM(indirect_count),0) c FROM oracle_role_privilege_summary WHERE ${HOST_CLAUSE}`))] },

  // HR profile (User Access report): business unit, department, manager
  { q: 'users by business unit', checks: [intent('SECURITY_INSIGHT'), param('insight', 'USERS_BY_ATTRIBUTE'), param('attribute', 'BUSINESS_UNIT'),
    saysNumber(() => count(`SELECT COUNT(DISTINCT trim(business_unit)) c FROM oracle_raw_user_access WHERE ${HOST_CLAUSE} AND trim(coalesce(business_unit,'')) <> ''`))] },
  { q: 'business unit wise user count', checks: [param('insight', 'USERS_BY_ATTRIBUTE'), r => r.parameters?.value ? `read a value "${r.parameters.value}" from a breakdown question` : null] },
  { q: 'show users in US BU', checks: [param('insight', 'USERS_BY_ATTRIBUTE'),
    saysNumber(() => count(`SELECT COUNT(DISTINCT lower(username)) c FROM oracle_raw_user_access WHERE ${HOST_CLAUSE} AND lower(trim(business_unit)) = 'us bu'`))] },
  { q: 'how many job roles are there', checks: [notIntent('SECURITY_INSIGHT')] },

  // Free wording the keyword rules used to misroute (the LLM now reads every question)
  { q: 'i want it security manager role and risk security manager role common users', checks: [intent('USERS_BY_ROLE'), param('matchMode', 'AND'),
    r => (r.parameters?.roles || []).some((x: string) => /it security manager/i.test(x)) ? null : 'did not keep IT Security Manager as one of the roles'] },
  { q: 'users who have both accounts payable manager and buyer roles', checks: [intent('USERS_BY_ROLE'),
    saysNumber(() => count(`SELECT COUNT(*) c FROM oracle_raw_users WHERE ${HOST_CLAUSE}
      AND position('|accounts payable manager|' in '|' || lower(role_names_text) || '|') > 0 AND position('|buyer|' in '|' || lower(role_names_text) || '|') > 0`))] },
  { q: 'who has payroll access', checks: [intent('USER_ACCESS'), r => (r.structuredData?.table?.rows?.length || 0) > 0 ? null : 'no users listed'] },
  { q: 'how many resolved incidents', checks: [intent('SECURITY_STATISTICS'), param('lifecycleStatus', 'RESOLVED')] },
  { q: 'give me risk overview', checks: [intent('SECURITY_INSIGHT'), param('insight', 'SOD_CONFLICTS')] },

  { q: 'anything changed in security this week', live: true, checks: [intent('SECURITY_INSIGHT'), param('insight', 'SECURITY_CHANGES')] },
];

// Privileges a role grants, by type, counted straight from the summary details.
const summaryCount = (roleCode: string, type: 'DIRECT' | 'INDIRECT') => count(
  `SELECT COUNT(DISTINCT e->>'privilegeCode') c FROM oracle_role_privilege_summary s, jsonb_array_elements(s.details) e
    WHERE ${HOST_CLAUSE} AND s.role_code = '${roleCode}' AND upper(e->>'type') = '${type}'`);

// A real user with several roles, for the effective-privileges check (expected = distinct
// privileges over the role codes assigned to them).
async function userPrivilegeCase(): Promise<Case | null> {
  const u = (await query<any>(
    `SELECT username FROM oracle_raw_users WHERE ${HOST_CLAUSE} AND is_active AND COALESCE(assigned_roles_count,0) >= 3
        AND username ~ '^[A-Za-z0-9._@-]+$' AND NOT is_encrypted ORDER BY assigned_roles_count DESC, username LIMIT 1`, [HOST()])).rows[0];
  if (!u) return null;
  const expected = () => count(
    `SELECT COUNT(DISTINCT e->>'privilegeCode') c
       FROM oracle_raw_users usr, jsonb_array_elements(usr.raw_user->'roles') r,
            oracle_role_privilege_summary s, jsonb_array_elements(s.details) e
      WHERE (usr.environment_host = $1 OR usr.environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
        AND usr.username = '${u.username.replace(/'/g, "''")}' AND s.role_code = r->>'value'`);
  return { q: `what privileges does ${u.username} have`, checks: [intent('PRIVILEGES_BY_USER'), saysNumber(expected)] };
}

// A real user with a business unit and manager on file.
async function userProfileCase(): Promise<Case | null> {
  const u = (await query<any>(
    `SELECT username, max(trim(business_unit)) bu, max(trim(manager)) mgr FROM oracle_raw_user_access
      WHERE ${HOST_CLAUSE} AND trim(coalesce(business_unit,'')) <> '' AND trim(coalesce(manager,'')) <> ''
        AND username ~ '^[A-Za-z0-9._@-]+$' GROUP BY username ORDER BY username LIMIT 1`, [HOST()])).rows[0];
  if (!u) return null;
  return { q: `what is the business unit of ${u.username}`, checks: [intent('GET_USER'), says(u.bu), says(u.mgr)] };
}

const NO_SOURCE = /PostgreSQL|Authoritative Repository/i;

(async () => {
  let pass = 0, fail = 0, skip = 0;
  const userCase = await userPrivilegeCase().catch(() => null);
  if (userCase) cases.push(userCase);
  const profileCase = await userProfileCase().catch(() => null);
  if (profileCase) cases.push(profileCase);
  for (const c of cases) {
    const started = Date.now();
    let r: any;
    try {
      r = await processUserMessage(c.q, undefined, { ...caller, sessionId: c.session || `acc-${Math.random()}` });
    } catch (e: any) {
      console.log(`FAIL  ${c.q}\n      threw: ${e.message}`);
      fail++;
      continue;
    }
    const problems: string[] = [];
    for (const check of c.checks) {
      const p = await check(r);
      if (p) problems.push(p);
    }
    if (NO_SOURCE.test(String(r.message || ''))) problems.push('answer mentions the internal data source');
    const ms = Date.now() - started;
    if (problems.length && c.live && r.toolResult?.success === false) {
      console.log(`SKIP  ${c.q}  (live Oracle unavailable: ${r.toolResult?.error || 'no data'})`);
      skip++;
    } else if (problems.length) {
      console.log(`FAIL  ${c.q}  [${ms}ms]\n      ${problems.join('\n      ')}\n      answer: ${String(r.message).slice(0, 240).replace(/\n/g, ' ')}`);
      fail++;
    } else {
      console.log(`PASS  ${c.q}  [${ms}ms]`);
      pass++;
    }
  }
  console.log(`\nAsk VEYRA accuracy: ${pass} passed, ${fail} failed, ${skip} skipped of ${cases.length}`);
  await pool.end().catch(() => undefined);
  process.exit(fail ? 1 : 0);
})();
