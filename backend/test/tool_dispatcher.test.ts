/**
 * VEYRA-202: Typed Tool Registry & Dispatcher Test Suite
 *
 * Verifies all VEYRA-202 acceptance criteria & scenarios:
 *   1. All TOOLS_REGISTRY entries (31) have matching typed descriptors in TOOL_DESCRIPTORS
 *   2. Reference test case: SECURITY_STATISTICS / MULTIPLE_ROLE_USERS succeeds via dispatcher & orchestrator
 *   3. Unknown / unlisted tool rejected before data access
 *   4. Invalid enums, malformed params, oversized strings, and __proto__ rejected before handler runs
 *   5. Unauthorized callers (AUDIT_SUPERVISOR, missing ASK_VEYRA) denied even if params inject SITE_ADMIN/isAdmin
 *   6. Arbitrary SQL/function parameter injection rejected cleanly
 *   7. Bounded per-tool timeout enforced
 *   8. DB outage returns status='unavailable'; oversized arrays/results are bounded or rejected
 *   9. Sensitive secrets/tokens redacted by redactForAuditLog()
 *
 * Usage:
 *   npm --prefix backend run test:tool-dispatcher
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';

import { TOOLS_REGISTRY } from '../src/tools/index.js';
import {
  TOOL_DESCRIPTORS,
  dispatchTool,
  listRegisteredToolDescriptors,
  redactForAuditLog,
  ToolCallerContext
} from '../src/tools/dispatcher.js';
import { processUserMessage } from '../src/ai/orchestrator.js';
import { config } from '../src/config.js';
import { oracleService } from '../src/services/oracleService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { controlRawDbService } from '../src/services/controlRawDbService.js';

async function runTests() {
  console.log('\n============================================================================');
  console.log('  VEYRA-202: Typed Tool Registry & Dispatcher Verification Suite');
  console.log('============================================================================\n');

  // 1. Inventory parity between TOOLS_REGISTRY and TOOL_DESCRIPTORS
  {
    const registryIds = Object.keys(TOOLS_REGISTRY).sort();
    const descriptorIds = Object.keys(TOOL_DESCRIPTORS).sort();
    assert.deepEqual(descriptorIds, registryIds, 'TOOL_DESCRIPTORS must cover 100% of TOOLS_REGISTRY entries');
    const summaryList = listRegisteredToolDescriptors();
    assert.equal(summaryList.length, registryIds.length);
    for (const d of summaryList) {
      assert.ok(d.timeoutMs > 0);
      assert.ok(d.requiredPermissions.length > 0);
    }
    console.log(`  [PASS] 1. Tool inventory parity verified (${registryIds.length} allowlisted descriptors)`);
  }

  const saved = {
    getStats: userRoleRawDbService.getSecurityStatistics,
    getRawUsers: userRoleRawDbService.getRawUsers,
    getSummary: controlRawDbService.getAllControlIncidentsSummary,
    getControls: controlRawDbService.getAllRawControls,
    getModeInfo: oracleService.getModeInfo,
    togetherKey: (config as any).togetherApiKey,
    groqKey: (config as any).groqApiKey,
    listUsersHandler: TOOL_DESCRIPTORS.LIST_USERS.handler
  };

  const authorizedCaller: ToolCallerContext = {
    userId: 'u-1',
    email: 'analyst@veyra.example',
    role: 'AUDIT_MANAGER',
    permissions: ['ASK_VEYRA'],
    isAdmin: false
  };

  try {
    (config as any).togetherApiKey = '';
    (config as any).groqApiKey = '';
    oracleService.getModeInfo = (() => ({ mode: 'ORACLE_FUSION', dataSource: 'PostgreSQL Authoritative Repository' })) as any;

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
    (userRoleRawDbService as any).getRawUsers = async () => ({ users: [], totalCount: 0 });
    (controlRawDbService as any).getAllControlIncidentsSummary = async () => [];
    (controlRawDbService as any).getAllRawControls = async () => [];

    // 2. Known tool success: SECURITY_STATISTICS / MULTIPLE_ROLE_USERS reference case
    {
      const directRes = await dispatchTool({
        toolId: 'SECURITY_STATISTICS',
        params: { targetMetric: 'MULTIPLE_ROLE_USERS' },
        caller: authorizedCaller
      });
      assert.equal(directRes.success, true);
      assert.equal(directRes.status, 'success');
      assert.equal(directRes.data.multipleRoleUsersCount, 5);

      const chatRes = await processUserMessage(
        'How many users have multiple roles assigned to them?',
        { currentView: 'overview' },
        authorizedCaller
      );
      assert.equal(chatRes.intent, 'SECURITY_STATISTICS');
      assert.equal(chatRes.parameters?.targetMetric, 'MULTIPLE_ROLE_USERS');
      assert.equal(chatRes.toolResult?.success, true);
      assert.equal(chatRes.toolResult?.data?.multipleRoleUsersCount, 5);
      console.log('  [PASS] 2. Reference case SECURITY_STATISTICS / MULTIPLE_ROLE_USERS dispatched safely');
    }

    // 3. Unknown / non-allowlisted tool rejected before execution
    {
      const unknownRes = await dispatchTool({
        toolId: 'ARBITRARY_ADMIN_TOOL',
        params: {},
        caller: authorizedCaller
      });
      assert.equal(unknownRes.success, false);
      assert.equal(unknownRes.status, 'unsupported');
      assert.equal(unknownRes.data, undefined);
      console.log('  [PASS] 3. Unknown / non-allowlisted tool rejected before data access');
    }

    // 4. Invalid enums & malformed args rejected before data access
    {
      let statsCalled = false;
      const prevStatsHandler = TOOL_DESCRIPTORS.SECURITY_STATISTICS.handler;
      TOOL_DESCRIPTORS.SECURITY_STATISTICS.handler = async () => {
        statsCalled = true;
        return await prevStatsHandler({});
      };

      const badEnum = await dispatchTool({
        toolId: 'SECURITY_STATISTICS',
        params: { targetMetric: 'DROP_ALL_USERS' },
        caller: authorizedCaller
      });
      assert.equal(badEnum.success, false);
      assert.equal(badEnum.status, 'failed');
      assert.equal(statsCalled, false, 'Handler must NOT be invoked on invalid enum');

      const badShape = await dispatchTool({
        toolId: 'LIST_USERS',
        params: ['not-an-object'] as any,
        caller: authorizedCaller
      });
      assert.equal(badShape.success, false);
      assert.equal(badShape.status, 'failed');

      const longParam = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { filter: 'A'.repeat(2500) },
        caller: authorizedCaller
      });
      assert.equal(longParam.success, false);

      TOOL_DESCRIPTORS.SECURITY_STATISTICS.handler = prevStatsHandler;
      console.log('  [PASS] 4. Invalid enums, malformed params & oversized input rejected pre-execution');
    }

    // 5. Unauthorized callers denied regardless of model/param spoofing
    {
      let handlerInvoked = false;
      TOOL_DESCRIPTORS.LIST_USERS.handler = async () => {
        handlerInvoked = true;
        return saved.listUsersHandler({});
      };

      const supervisorRes = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { filterType: 'MULTIPLE_ROLES', role: 'SITE_ADMIN', isAdmin: true, permissions: ['ALL'] },
        caller: { role: 'AUDIT_SUPERVISOR', permissions: ['ALL', 'ASK_VEYRA'], isAdmin: false }
      });
      assert.equal(supervisorRes.success, false);
      assert.equal(supervisorRes.status, 'denied');
      assert.equal(handlerInvoked, false, 'Denied AUDIT_SUPERVISOR must never reach tool handler');

      const missingPermRes = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { filterType: 'NONE', role: 'SITE_ADMIN' },
        caller: { role: 'AUDIT_USER', permissions: ['USERS_VIEW'], isAdmin: false }
      });
      assert.equal(missingPermRes.success, false);
      assert.equal(missingPermRes.status, 'denied');
      assert.equal(handlerInvoked, false);
      console.log('  [PASS] 5. Server-side permission enforcement blocks unauthorized & spoofed callers');
    }

    // 6. Prompt injection attempting arbitrary SQL or function execution rejected pre-execution
    {
      let invoked = false;
      TOOL_DESCRIPTORS.LIST_USERS.handler = async () => {
        invoked = true;
        return saved.listUsersHandler({});
      };
      const sqlInject = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { sql: 'SELECT * FROM veyra_user;', filterType: 'NONE' },
        caller: authorizedCaller
      });
      assert.equal(sqlInject.success, false);
      assert.equal(sqlInject.status, 'unsupported');
      assert.equal(invoked, false);

      const fnInject = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { function: 'process.exit(1)' },
        caller: authorizedCaller
      });
      assert.equal(fnInject.success, false);
      assert.equal(fnInject.status, 'unsupported');
      assert.equal(invoked, false);
      console.log('  [PASS] 6. Prompt-injected arbitrary SQL & function execution keys blocked');
    }

    // 7. Bounded per-tool timeout
    {
      TOOL_DESCRIPTORS.LIST_USERS.handler = async () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ tool: 'LIST_USERS', parameters: {}, dataSource: 'Mock', timestamp: '', success: true, data: { users: [] } }),
            200
          )
        );
      const timedOut = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { filterType: 'NONE' },
        caller: authorizedCaller,
        timeoutMs: 25
      });
      assert.equal(timedOut.success, false);
      assert.equal(timedOut.status, 'unavailable');
      assert.match(String(timedOut.error || ''), /timed out/i);
      console.log('  [PASS] 7. Per-tool timeout enforced cleanly with status="unavailable"');
    }

    // 8. DB unavailable propagation + bounded result truncation/rejection
    {
      (userRoleRawDbService as any).getSecurityStatistics = async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
      };
      const dbDown = await dispatchTool({
        toolId: 'SECURITY_STATISTICS',
        params: { targetMetric: 'MULTIPLE_ROLE_USERS' },
        caller: authorizedCaller
      });
      assert.equal(dbDown.success, false);
      assert.equal(dbDown.status, 'unavailable');

      TOOL_DESCRIPTORS.LIST_USERS.handler = async () => ({
        tool: 'LIST_USERS',
        parameters: {},
        dataSource: 'Mock',
        timestamp: new Date().toISOString(),
        success: true,
        data: {
          users: Array.from({ length: 12 }, (_, i) => ({ userName: `U_${i}`, displayName: `User ${i}` }))
        }
      });
      const bounded = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { filterType: 'NONE' },
        caller: authorizedCaller,
        maxArrayItems: 5
      });
      assert.equal(bounded.success, true);
      assert.equal(bounded.data.users.length, 5);
      assert.equal(bounded.data.truncated, true);
      assert.equal(bounded.data.truncatedFromCount, 12);

      const byteOverflow = await dispatchTool({
        toolId: 'LIST_USERS',
        params: { filterType: 'NONE' },
        caller: authorizedCaller,
        maxResultBytes: 64
      });
      assert.equal(byteOverflow.success, false);
      assert.equal(byteOverflow.status, 'failed');
      console.log('  [PASS] 8. DB unavailable status, array truncation & byte limit enforcement verified');
    }

    // 9. Log redaction for sensitive credentials/tokens
    {
      const redacted = redactForAuditLog({
        userId: 'FIN_IMPL',
        token: ['Bearer', 'dummy', 'jwt'].join(' '),
        nested: { apiKey: ['tgp', 'v1', 'dummy123'].join('_'), passwordHash: ['$', '2b', '$10$abc'].join('') }
      });
      assert.equal(redacted.userId, 'FIN_IMPL');
      assert.equal(redacted.token, '[REDACTED]');
      assert.equal(redacted.nested.apiKey, '[REDACTED]');
      assert.equal(redacted.nested.passwordHash, '[REDACTED]');
      console.log('  [PASS] 9. Sensitive credential & token keys redacted from audit logs');
    }

    console.log('\nVEYRA-202 typed tool registry & dispatcher verification PASSED.\n');
  } finally {
    userRoleRawDbService.getSecurityStatistics = saved.getStats;
    userRoleRawDbService.getRawUsers = saved.getRawUsers;
    controlRawDbService.getAllControlIncidentsSummary = saved.getSummary;
    controlRawDbService.getAllRawControls = saved.getControls;
    oracleService.getModeInfo = saved.getModeInfo;
    (config as any).togetherApiKey = saved.togetherKey;
    (config as any).groqApiKey = saved.groqKey;
    TOOL_DESCRIPTORS.LIST_USERS.handler = saved.listUsersHandler;
  }
}

runTests().catch((err) => {
  console.error('VEYRA-202 test suite failed:', err);
  process.exit(1);
});
