import assert from 'node:assert/strict';
import { oracleService } from '../dist/services/oracleService.js';
import { userRoleRawDbService } from '../dist/services/userRoleRawDbService.js';
import { getCertifierWorksheetTool, getAuditHistoryTool } from '../dist/tools/index.js';
import { auditCountSyncService, AuditCountsIncompleteError } from '../dist/services/auditCountSyncService.js';
import { processUserMessage, fallbackNLU, isAuditDateFollowUp, replaceAuditDate, isListFollowUpRequest } from '../dist/ai/orchestrator.js';
import { TOOL_DESCRIPTORS } from '../dist/tools/dispatcher.js';
import { dispatchTool } from '../dist/tools/dispatcher.js';
import { securityInsightTool } from '../dist/tools/insightTool.js';

const saved = { certs: oracleService.getAccessCertifications, worksheet: oracleService.getAccessCertificationDetails, user: userRoleRawDbService.getRawUser, audit: TOOL_DESCRIPTORS.AUDIT_HISTORY.handler, insight: TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler, usersByRole: TOOL_DESCRIPTORS.USERS_BY_ROLE.handler, incidentsList: TOOL_DESCRIPTORS.INCIDENTS_LIST.handler, auditHistory: oracleService.getAuditHistory, ranking: auditCountSyncService.getProductRanking, startRanking: auditCountSyncService.startRankingSync, progress: auditCountSyncService.getRankingProgress };
const caller = { userId: 'test', email: 'test@example.com', role: 'AUDIT_MANAGER', permissions: ['ASK_VEYRA'] };
try {
  for (const phrase of ['is involved', 'was involved', 'involved']) {
    const parsed = fallbackNLU(`Give me the list of audit records where the user Usha Elangovan ${phrase}, for product AI and business object AI Agents V2, for the last 30 days`);
    assert.equal(parsed.intent, 'AUDIT_HISTORY');
    assert.equal(parsed.parameters.username, 'usha elangovan');
    assert.equal(parsed.parameters.product, 'AI');
    assert.equal(parsed.parameters.businessObjectType, 'AI Agents V2');
  }
  oracleService.getAccessCertifications = async () => ({ success: true, data: [{ certificationId: '123', certificationName: 'Example Certification', managerName: 'karthika.claaps', certifierName: 'karthika.claaps' }, { certificationId: '124', certificationName: 'Another Certification', managerName: 'other.manager', certifierName: 'other.certifier' }, { certificationId: '2', certificationName: 'FY26_QTR3_CLAAPS IT Security Manager Certification', managerName: 'fy26.manager', certifierName: 'fy26.certifier' }, { certificationId: '1', certificationName: 'FY26_QTR3_ Claaps Advanced Access control Certification', managerName: 'claaps.manager', certifierName: 'Test1.Claaps' }] });
  oracleService.getAccessCertificationDetails = async id => id === '124'
    ? { success: false, message: 'Worksheet unavailable' }
    : id === '2'
    ? ({ success: true, data: [{ userName: 'alice', roleName: 'Role X', 'User Manager Name': 'fy26.manager', 'Certifier Name': 'fy26.certifier' }, { userName: 'bob', roleName: 'Role Y', 'User Manager Name': 'fy26.manager', 'Certifier Name': 'fy26.certifier' }] })
    : id === '1'
    ? ({ success: true, data: [{ userName: 'u1', roleName: 'Role 1', userBusinessUnit: 'US1 Business Unit' }, { userName: 'u2', roleName: 'Role 2', userBusinessUnit: 'US1 Business Unit' }] })
    : ({ success: true, data: [
    { userName: 'karthika.claaps', roleName: 'Role A', 'User Manager Name': 'karthika.claaps', 'Certifier Name': 'karthika.claaps' },
    { userName: 'other', roleName: 'role a', 'User Manager Name': 'someone', 'Certifier Name': 'someone' },
    { userName: 'other', roleName: 'Role B', 'User Manager Name': 'someone', 'Certifier Name': 'someone' },
  ] });
  userRoleRawDbService.getRawUser = async name => ({ userName: name });
  const roles = await getCertifierWorksheetTool({ certificationId: '123', aggregate: 'users-roles' });
  assert.equal(roles.data.roleCount, 2);
  assert.deepEqual(roles.data.roles, ['Role A', 'Role B']);
  const related = await getCertifierWorksheetTool({ username: 'karthika.claaps', personRelationships: true });
  assert.deepEqual(related.data.relationships.map(x => x.relationship), ['User being reviewed', 'Manager', 'Certifier']);
  const check = await getCertifierWorksheetTool({ username: 'karthika.claaps', certifierCheck: true });
  assert.equal(check.data.isCertifier, true);
  assert.equal(related.data.relationships.length, 3, 'Header and worksheet matches should not be duplicated');
  const headerOnly = await getCertifierWorksheetTool({ username: 'other.manager', personRelationships: true });
  assert.deepEqual(headerOnly.data.relationships, [{ certification: 'Another Certification', relationship: 'Manager' }]);
  assert.equal(headerOnly.data.worksheetComplete, false);
  const userCount = await processUserMessage('what is the user count of Example Certification?', undefined, caller);
  assert.match(userCount.message, /2 distinct user/);
  const certBu = await processUserMessage('for FY26_QTR3_ Claaps Advanced Access control Certification give me the business unit?', undefined, caller);
  assert.match(certBu.message, /US1 Business Unit/);
  assert.equal(certBu.structuredData.table, undefined);
  const certCountSession = { conversationId: 'cert-user-count-list' };
  const thisCertCount = await processUserMessage('What is the user count of this FY26_QTR3_CLAAPS IT Security Manager Certification?', certCountSession, caller);
  assert.match(thisCertCount.message, /2 distinct user/);
  const howManyCertCount = await processUserMessage('how many user are in FY26_QTR3_CLAAPS IT Security Manager Certification?', certCountSession, caller);
  assert.match(howManyCertCount.message, /2 distinct user/);
  for (const followUp of ['show them', 'list all those users in a table', 'who are they?']) {
    const listedUsers = await processUserMessage(followUp, certCountSession, caller);
    assert.deepEqual(listedUsers.structuredData.table.columns, ['User']);
    assert.deepEqual(listedUsers.structuredData.table.rows.map(r => r.user), ['alice', 'bob']);
  }
  assert.equal(isListFollowUpRequest('list all users'), false);
  TOOL_DESCRIPTORS.USERS_BY_ROLE.handler = async p => ({ tool: 'getUsersByRole', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { totalMatching: 507, users: Array.from({ length: 507 }, (_, i) => ({ userName: `u${i}`, displayName: `User ${i}`, active: true })) } });
  const allMembers = await dispatchTool({ toolId: 'USERS_BY_ROLE', params: { roleName: 'IT Security Manager' }, caller });
  assert.equal(allMembers.data.users.length, 507);
  const compactRoleUsers = await processUserMessage('Display the users who are having IT Security manager role?', undefined, caller);
  assert.deepEqual(compactRoleUsers.structuredData.table.columns, ['Display Name', 'Username', 'Status', 'Actions']);
  const deptRiskRoleUsers = await processUserMessage('Display the users who are having IT Security manager role with department and risk level', undefined, caller);
  assert.deepEqual(deptRiskRoleUsers.structuredData.table.columns, ['Display Name', 'Username', 'Status', 'Risk Level', 'Department', 'Actions']);
  let lastIncidentParams;
  TOOL_DESCRIPTORS.INCIDENTS_LIST.handler = async p => {
    lastIncidentParams = p;
    return {
      tool: 'listIncidents', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(),
      data: {
        scopeLabel: 'control 11025 (Item Costing and Pick Release Goods)',
        controlType: 'ACCESS',
        isTransactionControl: false,
        totalMatching: 1,
        authoritativeTotal: 8,
        returned: 1,
        incidents: [{ incident: '11025:1', control: '11025', user: 'Demouser1', info: 'Conflicting access to Item Costing and Pick Release Goods', status: 'Assigned', state: 'OPEN', priority: '1' }]
      }
    };
  };
  const incidentInfoRes = await processUserMessage('Display the incident information of Demouser1 in Item Costing and Pick Release Goods control?', undefined, caller);
  assert.equal(String(lastIncidentParams.username || '').toLowerCase(), 'demouser1');
  assert.deepEqual(incidentInfoRes.structuredData.table.columns, ['Incident', 'User', 'Incident Information', 'Control', 'Status']);
  assert.equal(incidentInfoRes.structuredData.table.rows[0].incidentInformation, 'Conflicting access to Item Costing and Pick Release Goods');
  oracleService.getAuditHistory = async () => ({ success: true, logs: Array.from({ length: 1635 }, (_, i) => ({ id: `event-${i}`, eventType: 'RoleMembershipAdd', description: 'test' })), totalRecords: 1635 });
  const securityChanges = await securityInsightTool({ insight: 'SECURITY_CHANGES' });
  assert.equal(securityChanges.data.total, 1635);
  assert.equal(securityChanges.data.table.rows.length, 1635);
  oracleService.getAccessCertificationDetails = async () => ({ success: false, message: 'Oracle unavailable' });
  const failedWorksheet = await getCertifierWorksheetTool({ certificationId: '456', aggregate: 'users-roles' });
  assert.equal(failedWorksheet.success, false);
  assert.match(failedWorksheet.error, /Oracle unavailable/);
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = async p => ({ tool: 'getAuditHistory', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { items: [{ product: 'AI', count: 4 }, { product: 'SCM', count: 2 }] } });
  const ranking = await processUserMessage('What are the top 10 products having highest audit events recorded on 16-12-26?', undefined, caller);
  assert.equal(ranking.parameters.expectedAuditDate, '2026-12-16');
  assert.equal(ranking.structuredData.table.rows[0].product, 'AI');
  const certifierAnswer = await processUserMessage('Is karthika.claaps assigned as a certifier?', undefined, caller);
  assert.equal(certifierAnswer.message, 'Yes.');
  const involvement = await processUserMessage('List all access certification campaigns associated with karthika.claaps.', undefined, caller);
  assert.equal(involvement.structuredData.table.rows.length, 3);
  TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler = async p => ({ tool: 'securityInsight', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { roles: [{ roleName: 'AI Agent', roleCode: 'ORA_AI_AGENT', origin: 'Oracle-delivered' }] } });
  const origin = await processUserMessage('"Are AI agent roles custom roles or delivered by Oracle?"', undefined, caller);
  assert.equal(origin.parameters.insight, 'ROLE_ORIGIN_SEARCH');
  assert.equal(origin.parameters.roleSearch, 'AI agent');
  let collectedDate;
  auditCountSyncService.getProductRanking = async date => { throw new AuditCountsIncompleteError(date, 10, 10); };
  auditCountSyncService.startRankingSync = (_service, date) => { collectedDate = date; return { started: true, pending: true, status: 'Collecting' }; };
  auditCountSyncService.getRankingProgress = () => ({ pending: true, completed: 3, total: 10 });
  const pending = await getAuditHistoryTool({ rankProducts: true, expectedAuditDate: '2026-12-16' });
  assert.equal(pending.success, true);
  assert.equal(pending.data.rankingPending, true);
  assert.equal(collectedDate, '2026-12-16');
  const progress = await getAuditHistoryTool({ rankProducts: true, expectedAuditDate: '2026-12-16', rankingPollOnly: true });
  assert.equal(progress.data.completed, 3);
  auditCountSyncService.getRankingProgress = () => ({ pending: false, completed: 0, total: 0 });
  const interrupted = await getAuditHistoryTool({ rankProducts: true, expectedAuditDate: '2026-12-16', rankingPollOnly: true });
  assert.equal(interrupted.success, false);
  assert.match(interrupted.error, /ended or was interrupted/);
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = async p => ({ tool: 'getAuditHistory', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { rankingPending: true, completed: 3, total: 10 } });
  const pendingAnswer = await processUserMessage('What are the top 10 products having highest audit events recorded on 16-12-26?', { auditRankingPoll: true }, caller);
  assert.equal(pendingAnswer.structuredData.pending.type, 'auditRanking');
  assert.equal(pendingAnswer.parameters.rankingPollOnly, true);
  assert.match(pendingAnswer.message, /3 of 10/);
  process.env.LLM_EGRESS_MODE = 'DISABLED';
  let auditParams;
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = async p => {
    auditParams = p;
    return { tool: 'getAuditHistory', success: false, status: 'unavailable', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), error: 'Test audit source unavailable' };
  };
  await processUserMessage('Give me the list of audit records where the user Usha Elangovan is involved, for product AI and business object AI Agents V2, for the last 30 days', undefined, caller);
  assert.equal(auditParams.username, 'usha elangovan');
  assert.equal(auditParams.product, 'AI');
  assert.equal(auditParams.businessObjectType, 'AI Agents V2');
  const conversation = { conversationId: 'audit-then-roles' };
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = async p => ({ tool: 'getAuditHistory', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { productDisplayName: 'AI', businessObjectDisplayName: 'AI Agents V2', totalRecords: 1, totalMatching: 1, logs: [{ date: '2026-12-10', user: 'Usha Elangovan', event: 'Update', object: 'AI Agents V2', description: 'audit record' }] } });
  await processUserMessage('Give me the list of audit records where the user Usha Elangovan is involved, for product AI and business object AI Agents V2, for the last 30 days', conversation, caller);
  TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler = async p => ({ tool: 'securityInsight', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { total: 5, roles: [], groups: [{ module: 'CRM', count: 3 }, { module: 'SCM', count: 2 }] } });
  const modules = await processUserMessage('List all modules with their respective duty role counts in descending order', conversation, caller);
  assert.equal(modules.parameters.insight, 'DUTY_ROLES_BY_MODULE');
  assert.deepEqual(modules.structuredData.table.columns, ['Module', 'Count']);
  assert.equal(modules.structuredData.table.rows[0].module, 'CRM');
  const misspelledModules = await processUserMessage('display the duty role count for eaach oracle fusion module?', conversation, caller);
  assert.equal(misspelledModules.parameters.insight, 'DUTY_ROLES_BY_MODULE');
  assert.deepEqual(misspelledModules.structuredData.table.columns, ['Module', 'Count']);
  assert.equal(isAuditDateFollowUp('from 18-11-26 to 18-12-26'), true);
  assert.equal(replaceAuditDate('show AI audit yesterday', 'from 18-11-26 to 18-12-26'), 'show AI audit from 18-11-26 to 18-12-26');
  const auditConversation = { conversationId: 'audit-date-follow-up' };
  let lastAuditParams;
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = async p => { lastAuditParams = p; return { tool: 'getAuditHistory', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data: { productDisplayName: 'AI', businessObjectDisplayName: 'AI Agents V2', totalRecords: 0, logs: [] } }; };
  await processUserMessage('what are the changes made in product AI of business object AI AGENTS V2 yesterday', auditConversation, caller);
  assert.equal(lastAuditParams.username, undefined);
  assert.equal(lastAuditParams.userId, undefined);
  assert.equal(lastAuditParams.changedBy, undefined);
  const historyConversation = { conversationId: 'control-status-history' };
  const statusClarification = await processUserMessage('What are all the possible statuses available for control 4079: Sensitive Human Resource Privileges? Provide the count of records under each status.', undefined, caller);
  assert.equal(statusClarification.intent, 'CONTROL_STATUS_CLARIFICATION');
  assert.match(statusClarification.message, /incidents in each status/);
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = async p => {
    lastAuditParams = p;
    const data = p.fromDate ? { allLogs: [{ date: '2026-12-10', user: 'reviewer', event: 'Update', attribute: 'Status', old: 'Active', new: 'Inactive' }], totalRows: 1 }
      : { clarificationRequired: true };
    return { tool: 'getAuditHistory', success: true, status: 'success', parameters: p, dataSource: 'test', timestamp: new Date().toISOString(), data };
  };
  const historyPrompt = await processUserMessage('Display the complete status history of control 4079: Sensitive Human Resource Privileges', historyConversation, caller);
  assert.equal(lastAuditParams.product, 'Risks and Controls');
  assert.equal(lastAuditParams.businessObjectType, 'Advanced Controls');
  assert.match(historyPrompt.message, /date range/);
  const historyRows = await processUserMessage('from 18-11-26 to 18-12-26', historyConversation, caller);
  assert.equal(lastAuditParams.entity, '4079');
  assert.equal(lastAuditParams.attribute, 'status');
  assert.equal(lastAuditParams.fromDate, '2026-11-18');
  assert.equal(historyRows.structuredData.table.rows[0].new, 'Inactive');
  await processUserMessage('from 18-11-26 to 18-12-26', auditConversation, caller);
  assert.equal(lastAuditParams.product, 'AI');
  assert.equal(lastAuditParams.businessObjectType, 'AI Agents V2');
  assert.equal(lastAuditParams.fromDate, '2026-11-18');
  assert.equal(lastAuditParams.toDate, '2026-12-18');
  assert.equal(lastAuditParams.username, undefined);
  assert.equal(lastAuditParams.userId, undefined);
  assert.equal(lastAuditParams.changedBy, undefined);
  console.log('Requested answer tests passed');
} finally {
  oracleService.getAccessCertifications = saved.certs;
  oracleService.getAccessCertificationDetails = saved.worksheet;
  userRoleRawDbService.getRawUser = saved.user;
  TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = saved.audit;
  TOOL_DESCRIPTORS.SECURITY_INSIGHT.handler = saved.insight;
  TOOL_DESCRIPTORS.USERS_BY_ROLE.handler = saved.usersByRole;
  TOOL_DESCRIPTORS.INCIDENTS_LIST.handler = saved.incidentsList;
  oracleService.getAuditHistory = saved.auditHistory;
  auditCountSyncService.getProductRanking = saved.ranking;
  auditCountSyncService.startRankingSync = saved.startRanking;
  auditCountSyncService.getRankingProgress = saved.progress;
}
process.exit(0);
