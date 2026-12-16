import assert from 'node:assert/strict';
import axios from 'axios';
import { config } from '../src/config.js';
import { processUserMessage, isAuditDateFollowUp } from '../src/ai/orchestrator.js';
import { TOOL_DESCRIPTORS } from '../src/tools/dispatcher.js';
import { universalDatabaseChatbotService } from '../src/services/universalDatabaseChatbotService.js';
import { pool, readOnlyPool } from '../src/db.js';

async function main() {
  const oldPost = axios.post;
  const oldKey = config.togetherApiKey;
  const oldMode = process.env.LLM_EGRESS_MODE;
  const oldControl = TOOL_DESCRIPTORS.CONTROL_DETAILS.handler;
  const oldAudit = TOOL_DESCRIPTORS.AUDIT_HISTORY.handler;
  const oldUniversal = universalDatabaseChatbotService.processQuery;
  const caller = { userId: 'test', sessionId: 'audit-date-test', role: 'ADMIN', permissions: ['ASK_VEYRA'] };
  const auditCalls: any[] = [];
  let universalCalls = 0;
  let rewriteCalls = 0;
  const rewriteInputs: string[] = [];
  try {
    config.togetherApiKey = 'test-key';
    process.env.LLM_EGRESS_MODE = 'APPROVED';
    axios.post = (async (_url: any, body: any) => {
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
    assert.equal(rewriteCalls, 2);
    assert.match(rewriteInputs[0], /Question: made up control/);
    assert.match(rewriteInputs[0], /Answer:/);
    for (let index = 0; index < 12; index++) {
      await processUserMessage(`unique missing control number ${index}`, { conversationId: 'bounded-memory' }, caller);
    }
    const bounded = rewriteInputs[rewriteInputs.length - 1];
    assert.doesNotMatch(bounded, /Question: unique missing control number 0(?:\n|$)/);
    assert.match(bounded, /Question: unique missing control number 1(?:\n|$)/);
    assert.match(bounded, /Question: unique missing control number 10(?:\n|$)/);
    assert.doesNotMatch(bounded, /made up control/);
    const callsBeforeDenied = universalCalls;
    await processUserMessage('made up control', {}, { ...caller, role: 'AUDIT_SUPERVISOR', sessionId: 'denied-test' });
    assert.equal(universalCalls, callsBeforeDenied);
    console.log('Ask VEYRA lookup fallback and audit date follow-up passed.');
  } finally {
    axios.post = oldPost;
    config.togetherApiKey = oldKey;
    if (oldMode === undefined) delete process.env.LLM_EGRESS_MODE; else process.env.LLM_EGRESS_MODE = oldMode;
    TOOL_DESCRIPTORS.CONTROL_DETAILS.handler = oldControl;
    TOOL_DESCRIPTORS.AUDIT_HISTORY.handler = oldAudit;
    universalDatabaseChatbotService.processQuery = oldUniversal;
    await pool.end();
    if (readOnlyPool && readOnlyPool !== pool) await readOnlyPool.end();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
