# VYR-055 — Environment Configuration & Secrets Management

**Epic**: EPIC 6 — OWASP Application and API Security Hardening  
**Story**: VYR-055 — Harden environment configuration and secrets management  
**Date**: 2026-11-17  
**Status**: Implemented  

---

## 1. Secrets Inventory

| Secret | Env Var(s) | Severity | Required In Prod | Rotation Supported |
|--------|-----------|----------|------------------|--------------------|
| Oracle Encryption Key | `ORACLE_ENCRYPTION_KEY` | CRITICAL | Yes | Yes — re-encrypt config file |
| Encryption Master Key | `VEYRA_ENCRYPTION_MASTER_KEY`, `VEYRA_KMS_MASTER_KEY` | CRITICAL | Yes | Yes — via key ring (VYR-030) |
| JWT Signing Keys | `JWT_PRIVATE_KEY`, `JWT_PRIVATE_KEY_PATH` | CRITICAL | Yes | Yes — via JWKS rotation (VYR-020) |
| Database Credentials | `DATABASE_URL`, `POSTGRES_HOST`+`POSTGRES_PASSWORD` | HIGH | Yes | Yes — connection string update |
| Entra Client Secret | `ENTRA_CLIENT_SECRET` | HIGH | When AUTH_PROVIDER=ENTRA | Yes — Entra portal + env update |
| Oracle Password/Token | `ORACLE_PASSWORD`, `ORACLE_TOKEN` | MEDIUM | When ORACLE_FUSION mode | Yes — credential provider (VYR-042) |
| AI API Key | `TOGETHER_API_KEY` | LOW | No | Yes — provider dashboard |

---

## 2. Environment Separation

### Secret Storage Rules

| Environment | Secret Source | Fallback Allowed | Ephemeral Keys |
|-------------|-------------|-----------------|----------------|
| **Production** | Secret manager (Vault/AWS SM/Azure KV) or env injection | No — startup fails | No — startup fails |
| **Staging** | Secret manager or env injection | No — startup fails | No — startup fails |
| **Development** | `.env` file (gitignored) or env vars | Yes — ephemeral generated | Yes — with warning |
| **Test/CI** | Env vars in CI pipeline | Yes — ephemeral generated | Yes — with warning |

### Access Control

- Production secrets: restricted to deployment service accounts and infrastructure team
- Staging secrets: restricted to QA team and deployment pipelines
- Development secrets: individual developer `.env` files, never shared
- CI secrets: GitHub Actions encrypted secrets, scoped per environment

---

## 3. Startup Validation

The `secretsValidator.ts` module enforces secret presence at startup:

```
NODE_ENV=production → Missing CRITICAL/HIGH secrets → process.exit(1)
NODE_ENV=staging    → Missing CRITICAL/HIGH secrets → process.exit(1)
NODE_ENV=development → Missing secrets → warning + ephemeral fallback
```

### What Gets Validated

1. **ORACLE_ENCRYPTION_KEY** — required for Oracle credential storage encryption
2. **JWT_PRIVATE_KEY / JWT_PRIVATE_KEY_PATH** — required for token signing
3. **DATABASE_URL / POSTGRES_HOST** — required for database connectivity
4. **VEYRA_ENCRYPTION_MASTER_KEY** — required for field-level encryption
5. **ENTRA_CLIENT_SECRET** — required when AUTH_PROVIDER=ENTRA

---

## 4. Cryptographic Upgrades (VYR-055)

### GAP-004: Hardcoded Fallback Key — RESOLVED

- **Before**: `config.ts` line 89 fell back to `'default-fallback-security-key-oracle-fusion'`
- **After**: No hardcoded fallback. Production exits on missing key; development generates ephemeral key with warning.

### GAP-012: AES-256-CBC → AES-256-GCM — RESOLVED

- **Before**: Oracle credential encryption used AES-256-CBC without authentication (vulnerable to padding oracle attacks)
- **After**: New encryptions use AES-256-GCM with 12-byte IV and 16-byte authentication tag
- **Migration**: Existing CBC ciphertexts are transparently decrypted and re-encrypted as GCM on next `savePersistedConfig()` call
- **Format**: `gcm:<iv_hex>:<ciphertext_hex>:<auth_tag_hex>`

### GAP-022: Ephemeral JWT Keys — RESOLVED

- **Before**: KeyManager silently generated ephemeral RSA keys when none configured
- **After**: Production throws fatal error; development warns and generates ephemeral keys

---

## 5. Secret Rotation Procedures

### 5.1 Oracle Encryption Key Rotation

1. Generate new key: `openssl rand -hex 32`
2. Set new key in secret manager under `ORACLE_ENCRYPTION_KEY`
3. Restart the application — it will re-encrypt the config file on next `savePersistedConfig()`
4. Verify: check `oracle_config.json` ciphertexts start with `gcm:`
5. Remove old key from secret manager

### 5.2 JWT Signing Key Rotation

1. Generate new RSA 2048+ keypair:
   ```
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out new-private.pem
   openssl rsa -in new-private.pem -pubout -out new-public.pem
   ```
2. Set current public key as `JWT_PREVIOUS_PUBLIC_KEY` and current kid as `JWT_PREVIOUS_KEY_ID`
3. Set new keys as `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY`, assign new `JWT_KEY_ID`
4. Deploy — JWKS will serve both new and previous public keys
5. After max token lifetime (15 min + clock skew), remove `JWT_PREVIOUS_*` vars

### 5.3 Encryption Master Key Rotation (VYR-030 Key Ring)

1. Add new key to `VEYRA_KEY_RING` JSON with status `ACTIVE`
2. Set previous key status to `RETIRING`
3. Deploy — new encryptions use the new key; decryption tries all ring keys
4. Run re-encryption migration for existing data
5. Set old key to `RETIRED` after full re-encryption

### 5.4 Database Credential Rotation

1. Create new database user/password in PostgreSQL
2. Update `DATABASE_URL` in secret manager
3. Deploy — new connections use the new credentials
4. Drop old database user after all connections have drained

### 5.5 Entra Client Secret Rotation

1. Generate new secret in Azure Portal → App Registrations → Certificates & secrets
2. Update `ENTRA_CLIENT_SECRET` in secret manager
3. Deploy and verify OIDC login works
4. Delete old secret from Azure Portal

---

## 6. Incident Response: Compromised Secret

### Immediate Actions (within 15 minutes)

1. **Identify** which secret is compromised
2. **Rotate** the secret immediately using the procedures above
3. **Deploy** the rotation to all affected environments
4. **Revoke** the old secret value at the source (provider portal, database)

### For JWT Key Compromise

1. Add compromised key ID to `JWT_REVOKED_KEY_IDS` env var (comma-separated)
2. Deploy immediately — revoked keys are excluded from JWKS
3. All tokens signed with the revoked key become invalid (users must re-authenticate)
4. Generate and deploy new signing keys per section 5.2

### For Encryption Key Compromise

1. Rotate the key per section 5.1 or 5.3
2. Re-encrypt all data encrypted with the compromised key
3. If the `VEYRA_KEY_RING` is in use, mark the compromised key `COMPROMISED`
4. Audit access logs for unauthorized decryption attempts

### For Database Credential Compromise

1. Immediately change the password in PostgreSQL
2. Kill all existing connections: `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '<user>';`
3. Update `DATABASE_URL` and redeploy
4. Audit `pg_stat_activity` and application logs for unauthorized queries

### Post-Incident

1. Document the incident in the security log
2. Determine root cause of the exposure
3. Update access controls to prevent recurrence
4. Review and update rotation schedules if needed

---

## 7. Settings API Secret Protection

The settings API (`GET /settings`) returns only boolean indicators, never secret values:

```json
{
  "hasPassword": true,
  "hasToken": false,
  "authType": "BASIC"
}
```

Secrets are never returned in API responses, frontend bundles, or error messages.

---

## 8. .gitignore Coverage

The following patterns are enforced in `.gitignore`:

- `.env`, `.env.*` — all environment files
- `oracle_config.json` — persisted encrypted config
- `*.pem`, `*.key`, `*.p12`, `*.pfx` — private key files
- `*credentials*.json`, `*secret*.json` — credential files

The `.env.example` file is tracked as a template without actual secrets.
