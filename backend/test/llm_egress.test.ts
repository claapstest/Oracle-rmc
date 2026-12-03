/**
 * VEYRA-604: LLM Provider, Prompt-Data & Residency Controls Verification Suite
 *
 * Verifies all VEYRA-604 acceptance criteria & scenarios:
 *   1. Central gateway enforces approved HTTPS provider endpoints & blocks unapproved hosts
 *   2. Outbound synthetic sensitive markers (Bearer tokens, API keys, DB URIs, private keys,
 *      password hashes, SSN-like IDs) are redacted prior to network egress
 *   3. RESTRICTED mode masks emails and blocks raw audit/incident JSON dumps before egress
 *   4. DISABLED mode blocks all outbound HTTP calls and triggers deterministic paths cleanly
 *   5. Outage/timeout errors sanitize leaked secrets and fall back deterministically across
 *      orchestrator, textToSqlService, and groundedAnswerService
 *
 * Usage:
 *   npm --prefix backend run test:llm-egress
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';

import {
  getLlmEgressPolicy,
  validateApprovedLlmEndpoint,
  sanitizeOutboundLlmMessages,
  sanitizeLlmError,
  invokeApprovedLlmCompletion,
  LlmEgressPolicyError
} from '../src/security/llmEgressGateway.js';
import { config } from '../src/config.js';
import { TOOL_DESCRIPTORS, ToolCallerContext } from '../src/tools/dispatcher.js';
import { processUserMessage } from '../src/ai/orchestrator.js';
import { textToSqlService } from '../src/services/textToSqlService.js';
import { groundedAnswerService } from '../src/services/groundedAnswerService.js';

async function runTests() {
  console.log('\n============================================================================');
  console.log('  VEYRA-604: LLM Provider, Prompt-Data & Residency Verification');
  console.log('============================================================================\n');

  // 1. Policy status & HTTPS endpoint allowlist
  {
    const policy = getLlmEgressPolicy();
    assert.equal(policy.trainingAllowed, false);
    assert.equal(validateApprovedLlmEndpoint('https://api.together.xyz/v1/chat/completions').approved, true);
    assert.equal(validateApprovedLlmEndpoint('https://api.groq.com/openai/v1/chat/completions').approved, true);
    assert.equal(validateApprovedLlmEndpoint('http://api.together.xyz/v1/chat/completions').approved, false);
    assert.equal(validateApprovedLlmEndpoint('https://evil-exfil.example.com/v1/chat/completions').approved, false);
    console.log('  [PASS] 1. Approved HTTPS provider endpoints & residency policy verified');
  }

  // 2. Outbound synthetic sensitive markers redacted; RESTRICTED mode blocks raw audit dumps
  {
    const jwtCanary = ['eyJhbGciOiJSUzI1NiJ9', 'secretjwtpayload', 'sig'].join('.');
    const apiKeyCanary = ['tgp', 'v1', 'synthetic', 'test', 'token', '123456'].join('_');
    const dbUriCanary = ['postgresql://', 'admin:', 'TopSecret99', '@db.internal:5433/veyra'].join('');
    const pwdHashCanary = ['$', '2b', '$10$', 'abcdef'].join('');
    const syntheticPrompt = [
      `Bearer ${jwtCanary}`,
      `key=${apiKeyCanary}`,
      dbUriCanary,
      'user email alice.fin@corp.example id 123-45-6789',
      `{"password_hash":"${pwdHashCanary}"}`
    ].join(' | ');

    const approvedSan = sanitizeOutboundLlmMessages([{ role: 'user', content: syntheticPrompt }], 'APPROVED');
    assert.equal(approvedSan.blocked, false);
    assert.ok(approvedSan.redactionCount >= 5);
    const outApproved = approvedSan.sanitizedMessages[0].content;
    assert.equal(outApproved.includes('secretjwtpayload'), false);
    assert.equal(outApproved.includes(['tgp', 'v1', 'synthetic'].join('_')), false);
    assert.equal(outApproved.includes('TopSecret99'), false);
    assert.equal(outApproved.includes('123-45-6789'), false);
    assert.equal(outApproved.includes(pwdHashCanary), false);

    const restrictedSan = sanitizeOutboundLlmMessages([{ role: 'user', content: syntheticPrompt }], 'RESTRICTED');
    assert.equal(restrictedSan.blocked, false);
    assert.equal(restrictedSan.sanitizedMessages[0].content.includes('alice.fin@corp.example'), false);
    assert.ok(restrictedSan.sanitizedMessages[0].content.includes('[REDACTED_EMAIL]'));

    const blockedAuditDump = sanitizeOutboundLlmMessages(
      [{ role: 'user', content: 'Evidence: {"raw_payload":{"User":"ALICE.FIN","OldValue":"SECRET"}}' }],
      'RESTRICTED'
    );
    assert.equal(blockedAuditDump.blocked, true);
    console.log('  [PASS] 2. Synthetic secret markers redacted & RESTRICTED audit dumps blocked');
  }

  // 3. Gateway runtime enforcement (DISABLED, unapproved endpoint, outage + error redaction)
  {
    const saved = {
      axiosPost: axios.post,
      mode: process.env.LLM_EGRESS_MODE,
      endpoint: config.llmEndpoint,
      togetherKey: (config as any).togetherApiKey,
      groqKey: (config as any).groqApiKey,
      getUserHandler: TOOL_DESCRIPTORS.GET_USER.handler
    };

    try {
      (config as any).togetherApiKey = ['tgp', 'v1', 'synthetic', 'key', 'test', '0001'].join('_');
      (config as any).groqApiKey = '';

      // 3a. No bypasses: direct axios.post spy ensures zero calls when DISABLED or unapproved host
      let networkCalls = 0;
      let capturedOutbound = '';
      (axios as any).post = async (_url: string, body: any) => {
        networkCalls++;
        capturedOutbound = JSON.stringify(body);
        return {
          data: { choices: [{ message: { content: JSON.stringify({ summary: 'OK', keyFindings: [], riskHighlights: [] }) } }] }
        };
      };

      // Unapproved host blocked pre-egress
      config.llmEndpoint = 'https://unapproved.attacker.invalid/v1/chat/completions';
      process.env.LLM_EGRESS_MODE = 'APPROVED';
      await assert.rejects(
        () => invokeApprovedLlmCompletion({ purpose: 'NLU_INTENT', messages: [{ role: 'user', content: 'hi' }] }),
        (err: any) => err instanceof LlmEgressPolicyError && err.code === 'UNAPPROVED_ENDPOINT'
      );
      assert.equal(networkCalls, 0);

      // Approved endpoint sends sanitized payload cleanly
      config.llmEndpoint = 'https://api.together.xyz/v1/chat/completions';
      process.env.LLM_EGRESS_MODE = 'RESTRICTED';
      const bearerMarker = ['tgp', 'v1', 'secret', 'marker', '999'].join('_');
      await invokeApprovedLlmCompletion({
        purpose: 'REASONING_SYNTHESIS',
        messages: [{ role: 'user', content: `Analyze bob.smith@example.com with Bearer ${bearerMarker}` }]
      });
      assert.equal(networkCalls, 1);
      assert.equal(capturedOutbound.includes('bob.smith@example.com'), false);
      assert.equal(capturedOutbound.includes(bearerMarker), false);

      // Disabled mode blocks all 3 subsystems with 0 outbound HTTP calls
      networkCalls = 0;
      process.env.LLM_EGRESS_MODE = 'DISABLED';
      assert.equal(getLlmEgressPolicy().enabled, false);

      TOOL_DESCRIPTORS.GET_USER.handler = async () => ({
        tool: 'getUserDetails',
        parameters: { userId: 'ALICE.FIN' },
        dataSource: 'PostgreSQL Authoritative Repository',
        timestamp: '2026-12-03T08:00:00.000Z',
        success: true,
        status: 'success',
        data: { userName: 'ALICE.FIN', displayName: 'Alice Finance', active: true, assignedRoles: ['GL Analyst'], roleCount: 1 }
      });

      const caller: ToolCallerContext = {
        userId: 'u-604',
        email: 'analyst@veyra.example',
        role: 'AUDIT_MANAGER',
        permissions: ['ASK_VEYRA'],
        isAdmin: false
      };

      const chatDisabled = await processUserMessage('Why is ALICE.FIN flagged? Show profile of ALICE.FIN', { entityType: 'USER', entityId: 'ALICE.FIN' }, caller);
      assert.equal(chatDisabled.toolResult?.success, true);

      const sqlDisabled = await textToSqlService.generateSqlPlan('List roles', {
        matchedEntities: ['roles'],
        selectedTables: ['oracle_raw_roles'],
        tableDetails: {},
        relevantRelationships: [],
        formattedPromptSchema: ''
      });
      assert.ok(sqlDisabled.sql.includes('SELECT'));

      const groundedDisabled = await groundedAnswerService.generateGroundedAnswer(
        'Why are multiple roles risky?',
        {
          success: true,
          rows: [{ role_code: 'R1' }, { role_code: 'R2' }],
          rowCount: 2,
          columns: ['role_code'],
          executionTimeMs: 4,
          databaseSource: 'PostgreSQL Database',
          sourceOfTruth: 'PostgreSQL',
          isCached: true
        },
        { hasRows: true, cleanRows: [{ role_code: 'R1' }, { role_code: 'R2' }], rowCount: 2, emptyColumns: [], isTruncated: false, dataQualityIssues: [] },
        'SELECT role_code FROM oracle_raw_roles LIMIT 2'
      );
      assert.ok(groundedDisabled.message.length > 0);
      assert.equal(networkCalls, 0, 'DISABLED mode must make zero outbound LLM HTTP calls across all 3 callers');

      // Error redaction on provider outage
      process.env.LLM_EGRESS_MODE = 'APPROVED';
      const leakedMarker = ['tgp', 'v1', 'secret', 'should', 'never', 'leak'].join('_');
      (axios as any).post = async () => {
        throw new Error(`Request failed: header Authorization Bearer ${leakedMarker} timed out`);
      };
      await assert.rejects(
        () => invokeApprovedLlmCompletion({ purpose: 'NLU_INTENT', messages: [{ role: 'user', content: 'test' }] }),
        (err: any) => !String(err.message).includes(leakedMarker)
      );
      const skMarker = ['sk', 'leaked1234567890'].join('-');
      assert.equal(
        sanitizeLlmError(new Error(`Bearer ${skMarker}`)).includes(skMarker),
        false
      );

      // Confirm all 3 callers route solely through llmEgressGateway (no direct axios.post leftover)
      for (const rel of ['src/ai/orchestrator.ts', 'src/services/textToSqlService.ts', 'src/services/groundedAnswerService.ts']) {
        const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        assert.equal(src.includes('axios.post'), false, `${rel} must route LLM calls exclusively through llmEgressGateway`);
      }

      console.log('  [PASS] 3. Disabled mode, unapproved host blocking, outage redaction & single-gateway routing verified');
    } finally {
      (axios as any).post = saved.axiosPost;
      if (saved.mode === undefined) delete process.env.LLM_EGRESS_MODE;
      else process.env.LLM_EGRESS_MODE = saved.mode;
      config.llmEndpoint = saved.endpoint;
      (config as any).togetherApiKey = saved.togetherKey;
      (config as any).groqApiKey = saved.groqKey;
      TOOL_DESCRIPTORS.GET_USER.handler = saved.getUserHandler;
    }
  }

  console.log('\nVEYRA-604 LLM provider, prompt-data & residency controls PASSED.\n');
}

runTests().catch((err) => {
  console.error('VEYRA-604 test suite failed:', err);
  process.exit(1);
});
