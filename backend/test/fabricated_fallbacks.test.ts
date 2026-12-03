/**
 * VEYRA-501: Fabricated Metric & Count Fallback Removal Test Suite
 *
 * Verifies all VEYRA-501 scenarios:
 *   1. Static scan confirms zero fabricated fallback counts remain in backend/src
 *   2. Empty DB tables yield genuine 0 counts + status='success' (never NaN% or canned 907/3066/62374)
 *   3. Small non-default dataset counts (e.g. 5 multi-role of 12 users) pass through intact
 *   4. DB outage (ECONNREFUSED) produces status='unavailable', success=false, structuredData=undefined
 *   5. Invalid / destructive SQL is rejected cleanly by sqlValidatorService
 *   6. LLM provider outage falls back to deterministic result without fabricating numbers
 *   7. Real ToolExecutionResult preserves stale status when flagged
 *
 * Usage:
 *   npm --prefix backend run test:no-fabricated-fallbacks
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';

import { TOOLS_REGISTRY, classifyFailureStatus } from '../src/tools/index.js';
import { processUserMessage } from '../src/ai/orchestrator.js';
import { buildStructuredResponse } from '../src/ai/responseComposer.js';
import { config } from '../src/config.js';
import { oracleService } from '../src/services/oracleService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { controlRawDbService } from '../src/services/controlRawDbService.js';
import { sqlValidatorService } from '../src/services/sqlValidatorService.js';
import { schemaDiscoveryService } from '../src/services/schemaDiscoveryService.js';

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(p));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

async function runTests() {
  console.log('\n============================================================================');
  console.log('  VEYRA-501: Fabricated Fallback Removal & Status Verification Suite');
  console.log('============================================================================\n');

  const repoRoot = path.resolve(process.cwd(), '..');

  // 1. Static literal scan across backend/src (excluding mockData.ts)
  {
    const forbiddenLiterals = /\b(62374|62183|62191|3066|3058|4713|4004|33204|4231|2054|907|465|6938|AMY\.MARLIN|CURTIS\.FEITTY)\b/;
    const hits: string[] = [];
    for (const file of walkTs(path.join(repoRoot, 'backend', 'src'))) {
      if (file.endsWith('mockData.ts')) continue;
      const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        const t = line.trim();
        if (t.startsWith('//') || t.startsWith('*')) return;
        if (forbiddenLiterals.test(line)) {
          hits.push(`${rel}:${idx + 1}: ${t}`);
        }
      });
    }
    assert.deepEqual(hits, [], `Found forbidden fabricated fallback literals in backend/src:\n${hits.join('\n')}`);
    console.log('  [PASS] 1. Static source scan: 0 fabricated fallback literals in backend/src');
  }

  const saved = {
    getStats: userRoleRawDbService.getSecurityStatistics,
    getRawUsers: userRoleRawDbService.getRawUsers,
    getSummary: controlRawDbService.getAllControlIncidentsSummary,
    getControls: controlRawDbService.getAllRawControls,
    getCachedCounts: (oracleService as any).getCachedCounts,
    getModeInfo: oracleService.getModeInfo,
    getRecordedAuditTrend: (oracleService as any).getRecordedAuditTrend,
    togetherKey: (config as any).togetherApiKey,
    groqKey: (config as any).groqApiKey,
    discoverSchema: schemaDiscoveryService.discoverSchema,
    axiosPost: axios.post
  };

  try {
    (config as any).togetherApiKey = '';
    (config as any).groqApiKey = '';
    oracleService.getModeInfo = (() => ({ mode: 'ORACLE_FUSION', dataSource: 'PostgreSQL Authoritative Repository' })) as any;
    (oracleService as any).getRecordedAuditTrend = () => [];

    // 2. Empty DB tables -> genuine zero counts (status='success', no NaN%, no fabricated fallbacks)
    {
      (userRoleRawDbService as any).getSecurityStatistics = async () => ({
        totalUsers: 0,
        activeUsers: 0,
        inactiveUsers: 0,
        multipleRoleUsers: 0,
        usersWithoutRoles: 0,
        singleRoleUsers: 0,
        securityAdmins: 0,
        totalRoles: 0,
        dutyRoles: 0,
        jobRoles: 0,
        abstractRoles: 0,
        dataRoles: 0,
        grcRoles: 0,
        otherRoles: 0,
        rolesWithoutUsers: 0,
        rolesWithUsers: 0,
        totalAuditEvents: 0
      });
      (userRoleRawDbService as any).getRawUsers = async () => ({ users: [], totalCount: 0 });
      (controlRawDbService as any).getAllControlIncidentsSummary = async () => [];
      (controlRawDbService as any).getAllRawControls = async () => [];
      (oracleService as any).getCachedCounts = () => null;

      const statRes = await TOOLS_REGISTRY.SECURITY_STATISTICS({});
      assert.equal(statRes.success, true);
      assert.equal(statRes.status, 'success');
      assert.equal(statRes.data.totalUsers, 0);
      assert.equal(statRes.data.multipleRoleUsersCount, 0);
      assert.equal(statRes.data.totalRoles, 0);
      assert.equal(statRes.data.dutyRolesCount, 0);
      assert.equal(statRes.data.totalControls, 0);
      assert.equal(statRes.data.totalIncidents, 0);
      assert.equal(statRes.data.auditEventsCount, 0);
      assert.deepEqual(statRes.data.highRiskIdentities, []);

      const chatZero = await processUserMessage('How many users have multiple roles assigned to them?');
      assert.equal(chatZero.toolResult?.success, true);
      assert.equal(chatZero.toolResult?.status, 'success');
      assert.equal(chatZero.toolResult?.data?.multipleRoleUsersCount, 0);
      assert.ok(chatZero.message.includes('**0**'), 'Expected genuine zero count in message');
      assert.ok(!chatZero.message.includes('NaN'), 'Message must not contain NaN% on zero denominator');
      assert.ok(!chatZero.message.includes('907'), 'Message must not contain fabricated 907');

      const composedZero = buildStructuredResponse('SECURITY_STATISTICS', { targetMetric: 'MULTIPLE_ROLE_USERS' }, statRes);
      assert.equal(composedZero?.metadata?.totalCount, 0);
      assert.ok(String(composedZero?.title || '').includes('0') && !String(composedZero?.title || '').includes('907'));
      console.log('  [PASS] 2. Empty DB returns genuine zeroes & status="success" without NaN or fallbacks');
    }

    // 3. DB outage -> status='unavailable', success=false, no canned success response
    {
      (userRoleRawDbService as any).getSecurityStatistics = async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
      };
      (controlRawDbService as any).getAllControlIncidentsSummary = async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
      };

      const outageRes = await TOOLS_REGISTRY.SECURITY_STATISTICS({});
      assert.equal(outageRes.success, false);
      assert.equal(outageRes.status, 'unavailable');
      assert.equal(outageRes.data, undefined);
      assert.ok(String(outageRes.error || '').includes('ECONNREFUSED'));

      const chatOutage = await processUserMessage('How many users have multiple roles assigned to them?');
      assert.equal(chatOutage.toolResult?.success, false);
      assert.equal(chatOutage.toolResult?.status, 'unavailable');
      assert.equal(chatOutage.structuredData, undefined);
      assert.ok(!chatOutage.message.includes('907'), 'DB outage response must never cite 907');
      assert.ok(/unavailable|unreachable/i.test(chatOutage.message));
      console.log('  [PASS] 3. DB outage returns status="unavailable" & success=false without canned counts');
    }

    // 4. Small authoritative dataset (not >=3000 / >100) preserved identically across tool + chat + composer
    {
      (userRoleRawDbService as any).getSecurityStatistics = async () => ({
        totalUsers: 12,
        activeUsers: 9,
        inactiveUsers: 3,
        multipleRoleUsers: 5,
        usersWithoutRoles: 3,
        singleRoleUsers: 4,
        securityAdmins: 2,
        totalRoles: 11,
        dutyRoles: 4,
        jobRoles: 3,
        abstractRoles: 2,
        dataRoles: 1,
        grcRoles: 1,
        otherRoles: 0,
        rolesWithoutUsers: 6,
        rolesWithUsers: 5,
        totalAuditEvents: 2
      });
      (controlRawDbService as any).getAllControlIncidentsSummary = async () => [
        { control_id: '91001', total_incidents: 4, assigned_incidents: 3, accepted_incidents: 1, remediate_incidents: 0, resolved_incidents: 0 }
      ];
      (controlRawDbService as any).getAllRawControls = async () => [
        { Id: '91001', Type: 173, Status: 'Active' }
      ];

      const smallChat = await processUserMessage('How many users have multiple roles assigned to them?');
      assert.equal(smallChat.toolResult?.success, true);
      assert.equal(smallChat.toolResult?.data?.multipleRoleUsersCount, 5);
      assert.equal(smallChat.toolResult?.data?.totalUsers, 12);
      assert.ok(/\b5\b/.test(smallChat.message) && /\b12\b/.test(smallChat.message));
      assert.ok(!/\b907\b|\b3,066\b/.test(smallChat.message));
      console.log('  [PASS] 4. Small population counts (5 of 12 users) preserved end-to-end');
    }

    // 5. Invalid / destructive SQL rejected cleanly
    {
      (schemaDiscoveryService as any).discoverSchema = async () => ({
        discoveredAt: new Date().toISOString(),
        tables: {
          oracle_raw_users: { tableName: 'oracle_raw_users', tableSchema: 'public', tableType: 'BASE TABLE', columns: {}, primaryKeys: [], foreignKeys: [], indexes: [], estimatedRowCount: 0 }
        }
      });

      const dropRes = await sqlValidatorService.validateAndSanitizeSql('DROP TABLE oracle_raw_users;');
      assert.equal(dropRes.isValid, false);

      const unknownTblRes = await sqlValidatorService.validateAndSanitizeSql('SELECT * FROM oracle_control_incidents_summary;');
      assert.equal(unknownTblRes.isValid, false);

      const stackedRes = await sqlValidatorService.validateAndSanitizeSql('SELECT count(*) FROM oracle_raw_users; SELECT * FROM oracle_raw_users;');
      assert.equal(stackedRes.isValid, false);
      console.log('  [PASS] 5. Invalid/destructive/unknown SQL rejected by sqlValidatorService');
    }

    // 6. LLM provider outage fallback does not invent counts for deterministic tools
    {
      (config as any).groqApiKey = 'mock-expired-key';
      (axios as any).post = async () => {
        const err: any = new Error('timeout of 25000ms exceeded');
        err.code = 'ECONNABORTED';
        throw err;
      };
      const llmFailChat = await processUserMessage('Why does user population have 5 multiple role users? Explain risk impact');
      assert.equal(llmFailChat.toolResult?.success, true);
      assert.ok(llmFailChat.message.length > 0);
      assert.ok(!/\b907\b|\b3,066\b|\b62,374\b/.test(llmFailChat.message));
      console.log('  [PASS] 6. LLM provider outage falls back deterministically without invented counts');
    }

    // 7. Failure/stale status taxonomy helper check
    {
      assert.equal(classifyFailureStatus('connect ECONNREFUSED 127.0.0.1:5433'), 'unavailable');
      assert.equal(classifyFailureStatus('Oracle snapshot stale (>24h)'), 'stale');
      assert.equal(classifyFailureStatus('Access denied for user'), 'denied');
      assert.equal(classifyFailureStatus('Unsupported operation'), 'unsupported');
      assert.equal(classifyFailureStatus('Unexpected null row'), 'failed');
      console.log('  [PASS] 7. ToolResultStatus taxonomy verified (unavailable/stale/denied/unsupported/failed)');
    }

    console.log('\nVEYRA-501 fabricated fallback removal & status tests PASSED.\n');
  } finally {
    userRoleRawDbService.getSecurityStatistics = saved.getStats;
    userRoleRawDbService.getRawUsers = saved.getRawUsers;
    controlRawDbService.getAllControlIncidentsSummary = saved.getSummary;
    controlRawDbService.getAllRawControls = saved.getControls;
    (oracleService as any).getCachedCounts = saved.getCachedCounts;
    oracleService.getModeInfo = saved.getModeInfo;
    (oracleService as any).getRecordedAuditTrend = saved.getRecordedAuditTrend;
    (config as any).togetherApiKey = saved.togetherKey;
    (config as any).groqApiKey = saved.groqKey;
    schemaDiscoveryService.discoverSchema = saved.discoverSchema;
    (axios as any).post = saved.axiosPost;
  }
}

runTests().catch((err) => {
  console.error('VEYRA-501 test suite failed:', err);
  process.exit(1);
});
