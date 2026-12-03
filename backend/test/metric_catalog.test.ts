/**
 * VEYRA-502: Centralized Metric Definitions & Deterministic Handlers Test Suite
 *
 * Verifies all VEYRA-502 acceptance criteria & test scenarios:
 *   1. Every supported metric has an owner, business meaning, inclusion/exclusion rules,
 *      source tables/fields, scope, and freshness metadata in METRIC_CATALOG
 *   2. Canonical aliases and natural-language paraphrases resolve deterministically
 *   3. Ambiguous metric phrasing requests clarification rather than guessing or inventing SQL
 *   4. Date boundary filters normalize strictly and reject invalid/SQL-injected bounds
 *   5. Null/missing role definitions, multi-role rules & denominator reconciliation check out
 *   6. Orchestrator routes known/paraphrased metrics without calling LLM SQL generator
 *
 * Usage:
 *   npm --prefix backend run test:metric-catalog
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  METRIC_CATALOG,
  VALID_TARGET_METRICS,
  resolveCanonicalMetricId,
  getMetricDefinition,
  normalizeDateBoundaryFilter,
  resolveMetricFromQuery,
  buildMetricProvenanceAndReconciliation
} from '../src/ai/metricCatalog.js';
import { dispatchTool, ToolCallerContext } from '../src/tools/dispatcher.js';
import { processUserMessage } from '../src/ai/orchestrator.js';
import { config } from '../src/config.js';
import { oracleService } from '../src/services/oracleService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { controlRawDbService } from '../src/services/controlRawDbService.js';
import { universalDatabaseChatbotService } from '../src/services/universalDatabaseChatbotService.js';

async function runTests() {
  console.log('\n============================================================================');
  console.log('  VEYRA-502: Centralized Metric Catalogue & Deterministic Verification');
  console.log('============================================================================\n');

  // 1. Canonical definition completeness
  {
    assert.ok(Object.keys(METRIC_CATALOG).length >= 25, 'Expected at least 25 canonical metrics');
    for (const metricId of VALID_TARGET_METRICS) {
      const canonical = resolveCanonicalMetricId(metricId);
      assert.ok(canonical, `VALID_TARGET_METRICS key "${metricId}" must resolve cleanly`);
      const def = getMetricDefinition(canonical);
      assert.ok(def, `Metric definition missing for ${canonical}`);
      assert.ok(def.owner.length > 0, `${canonical} missing owner`);
      assert.ok(def.businessMeaning.length > 10, `${canonical} missing businessMeaning`);
      assert.ok(def.inclusionRules.length > 5, `${canonical} missing inclusionRules`);
      assert.ok(def.exclusionRules.length > 0, `${canonical} missing exclusionRules`);
      assert.ok(def.sourceTables.length > 0, `${canonical} missing sourceTables`);
      assert.ok(def.sourceFields.length > 0, `${canonical} missing sourceFields`);
      assert.ok(def.scope.length > 0, `${canonical} missing scope`);
      assert.ok(def.freshnessExpectation.length > 0, `${canonical} missing freshnessExpectation`);
    }
    console.log(`  [PASS] 1. Catalog completeness verified (${Object.keys(METRIC_CATALOG).length} canonical metrics)`);
  }

  // 2. Alias & paraphrase resolution
  {
    assert.equal(resolveCanonicalMetricId('multi-role users'), 'MULTIPLE_ROLE_USERS');
    assert.equal(resolveCanonicalMetricId('MULTI_ROLE_USERS'), 'MULTIPLE_ROLE_USERS');
    assert.equal(resolveCanonicalMetricId('WITHOUT_ROLES'), 'USERS_WITHOUT_ROLES');
    assert.equal(resolveCanonicalMetricId('ONE_ROLE_USERS'), 'SINGLE_ROLE_USERS');
    assert.equal(resolveCanonicalMetricId('AUDIT_EVENTS'), 'TOTAL_AUDIT_EVENTS');
    assert.equal(resolveCanonicalMetricId('UNUSED_ROLES'), 'ROLES_WITHOUT_USERS');
    assert.equal(resolveCanonicalMetricId('OPEN_INCIDENTS'), 'ASSIGNED_INCIDENTS');

    const paraphrases: Array<[string, string]> = [
      ['How many users hold 2+ roles?', 'MULTIPLE_ROLE_USERS'],
      ['Give me the count of users having more than one role', 'MULTIPLE_ROLE_USERS'],
      ['How many dormant users do we have?', 'INACTIVE_USERS'],
      ['Count users lacking any role assignments', 'USERS_WITHOUT_ROLES'],
      ['How many unused roles are configured?', 'ROLES_WITHOUT_USERS'],
      ['What is the audit event volume?', 'TOTAL_AUDIT_EVENTS'],
      ['How many open or assigned incidents exist?', 'ASSIGNED_INCIDENTS'],
      ['Give me a count of access controls', 'ACCESS_CONTROLS']
    ];
    for (const [phrase, expected] of paraphrases) {
      const resolved = resolveMetricFromQuery(phrase);
      assert.equal(resolved.matched, true, `Expected paraphrase "${phrase}" to match`);
      assert.equal(resolved.ambiguous ?? false, false, `Unexpected ambiguity for "${phrase}"`);
      assert.equal(resolved.targetMetric, expected, `Paraphrase "${phrase}" mapped to ${resolved.targetMetric} instead of ${expected}`);
    }
    console.log('  [PASS] 2. Aliases and natural-language paraphrases resolve deterministically');
  }

  // 3. Ambiguous wording asks clarification instead of guessing
  {
    const ambig1 = resolveMetricFromQuery('How many unassigned are there?');
    assert.equal(ambig1.matched, true);
    assert.equal(ambig1.ambiguous, true);
    assert.ok((ambig1.candidateMetrics || []).includes('USERS_WITHOUT_ROLES'));
    assert.ok((ambig1.candidateMetrics || []).includes('ROLES_WITHOUT_USERS'));

    const ambig2 = resolveMetricFromQuery('What is the count of active?');
    assert.equal(ambig2.matched, true);
    assert.equal(ambig2.ambiguous, true);
    console.log('  [PASS] 3. Ambiguous metric phrasing returns clarification instead of guessing');
  }

  // 4. Date boundary normalization & SQL injection protection
  {
    const okRange = normalizeDateBoundaryFilter({ fromDate: '2026-10-01', toDate: '2026-10-31' });
    assert.equal(okRange.valid, true);
    assert.equal(okRange.fromDateIso, '2026-10-01T00:00:00.000Z');
    assert.equal(okRange.toDateIso, '2026-10-31T23:59:59.999Z');
    assert.deepEqual(okRange.parameterizedBindings, ['2026-10-01T00:00:00.000Z', '2026-10-31T23:59:59.999Z']);

    const badLeap = normalizeDateBoundaryFilter({ fromDate: '2026-02-30' });
    assert.equal(badLeap.valid, false);

    const inverted = normalizeDateBoundaryFilter({ fromDate: '2026-11-05', toDate: '2026-10-01' });
    assert.equal(inverted.valid, false);

    const sqlInjectedDate = normalizeDateBoundaryFilter({ fromDate: "2026-10-01' OR '1'='1" });
    assert.equal(sqlInjectedDate.valid, false);
    console.log('  [PASS] 4. Date boundary normalization & invalid/injected date rejection verified');
  }

  // 5. Null/missing role SQL semantics & denominator reconciliation + end-to-end provenance
  {
    const dbSvcPath = path.resolve(process.cwd(), 'src/services/userRoleRawDbService.ts');
    const dbSvcCode = fs.readFileSync(dbSvcPath, 'utf8');
    assert.ok(
      dbSvcCode.includes('COALESCE(assigned_roles_count, 0) = 0'),
      'Expected NULL/missing role assignments to coalesce to 0 in users_without_roles'
    );
    assert.ok(
      dbSvcCode.includes('COALESCE(assigned_roles_count, 0) > 1'),
      'Expected COALESCE(assigned_roles_count, 0) > 1 for multiple_role_users'
    );

    const sampleStats = {
      totalUsers: 12,
      activeUsers: 9,
      inactiveUsers: 3,
      multipleRoleUsersCount: 5,
      singleRoleUsersCount: 4,
      usersWithoutRolesCount: 3,
      totalRoles: 10,
      dutyRolesCount: 4,
      jobRolesCount: 3,
      abstractRolesCount: 1,
      dataRolesCount: 1,
      grcRolesCount: 1,
      otherRolesCount: 0,
      rolesWithUsersCount: 7,
      rolesWithoutUsersCount: 3,
      totalControls: 5,
      accessControls: 3,
      transactionControls: 2,
      totalIncidents: 14,
      auditEventsCount: 99
    };

    const meta = buildMetricProvenanceAndReconciliation(sampleStats, 'MULTI_ROLE_USERS', {
      dataSource: 'PostgreSQL Authoritative Repository',
      snapshotAsOf: '2026-12-03T08:00:00.000Z',
      fromDate: '2026-12-01',
      toDate: '2026-12-03'
    });
    assert.equal(meta.canonicalMetric, 'MULTIPLE_ROLE_USERS');
    assert.equal(meta.value, 5);
    assert.equal(meta.denominator, 12);
    assert.equal(meta.denominatorReconciliation.userRolePartitionsMatch, true);
    assert.equal(meta.denominatorReconciliation.roleCategoriesMatch, true);
    assert.equal(meta.denominatorReconciliation.roleAssignmentsMatch, true);
    assert.equal(meta.denominatorReconciliation.controlTypesMatch, true);
    assert.equal(meta.provenance.snapshotAsOf, '2026-12-03T08:00:00.000Z');
    assert.equal(meta.provenance.filters.fromDate, '2026-12-01');
    console.log('  [PASS] 5. NULL/missing role handling, denominator reconciliation & provenance verified');
  }

  // 6. End-to-end orchestrator & dispatcher wiring (parameterized filters + never falling back to LLM SQL)
  {
    const saved = {
      getStats: userRoleRawDbService.getSecurityStatistics,
      getRawUsers: userRoleRawDbService.getRawUsers,
      getSummary: controlRawDbService.getAllControlIncidentsSummary,
      getControls: controlRawDbService.getAllRawControls,
      getModeInfo: oracleService.getModeInfo,
      processQuery: universalDatabaseChatbotService.processQuery,
      togetherKey: (config as any).togetherApiKey,
      groqKey: (config as any).groqApiKey
    };

    let sqlFallbackCalled = false;
    let receivedStatsFilters: any = null;

    try {
      (config as any).togetherApiKey = '';
      (config as any).groqApiKey = '';
      oracleService.getModeInfo = (() => ({
        mode: 'ORACLE_FUSION',
        dataSource: 'PostgreSQL Authoritative Repository'
      })) as any;

      (userRoleRawDbService as any).getSecurityStatistics = async (filters?: { fromDate?: string; toDate?: string }) => {
        receivedStatsFilters = filters || null;
        return {
          totalUsers: 20,
          activeUsers: 17,
          inactiveUsers: 3,
          multipleRoleUsers: 8,
          usersWithoutRoles: 5,
          singleRoleUsers: 7,
          securityAdmins: 2,
          totalRoles: 10,
          dutyRoles: 4,
          jobRoles: 3,
          abstractRoles: 1,
          dataRoles: 1,
          grcRoles: 1,
          otherRoles: 0,
          rolesWithoutUsers: 2,
          rolesWithUsers: 8,
          totalAuditEvents: filters?.fromDate ? 14 : 120
        };
      };
      (userRoleRawDbService as any).getRawUsers = async () => ({ users: [], totalCount: 0 });
      (controlRawDbService as any).getAllControlIncidentsSummary = async () => [];
      (controlRawDbService as any).getAllRawControls = async () => [];
      (universalDatabaseChatbotService as any).processQuery = async () => {
        sqlFallbackCalled = true;
        throw new Error('Known metric MUST NOT fall through to LLM SQL synthesis');
      };

      const caller: ToolCallerContext = {
        userId: 'u-502',
        email: 'analyst@veyra.example',
        role: 'AUDIT_MANAGER',
        permissions: ['ASK_VEYRA'],
        isAdmin: false
      };

      // Parameterized date boundary dispatch
      const filteredRes = await dispatchTool({
        toolId: 'SECURITY_STATISTICS',
        params: { targetMetric: 'AUDIT_EVENTS', fromDate: '2026-10-01', toDate: '2026-10-31' },
        caller
      });
      assert.equal(filteredRes.success, true);
      assert.equal(filteredRes.data.auditEventsCount, 14);
      assert.equal(receivedStatsFilters?.fromDate, '2026-10-01T00:00:00.000Z');
      assert.equal(receivedStatsFilters?.toDate, '2026-10-31T23:59:59.999Z');
      assert.equal(filteredRes.data.metricMetadata?.canonicalMetric, 'TOTAL_AUDIT_EVENTS');
      assert.equal(filteredRes.data.metricMetadata?.provenance?.filters?.fromDate, '2026-10-01');

      // Orchestrator deterministic metric route never hits LLM SQL fallback
      const chatRes = await processUserMessage(
        'How many users have more than one role assigned?',
        { currentView: 'overview' },
        caller
      );
      assert.equal(sqlFallbackCalled, false);
      assert.equal(chatRes.intent, 'SECURITY_STATISTICS');
      assert.equal(chatRes.parameters?.targetMetric, 'MULTIPLE_ROLE_USERS');
      assert.equal(chatRes.toolResult?.data?.multipleRoleUsersCount, 8);
      assert.equal(chatRes.toolResult?.data?.metricMetadata?.denominatorReconciliation?.userRolePartitionsMatch, true);

      // Ambiguous metric query returns clarification without SQL fallback
      const clarRes = await processUserMessage('How many unassigned are there?', {}, caller);
      assert.equal(sqlFallbackCalled, false);
      assert.equal(clarRes.structuredData?.ambiguous, true);
      assert.match(clarRes.message, /Users Without Assigned Roles/i);

      console.log('  [PASS] 6. Orchestrator deterministic metric routing & bounded filter execution verified');
    } finally {
      userRoleRawDbService.getSecurityStatistics = saved.getStats;
      userRoleRawDbService.getRawUsers = saved.getRawUsers;
      controlRawDbService.getAllControlIncidentsSummary = saved.getSummary;
      controlRawDbService.getAllRawControls = saved.getControls;
      oracleService.getModeInfo = saved.getModeInfo;
      universalDatabaseChatbotService.processQuery = saved.processQuery;
      (config as any).togetherApiKey = saved.togetherKey;
      (config as any).groqApiKey = saved.groqKey;
    }
  }

  console.log('\nVEYRA-502 centralized metric catalog & deterministic verification PASSED.\n');
}

runTests().catch((err) => {
  console.error('VEYRA-502 test suite failed:', err);
  process.exit(1);
});
