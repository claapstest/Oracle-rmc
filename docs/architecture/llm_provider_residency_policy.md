# LLM Provider, Prompt-Data, and Residency Policy (`VEYRA-604`)

> **Implementation:** `backend/src/security/llmEgressGateway.ts`  
> **Call Sites Enforced:** `ai/orchestrator.ts` (`Stage 1 NLU`, `Stage 2 Reasoning`), `services/textToSqlService.ts` (`Text-to-SQL`), `services/groundedAnswerService.ts` (`Grounded Synthesis`)

---

## 1. Configured Providers, Endpoints & Contractual Status

| Setting / Env Var | Default Value | Purpose | Contractual & Residency Status |
|---|---|---|---|
| Provider | Together AI | Inference API for NLU intent parsing, Text-to-SQL compilation, and analytical reasoning narration | **Settings-supported;** Enterprise DPA, data-residency region pinning, zero-day retention, zero model-training commitment, and subprocessor list require formal Legal/Security sign-off prior to unrestricted production use |
| `LLM_ENDPOINT` | `https://api.together.xyz/v1/chat/completions` | Chat completions REST endpoint | Strictly validated against HTTPS `ALLOWED_LLM_ENDPOINTS` allowlist (`api.together.xyz`, `api.groq.com`, or approved `LLM_APPROVED_ENDPOINTS`) |
| `TOGETHER_MODEL` / `GROQ_MODEL` | `openai/gpt-oss-120b` | Default chat completion model ID | Normalized & logged safely per call |
| `LLM_EGRESS_MODE` | `APPROVED` (supports `APPROVED` / `RESTRICTED` / `DISABLED`) | Runtime policy mode | **`DISABLED`** zeroes all outbound LLM calls (offline deterministic fallback). **`RESTRICTED`** redacts personal identifiers/emails and blocks restricted audit/raw payloads |
| `LLM_APPROVED_REGION` | `US` *(or customer-approved region tag)* | Target inference residency region | Recorded in egress policy telemetry |

---

## 2. Outbound Prompt-Data Classification & Controls

| Data Class | Allowed to Leave Boundary? | Redaction / Filtering Rule (`llmEgressGateway.ts`) |
|---|---|---|
| **User Prompt Text** (`USER_TEXT`) | Conditional (Sanitized) | Capped in length; API keys (`tgp_`, `gsk_`, `sk-`, `Bearer `), private keys, Postgres/Oracle URIs, passwords, and SSN-like digits redacted to `[REDACTED_SECRET]` |
| **Entity UI Context** (`ENTITY_CONTEXT`) | Approved Keys Only | Restricted via `sanitizeApprovedContextForLlm`: `currentView`, `entityType`, `entityId`, `entityName`, `page` |
| **User Identifiers** (`USER_IDENTIFIERS`) | Masked in `RESTRICTED` Mode | Emails masked (`[REDACTED_EMAIL]`) in `RESTRICTED` mode; credentials/secrets always redacted across all modes |
| **Audit Trail Records** (`AUDIT_DATA`) | **Blocked (Raw Records)** | Raw audit payloads (`raw_payload`, `oldValue`, `newValue`, `auditEvents`) blocked/redacted prior to egress; aggregate metrics only |
| **Role & Privilege Catalog Data** (`ROLE_PRIVILEGE_DATA`) | Conditional Summary | Sample lists bounded (`<= 10` items); raw Oracle JSON (`raw_user`, `raw_role`) stripped before prompt assembly |
| **SQL Plans & Query Results** (`SQL_AND_RESULTS`) | Bounded Sample Only | Sample rows bounded (`<= 15`), sensitive columns (`password_hash`, `encryption_key`, `raw_incidents`) excluded by AST + gateway |
| **System Prompts** (`SYSTEM_PROMPTS`) | Allowed (Static Policy) | Static analytical rules only; no env secrets, JWT keys, DB URLs, or Oracle passwords embedded |
| **Error Messages** (`ERRORS`) | Internal Log Only (Sanitized) | DB URLs, `Authorization` headers, API keys, and raw tokens stripped before console logging or exception propagation |

---

## 3. Outage, Timeout, and Disabled Mode Guarantees

- **Provider Disabled (`LLM_EGRESS_MODE=DISABLED` or missing API key)**: zero outbound HTTP requests are attempted (`axios.post` is never called). The application deterministically serves fast-path NLU, fallback Text-to-SQL templates, and deterministic tool summaries (`EXPLANATION_UNAVAILABLE_FALLBACK` / `DETERMINISTIC`).
- **Provider Timeout / Outage**: bounded `25000ms` HTTP timeout triggers immediate fallback without retrying with unapproved endpoints or fabricating counts (`VEYRA-501`, `VEYRA-505`).
- **Audit Logging**: Logs contain metadata (`purpose`, `mode`, `endpointHost`, `model`, `redactionCount`, `latencyMs`) only — never raw prompts, API keys, or restricted records.
