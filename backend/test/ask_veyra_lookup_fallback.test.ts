import assert from 'node:assert/strict';
import axios from 'axios';
import { config } from '../src/config.js';
import { processUserMessage, isAuditDateFollowUp, parseUserPrivilegeCheck } from '../src/ai/orchestrator.js';
import { isTableFollowUpQuestion } from '../src/ai/tableFollowUp.js';
import { TOOL_DESCRIPTORS } from '../src/tools/dispatcher.js';
import { universalDatabaseChatbotService } from '../src/services/universalDatabaseChatbotService.js';
import { pool, readOnlyPool } from '../src/db.js';
import { auditCountSyncService } from '../src/services/auditCountSyncService.js';
import { userPrivilegesTool } from '../src/tools/roleAccessTool.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';

async function main() {
  const oldPost = axios.post;
  const oldKey = config.togetherApiKey;
  const oldMode = process.env.LLM_EGRESS_MODE;
  const oldControl = TOOL_DESCRIPTORS.CONTROL_DETAILS.handler;
  const oldAudit = TOOL_DESCRIPTORS.AUDIT_HISTORY.handler;
  const oldUser = TOOL_DESCRIPTORS.GET_USER.handler;
  const oldListUsers = TOOL_DESCRIPTORS.LIST_USERS.handler;
  const oldStats = TOOL_DESCRIPTORS.SECURITY_STATISTICS.handler;
  const oldRoles = TOOL_DESCRIPTORS.LIST_ROLES.handler;
  const oldControls = TOOL_DESCRIPTORS.CONTROLS_LIST.handler;
  const oldInsight = TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler;
  const oldUserPrivileges = TOOL_DESCRIPTORS.PRIVILEGES_BY_USER.handler;
  const oldRolesByPrivilege = TOOL_DESCRIPTORS.ROLES_BY_PRIVILEGE.handler;
  const oldAuditSummary = auditCountSyncService.getYesterdayCountsSummary;
  const oldRawUser = userRoleRawDbService.getRawUser;
  const oldPrivilegeDetails = userRoleRawDbService.getRolePrivilegeDetails;
  const oldUniversal = universalDatabaseChatbotService.processQuery;
  const caller = { userId: 'test', sessionId: 'audit-date-test', role: 'ADMIN', permissions: ['ASK_VEYRA'] };
  const auditCalls: any[] = [];
  const userCalls: any[] = [];
  const listCalls: any[] = [];
  const roleCalls: any[] = [];
  const controlCalls: any[] = [];
  const insightCalls: any[] = [];
  let privilegeData: any;
  const rolesByPrivilegeCalls: any[] = [];
  let universalCalls = 0;
  let rewriteCalls = 0;
  const rewriteInputs: string[] = [];
  try {
    config.togetherApiKey = 'test-key';
    process.env.LLM_EGRESS_MODE = 'APPROVED';
    axios.post = (async (_url: any, body: any) => {
      if (String(body.messages?.[0]?.content || '').includes('strictly from the provided table columns and rows')) {
        const payload = JSON.parse(String(body.messages?.[1]?.content || '{}'));
        return {
          data: {
            choices: [{
              message: {
                content: JSON.stringify({
                  answer: `Old and New values from ${payload.tableTitle}: Supplier Site (Old: ROANOKE, New: —), Supplier (Old: Ace Steel Inc., New: —).`,
                  selectedColumns: ['Attribute', 'Old', 'New'],
                  rowIndices: [0, 1],
                  showTable: true
                })
              }
            }]
          }
        } as any;
      }
      if (String(body.messages?.[0]?.content || '').includes('Decide whether the current question continues')) {
        rewriteCalls++;
        const followUp = String(body.messages?.[1]?.content || '');
        rewriteInputs.push(followUp);
        const isFollowUp = followUp.includes('Follow-up: "only Finance"');
        return { data: { choices: [{ message: { content: JSON.stringify({ isFollowUp, question: isFollowUp ? 'made up control only Finance' : 'show audit history' }) } }] } } as any;
      }
      const input = String(body.messages?.[1]?.content || '');
      const isAudit = /audit history/i.test(input);
      const response = isAudit
        ? { intent: 'AUDIT_HISTORY', parameters: { product: 'Cash Management', businessObjectType: 'Bank Account Transaction Creation Rule' } }
        : /how many users in NG Test Dep Admin/i.test(input)
        ? { intent: 'SECURITY_INSIGHT', parameters: { insight: 'USERS_BY_ATTRIBUTE', attribute: 'DEPARTMENT', value: 'NG Test Dep Admin' } }
        : /how many duty roles/i.test(input)
        ? { intent: 'SECURITY_STATISTICS', parameters: { targetMetric: 'DUTY_ROLES' } }
        : /how many access controls/i.test(input)
        ? { intent: 'SECURITY_STATISTICS', parameters: { targetMetric: 'ACCESS_CONTROLS' } }
        : /how many users have exactly one role/i.test(input)
        ? { intent: 'SECURITY_STATISTICS', parameters: { targetMetric: 'SINGLE_ROLE_USERS' } }
        : { intent: 'CONTROL_DETAILS', parameters: { controlName: input } };
      return { data: { choices: [{ message: { content: JSON.stringify(response) } }] } } as any;
    }) as any;
    TOOL_DESCRIPTORS.CONTROL_DETAILS.handler = (async (params: any) => ({
      tool: 'getControlDetails', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
      data: { notFound: true, query: params.controlName, message: 'Control not found' }
    })) as any;
    TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = (async (params: any) => {
      auditCalls.push(params);
      return {
        tool: 'getAuditHistory', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
        data: params.fromDate ? { entries: [], total: 0 } : { clarificationRequired: true, missingFields: ['dateRange'], message: 'Please specify a date range.' }
      };
    }) as any;
    TOOL_DESCRIPTORS.GET_USER.handler = (async (params: any) => {
      userCalls.push(params);
      return { tool: 'getUser', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
        data: { userName: params.userId, displayName: 'Gopal Kumar', department: 'Finance', active: true } };
    }) as any;
    TOOL_DESCRIPTORS.LIST_USERS.handler = (async (params: any) => {
      listCalls.push(params);
      return { tool: 'getUsers', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
        data: { users: [{ userName: 'adfd', displayName: 'Gopal Kumar', active: true, assignedRoles: ['Employee'] }], totalMatching: 1, totalCount: 1 } };
    }) as any;
    TOOL_DESCRIPTORS.SECURITY_STATISTICS.handler = (async (params: any) => ({
      tool: 'getSecurityStatistics', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
      data: { totalUsers: 1, singleRoleUsersCount: 1, multipleRoleUsersCount: 0, usersWithoutRolesCount: 0 }
    })) as any;
    TOOL_DESCRIPTORS.LIST_ROLES.handler = (async (params: any) => {
      roleCalls.push(params);
      return { tool: 'getRoles', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true, data: { roles: [{ roleName: 'Example duty', roleCode: 'EXAMPLE', category: 'Duty' }], totalCount: 1 } };
    }) as any;
    TOOL_DESCRIPTORS.CONTROLS_LIST.handler = (async (params: any) => {
      controlCalls.push(params);
      return { tool: 'listControls', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true, data: { controls: [{ control: '1', name: 'Example control', type: 'Access' }], totalMatching: 1, totalControls: 1, returned: 1 } };
    }) as any;
    TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler = (async (params: any) => {
      insightCalls.push(params);
      return { tool: 'securityInsight', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
        data: { insight: 'USERS_BY_ATTRIBUTE', attribute: 'DEPARTMENT', label: 'Department', mode: 'LIST', value: params.value,
          total: 1, active: 1, matchedValues: ['HR Department'], table: { type: 'insight_users', columns: ['Username'], rows: [{ userName: 'adfd', displayName: 'Gopal Kumar', department: 'HR Department' }] } } };
    }) as any;
    TOOL_DESCRIPTORS.PRIVILEGES_BY_USER.handler = (async (params: any) => ({
      tool: 'getPrivilegesByUser', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true, data: privilegeData
    })) as any;
    TOOL_DESCRIPTORS.ROLES_BY_PRIVILEGE.handler = (async (params: any) => {
      rolesByPrivilegeCalls.push(params);
      return { tool: 'getRolesByPrivilege', parameters: params, dataSource: 'test', timestamp: new Date().toISOString(), success: true,
        data: { privilegeName: params.privilegeName, count: 1, roles: [{ roleName: 'Risk Manager', roleCode: 'RISK_MANAGER', type: 'Direct' }] } };
    }) as any;
    universalDatabaseChatbotService.processQuery = (async (_q: any, _c: any, opts: any) => {
      universalCalls++;
      assert.equal(opts.requiredFilterValue, 'made up control');
      return { message: 'matched', intent: 'UNIVERSAL_DATABASE_QUERY', parameters: {}, toolResult: { success: true, data: [{ name: 'made up control' }] } };
    }) as any;

    assert.equal(isAuditDateFollowUp('yesterday'), true);
    assert.equal(isAuditDateFollowUp('last 7 days'), true);
    assert.equal(isAuditDateFollowUp('show users yesterday'), false);
    process.env.LLM_EGRESS_MODE = 'DISABLED';
    const first = await processUserMessage('bank account transaction creation rule', {}, caller);
    process.env.LLM_EGRESS_MODE = 'APPROVED';
    assert.equal(first.intent, 'AUDIT_HISTORY');
    assert.equal(first.toolResult?.data?.clarificationRequired, true);
    assert.equal(auditCalls[0].product, 'Cash Management');
    assert.equal(auditCalls[0].businessObjectType, 'Bank Account Transaction Creation Rule');
    const second = await processUserMessage('last 7 days', {}, caller);
    assert.equal(second.intent, 'AUDIT_HISTORY');
    assert.equal(auditCalls[1].product, 'Cash Management');
    assert.equal(auditCalls[1].businessObjectType, 'Bank Account Transaction Creation Rule');
    assert.ok(auditCalls[1].fromDate);
    const third = await processUserMessage('last 30 days ?', {}, caller);
    assert.equal(third.intent, 'AUDIT_HISTORY');
    assert.equal(auditCalls[2].product, 'Cash Management');
    assert.equal(auditCalls[2].businessObjectType, 'Bank Account Transaction Creation Rule');
    assert.equal((Date.parse(auditCalls[2].toDate) - Date.parse(auditCalls[2].fromDate)) / 86400000, 29);
    assert.doesNotMatch((third as any).interpretedQuestion, /last 7 days/i);
    const repeated = await processUserMessage('bank account transaction creation rule', {}, caller);
    assert.equal(repeated.intent, 'AUDIT_HISTORY');
    assert.equal(repeated.toolResult?.data?.clarificationRequired, true);
    assert.equal(rewriteCalls, 0);
    assert.equal(universalCalls, 0);

    const fallback = await processUserMessage('made up control', {}, { ...caller, sessionId: 'fallback-test' });
    assert.equal(fallback.intent, 'UNIVERSAL_DATABASE_QUERY');
    assert.equal(universalCalls, 1);
    universalDatabaseChatbotService.processQuery = (async () => {
      universalCalls++;
      return { message: 'no matching rows', intent: 'UNIVERSAL_DATABASE_QUERY', parameters: {}, toolResult: { success: true, data: [] } };
    }) as any;
    const missing = await processUserMessage('made up control', {}, { ...caller, sessionId: 'empty-test' });
    assert.equal(missing.intent, 'CONTROL_DETAILS');
    assert.equal(missing.toolResult?.data?.notFound, true);
    assert.equal(universalCalls, 2);
    const independent = await processUserMessage('made up control', { conversationId: 'new-topic' }, caller);
    assert.equal(independent.intent, 'CONTROL_DETAILS');
    assert.equal(rewriteCalls, 0);
    const followUp = await processUserMessage('only Finance', { conversationId: 'new-topic' }, caller);
    assert.equal((followUp as any).interpretedQuestion, 'made up control only Finance');
    assert.equal(rewriteCalls, 1);
    const freshQuestion = await processUserMessage('show audit history', { conversationId: 'new-topic' }, caller);
    assert.equal((freshQuestion as any).interpretedQuestion, undefined);
    assert.equal(rewriteCalls, 1);
    assert.match(rewriteInputs[0], /Question: made up control/);
    assert.match(rewriteInputs[0], /Answer:/);
    for (let index = 0; index < 12; index++) {
      await processUserMessage(`unique missing control number ${index}`, { conversationId: 'bounded-memory' }, caller);
    }
    await processUserMessage('and what about Finance?', { conversationId: 'bounded-memory' }, caller);
    const bounded = rewriteInputs[rewriteInputs.length - 1];
    assert.doesNotMatch(bounded, /Question: unique missing control number 0(?:\n|$)/);
    assert.match(bounded, /Question: unique missing control number 1(?:\n|$)/);
    assert.match(bounded, /Question: unique missing control number 10(?:\n|$)/);
    assert.doesNotMatch(bounded, /made up control/);
    const callsBeforeDenied = universalCalls;
    await processUserMessage('made up control', {}, { ...caller, role: 'AUDIT_SUPERVISOR', sessionId: 'denied-test' });
    assert.equal(universalCalls, callsBeforeDenied);
    for (const question of ['adfd user is from which department', 'user ADFD is in which department?', 'which department is user adfd in?']) {
      const result = await processUserMessage(question, { conversationId: `profile-${userCalls.length}` }, caller);
      assert.equal(result.intent, 'GET_USER', question);
      assert.equal(userCalls[userCalls.length - 1].userId.toLowerCase(), 'adfd', question);
      assert.equal(userCalls[userCalls.length - 1].targetField, 'department', question);
    }
    const personContext = { conversationId: 'person-follow-up' };
    await processUserMessage('adfd user is from which department', personContext, caller);
    const statusAnswer = await processUserMessage('is he active?', personContext, caller);
    assert.equal(statusAnswer.intent, 'GET_USER');
    assert.equal(userCalls[userCalls.length - 1].userId.toLowerCase(), 'adfd');
    assert.match(statusAnswer.message, /Gopal Kumar.*\bactive\b/i);
    const listing = await processUserMessage('display users who has single role', { conversationId: 'list-test' }, caller);
    assert.equal(listing.intent, 'LIST_USERS');
    assert.equal(listCalls[listCalls.length - 1].filterType, 'SINGLE_ROLE');
    assert.equal(listing.structuredData?.table?.rows[0].userName, 'adfd');
    const counted = await processUserMessage('how many users have exactly one role', { conversationId: 'count-test' }, caller);
    assert.equal(counted.intent, 'SECURITY_STATISTICS');
    const followList = await processUserMessage('show them', { conversationId: 'count-test' }, caller);
    assert.equal(followList.intent, 'LIST_USERS');
    assert.equal(listCalls[listCalls.length - 1].filterType, 'SINGLE_ROLE');
    assert.equal(followList.structuredData?.table?.rows[0].userName, 'adfd');
    for (const follow of ['show', 'list out', 'show them']) {
      const nextList = await processUserMessage(follow, { conversationId: 'count-test' }, caller);
      assert.equal(nextList.intent, 'LIST_USERS', follow);
      assert.equal(listCalls[listCalls.length - 1].filterType, 'SINGLE_ROLE', follow);
      assert.equal(nextList.structuredData?.table?.rows[0].userName, 'adfd', follow);
    }
    await processUserMessage('how many duty roles', { conversationId: 'role-count' }, caller);
    const roleList = await processUserMessage('show', { conversationId: 'role-count' }, caller);
    assert.equal(roleList.intent, 'LIST_ROLES');
    assert.equal(roleCalls[0].category, 'Duty');
    await processUserMessage('how many access controls', { conversationId: 'control-count' }, caller);
    const controlsList = await processUserMessage('list out', { conversationId: 'control-count' }, caller);
    assert.equal(controlsList.intent, 'CONTROLS_LIST');
    assert.equal(controlCalls[0].type, 'Access');
    const hrUsers = await processUserMessage('give me the list of users from HR department', { conversationId: 'hr-department' }, caller);
    assert.equal(hrUsers.intent, 'SECURITY_INSIGHT');
    assert.equal(insightCalls[insightCalls.length - 1].attribute, 'DEPARTMENT');
    assert.equal(insightCalls[insightCalls.length - 1].value.toLowerCase(), 'hr');
    assert.equal(insightCalls[insightCalls.length - 1].valueAsked.toLowerCase(), 'hr department');
    assert.equal(hrUsers.structuredData?.table?.rows[0].userName, 'adfd');
    await processUserMessage('show users by department', { conversationId: 'department-breakdown' }, caller);
    assert.equal(insightCalls[insightCalls.length - 1].value, undefined);
    const deptCount = await processUserMessage('how many users in NG Test Dep Admin', { conversationId: 'department-count' }, caller);
    assert.equal(deptCount.intent, 'SECURITY_INSIGHT');
    assert.equal(deptCount.parameters.countOnly, true);
    assert.equal(deptCount.structuredData?.table, undefined);
    assert.doesNotMatch(deptCount.message, /table shows/i);
    const deptList = await processUserMessage('list out them', { conversationId: 'department-count' }, caller);
    assert.equal(deptList.intent, 'SECURITY_INSIGHT');
    assert.equal(insightCalls[insightCalls.length - 1].value, 'NG Test Dep Admin');
    assert.equal(insightCalls[insightCalls.length - 1].countOnly, undefined);
    assert.equal(deptList.structuredData?.table?.rows[0].userName, 'adfd');
    const privilegeQuestion = 'does karthika.claaps have the view risk management dashboard privilege?';
    assert.deepEqual(parseUserPrivilegeCheck(privilegeQuestion), { username: 'karthika.claaps', privilege: 'view risk management dashboard' });
    assert.deepEqual(
      parseUserPrivilegeCheck('does the FIN_BOOTCAMP user have the privilege view risk management dashboard'),
      { username: 'FIN_BOOTCAMP', privilege: 'view risk management dashboard' }
    );
    assert.deepEqual(
      parseUserPrivilegeCheck('does the FIN_BOOTCAMP user have the privilege "view risk management dashboard"'),
      { username: 'FIN_BOOTCAMP', privilege: 'view risk management dashboard' }
    );
    assert.equal(parseUserPrivilegeCheck('does any user have the privilege view risk management dashboard?'), null);
    assert.equal(parseUserPrivilegeCheck('does the RISK_MANAGER role have the privilege view risk management dashboard?'), null);
    assert.equal(parseUserPrivilegeCheck('what privileges does karthika.claaps have?'), null);
    privilegeData = { username: 'karthika.claaps', displayName: 'Karthika Claaps', privileges: [{ privilegeName: 'View Risk Management Dashboard', privilegeCode: 'VIEW_RISK_PRIV', type: 'Direct', grantedViaRoleName: 'Risk Manager +2 more', grantingRoles: [{ roleName: 'Risk Manager', type: 'Direct' }, { roleName: 'Role Four', type: 'Direct' }, { roleName: 'Role Five', type: 'Inherited' }] }], rolesWithoutPrivilegeData: [] };
    const hasPrivilege = await processUserMessage(privilegeQuestion, { conversationId: 'privilege-yes' }, caller);
    assert.match(hasPrivilege.message, /^Yes\..*Risk Manager/i);
    assert.match(hasPrivilege.message, /Role Four \(Direct\).*Role Five \(Inherited\)/);
    assert.doesNotMatch(hasPrivilege.message, /\+2 more/);
    assert.equal(hasPrivilege.structuredData?.table, undefined);
    const finBootcampCheck = await processUserMessage('does the FIN_BOOTCAMP user have the privilege "view risk management dashboard"', { conversationId: 'privilege-fin-bootcamp' }, caller);
    assert.match(finBootcampCheck.message, /^Yes\./i);
    assert.equal(finBootcampCheck.structuredData?.table, undefined);
    for (const followUp of ['Which roles does this privilege contain', 'Display the roles which are having those privilege?']) {
      const relatedRoles = await processUserMessage(followUp, { conversationId: 'privilege-yes' }, caller);
      assert.equal(relatedRoles.intent, 'ROLES_BY_PRIVILEGE');
      assert.equal(rolesByPrivilegeCalls[rolesByPrivilegeCalls.length - 1].privilegeName, 'view risk management dashboard');
      assert.equal(relatedRoles.structuredData?.table?.rows[0].roleName, 'Risk Manager');
    }
    privilegeData = { ...privilegeData, privileges: [] };
    const absentPrivilege = await processUserMessage(privilegeQuestion, { conversationId: 'privilege-no' }, caller);
    assert.match(absentPrivilege.message, /^No\..*couldn't find.*synced effective privileges/i);
    privilegeData = { ...privilegeData, rolesWithoutPrivilegeData: ['Unknown Role'] };
    const missingData = await processUserMessage(privilegeQuestion, { conversationId: 'privilege-unknown' }, caller);
    assert.match(missingData.message, /couldn't confirm.*missing/i);
    TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = oldAudit;
    auditCountSyncService.getYesterdayCountsSummary = (async () => ({
      targetDate: '2026-12-15', lastSyncedAt: '2026-12-16T01:00:00Z', syncStatus: {}, totalBusinessObjects: 3, totalRecords: 5,
      items: [
        { productId: 'gl', productName: 'General Ledger', businessObjectId: 'journal', businessObjectName: 'Journal', recordCount: 3, syncedAt: '' },
        { productId: 'hr', productName: 'Human Resources', businessObjectId: 'person', businessObjectName: 'Person', recordCount: 2, syncedAt: '' },
        { productId: 'hr', productName: 'Human Resources', businessObjectId: 'empty', businessObjectName: 'Empty', recordCount: 0, syncedAt: '' }
      ], analytics: {} as any
    })) as any;
    const groupedQuestion = 'Display the total number of audit records recorded yesterday (15-12-2026) across all Oracle Fusion products, grouped by product and business object. Include only products and business objects that have audit records, along with the respective audit record counts.';
    const grouped = await processUserMessage(groupedQuestion, { conversationId: 'grouped-audit' }, caller);
    assert.equal(grouped.intent, 'AUDIT_HISTORY');
    assert.match(grouped.message, /5 records/);
    assert.equal(grouped.structuredData?.table?.rows.length, 2);
    assert.deepEqual(grouped.structuredData?.table?.rows.map((r: any) => r.events), [3, 2]);
    const wrongDate = await processUserMessage(groupedQuestion.replace('15-12-2026', '14-12-2026'), { conversationId: 'grouped-audit-other-date' }, caller);
    assert.equal(wrongDate.toolResult?.success, false);
    assert.match(wrongDate.message, /does not match/);
    userRoleRawDbService.getRawUser = (async () => ({ userName: 'test', displayName: 'Test User', roles: [1, 2, 3, 4, 5].map(i => ({ value: `ROLE_${i}`, displayName: `Role ${i}` })) })) as any;
    userRoleRawDbService.getRolePrivilegeDetails = (async () => [1, 2, 3, 4, 5].map(i => ({ roleCode: `ROLE_${i}`, details: [{ privilegeCode: 'VIEW_RISK_PRIV', privilegeName: 'View Risk Management Dashboard', type: i === 5 ? 'INDIRECT' : 'DIRECT' }] }))) as any;
    const fullGrants = await userPrivilegesTool({ username: 'test', privilegeName: 'View Risk Management Dashboard' });
    assert.equal(fullGrants.data.privileges[0].grantingRoles.length, 5);
    assert.equal(fullGrants.data.privileges[0].grantingRoles[4].roleName, 'Role 5');
    assert.equal(fullGrants.data.privileges[0].grantingRoles[4].type, 'Inherited');

    // Table-column follow-up Q&A tests (LLM grounded synthesis + deterministic fallback)
    const sampleAuditTable = {
      title: 'Oracle Fusion Audit Trail: Payables (Invoice)',
      columns: ['Date', 'User', 'UserId', 'Event', 'Object', 'Description', 'Attribute', 'Old', 'New'],
      rows: [
        { id: '1', date: '2026-11-25', user: 'FIN BOOTCAMP', userid: 'FIN_BOOTCAMP', event: 'DELETE', object: 'Invoice', description: 'Number:TEST-2026-002', attribute: 'Supplier Site', old: 'ROANOKE', new: '—' },
        { id: '2', date: '2026-11-25', user: 'FIN BOOTCAMP', userid: 'FIN_BOOTCAMP', event: 'DELETE', object: 'Invoice', description: 'Number:TEST-2026-002', attribute: 'Supplier', old: 'Ace Steel Inc.', new: '—' }
      ]
    };
    assert.equal(isTableFollowUpQuestion('give me values of old and new from above', sampleAuditTable), true);
    assert.equal(isTableFollowUpQuestion('show me the old and new values for it?', sampleAuditTable), true);
    assert.equal(isTableFollowUpQuestion('What are the attributes for it?', sampleAuditTable), true);
    assert.equal(isTableFollowUpQuestion('what is the user id from above?', sampleAuditTable), true);
    assert.equal(isTableFollowUpQuestion('show recent security changes.', sampleAuditTable), false);
    assert.equal(isTableFollowUpQuestion('what about yesterday?', sampleAuditTable), false);
    const userTable = { title: 'Users with Business Unit US1', columns: ['Display Name', 'User Name', 'Job', 'Manager', 'Roles'], rows: [{ displayname: 'Example', username: 'example', job: 'Analyst', manager: 'Someone', roles: 3 }] };
    assert.equal(isTableFollowUpQuestion('Give me inherited roles for IT security manager', userTable), false);
    assert.equal(isTableFollowUpQuestion('Give me the list of user who have IT security manager and Application implementation consultant', userTable), false);
    assert.equal(isTableFollowUpQuestion('What are the privileges present in IT security manager role?', userTable), false);
    assert.equal(isTableFollowUpQuestion('Show the manager from above', userTable), true);

    let auditTableCalls = 0;
    const insightCallsBeforeTable = insightCalls.length;
    TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = (async (params: any) => {
      auditTableCalls++;
      return {
        tool: 'getAuditHistory',
        parameters: params,
        dataSource: 'test',
        timestamp: new Date().toISOString(),
        success: true,
        data: {
          productDisplayName: 'Payables',
          businessObjectDisplayName: 'Invoice',
          authoritativeTotal: 1,
          totalRecords: 2,
          logs: sampleAuditTable.rows
        }
      };
    }) as any;
    const auditTurn1 = await processUserMessage('audit history for Payables Invoice from 2026-11-20 to 2026-11-30', { conversationId: 'table-followup-test' }, caller);
    assert.equal(auditTurn1.structuredData?.table?.rows?.length, 2);
    assert.equal(auditTableCalls, 1);

    const auditTurn2 = await processUserMessage('give me values of old and new from above', { conversationId: 'table-followup-test' }, caller);
    assert.equal(auditTableCalls, 1);
    assert.equal(insightCalls.length, insightCallsBeforeTable);
    assert.match(auditTurn2.message, /ROANOKE/);
    assert.match(auditTurn2.message, /Ace Steel Inc\./);
    assert.deepEqual(auditTurn2.structuredData?.table?.columns, ['Attribute', 'Old', 'New']);
    assert.equal(auditTurn2.structuredData?.table?.rows?.length, 2);

    process.env.LLM_EGRESS_MODE = 'DISABLED';
    const auditTurn3 = await processUserMessage('What are the attributes for it?', { conversationId: 'table-followup-test' }, caller);
    assert.equal(auditTableCalls, 1);
    assert.match(auditTurn3.message, /Showing 2 row\(s\)/);
    assert.deepEqual(auditTurn3.structuredData?.table?.columns, ['Attribute']);
    assert.deepEqual(auditTurn3.structuredData?.table?.rows?.map((r: any) => r.attribute), ['Supplier Site', 'Supplier']);
    process.env.LLM_EGRESS_MODE = 'APPROVED';
    console.log('Ask VEYRA lookup fallback and audit date follow-up passed.');
  } finally {
    axios.post = oldPost;
    config.togetherApiKey = oldKey;
    if (oldMode === undefined) delete process.env.LLM_EGRESS_MODE; else process.env.LLM_EGRESS_MODE = oldMode;
    TOOL_DESCRIPTORS.CONTROL_DETAILS.handler = oldControl;
    TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = oldAudit;
    TOOL_DESCRIPTORS.GET_USER.handler = oldUser;
    TOOL_DESCRIPTORS.LIST_USERS.handler = oldListUsers;
    TOOL_DESCRIPTORS.SECURITY_STATISTICS.handler = oldStats;
    TOOL_DESCRIPTORS.LIST_ROLES.handler = oldRoles;
    TOOL_DESCRIPTORS.CONTROLS_LIST.handler = oldControls;
    TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler = oldInsight;
    TOOL_DESCRIPTORS.PRIVILEGES_BY_USER.handler = oldUserPrivileges;
    TOOL_DESCRIPTORS.ROLES_BY_PRIVILEGE.handler = oldRolesByPrivilege;
    auditCountSyncService.getYesterdayCountsSummary = oldAuditSummary;
    userRoleRawDbService.getRawUser = oldRawUser;
    userRoleRawDbService.getRolePrivilegeDetails = oldPrivilegeDetails;
    universalDatabaseChatbotService.processQuery = oldUniversal;
    await pool.end();
    if (readOnlyPool && readOnlyPool !== pool) await readOnlyPool.end();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
