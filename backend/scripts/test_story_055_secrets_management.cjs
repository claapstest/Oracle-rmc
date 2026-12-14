/**
 * Test Suite: Story VYR-055
 * "Harden environment configuration and secrets management"
 * Epic: EPIC 6 — OWASP application and API security hardening
 * Branch Applicability: Both
 *
 * Validates that:
 *  1. secretsValidator module exports required functions
 *  2. validateSecrets() returns valid result in development mode
 *  3. validateSecrets() reports ephemeral warnings for missing keys in dev
 *  4. isProduction() correctly detects production environment
 *  5. generateEphemeralKey() produces 32-byte hex key
 *  6. config.ts encrypt/decrypt uses AES-256-GCM (authenticated encryption)
 *  7. GCM ciphertext format is gcm:<iv>:<ciphertext>:<authTag>
 *  8. Tampered GCM ciphertext is rejected (not silently decrypted)
 *  9. Empty string encrypt/decrypt round-trips correctly
 * 10. Legacy CBC ciphertext migration path exists
 * 11. keyManager.ts contains production guard for ephemeral keys
 * 12. config.ts validateConfig() checks production secrets
 * 13. config.ts has no hardcoded fallback encryption key (GAP-004)
 * 14. config.ts uses GCM not CBC for new encryptions (GAP-012)
 * 15. Rotation documentation exists
 * 16. Rotation doc covers all secret types
 * 17. Rotation doc includes incident response procedures
 * 18. Settings API does not return secret values (GET /settings check)
 * 19. .env.example documents all required secrets
 * 20. secretsValidator classifies all critical secrets
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '../..');
const backendSrc = path.resolve(__dirname, '../src');
const distDir = path.resolve(__dirname, '../dist');

console.log('================================================================');
console.log('  VYR-055: Environment Configuration & Secrets Management');
console.log('================================================================\n');

let passed = 0;
let failed = 0;

function pass(msg) {
  passed++;
  console.log(`  ✅ PASS: ${msg}`);
}

function fail(msg, err) {
  failed++;
  console.error(`  ❌ FAIL: ${msg}`);
  if (err) console.error(`          ${err.message || err}`);
}

// ── Test 1: secretsValidator exports ─────────────────────────────────────
try {
  const sv = require(path.join(distDir, 'security/secretsValidator.js'));
  assert.ok(typeof sv.validateSecrets === 'function', 'validateSecrets is a function');
  assert.ok(typeof sv.enforceSecrets === 'function', 'enforceSecrets is a function');
  assert.ok(typeof sv.isProduction === 'function', 'isProduction is a function');
  assert.ok(typeof sv.generateEphemeralKey === 'function', 'generateEphemeralKey is a function');
  assert.ok(typeof sv.getSecretRequirements === 'function', 'getSecretRequirements is a function');
  pass('1. secretsValidator module exports required functions');
} catch (err) {
  fail('1. secretsValidator module exports required functions', err);
}

// ── Test 2: validateSecrets returns valid in dev ─────────────────────────
try {
  const origEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  const sv = require(path.join(distDir, 'security/secretsValidator.js'));
  const result = sv.validateSecrets();
  assert.ok(result.valid === true, 'Development mode should be valid even without secrets');
  assert.ok(typeof result.summary === 'object', 'Result has summary');
  assert.ok(typeof result.summary.present === 'number', 'Summary has present count');
  process.env.NODE_ENV = origEnv;
  pass('2. validateSecrets() returns valid in development mode');
} catch (err) {
  process.env.NODE_ENV = process.env.NODE_ENV; // restore
  fail('2. validateSecrets() returns valid in development mode', err);
}

// ── Test 3: Dev mode ephemeral warnings ──────────────────────────────────
try {
  const origEnv = process.env.NODE_ENV;
  const origKey = process.env.ORACLE_ENCRYPTION_KEY;
  const origJwt = process.env.JWT_PRIVATE_KEY;
  process.env.NODE_ENV = 'development';
  delete process.env.ORACLE_ENCRYPTION_KEY;
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PRIVATE_KEY_PATH;

  // Re-require to get fresh state
  delete require.cache[path.join(distDir, 'security/secretsValidator.js')];
  const sv = require(path.join(distDir, 'security/secretsValidator.js'));
  const result = sv.validateSecrets();
  assert.ok(result.warnings.length > 0, 'Should have warnings for missing secrets in dev');
  const hasEphemeral = result.warnings.some(w => w.includes('ephemeral') || w.includes('DEV'));
  assert.ok(hasEphemeral, 'At least one warning mentions ephemeral/DEV');

  process.env.NODE_ENV = origEnv;
  if (origKey) process.env.ORACLE_ENCRYPTION_KEY = origKey;
  if (origJwt) process.env.JWT_PRIVATE_KEY = origJwt;
  pass('3. Dev mode reports ephemeral warnings for missing keys');
} catch (err) {
  fail('3. Dev mode reports ephemeral warnings for missing keys', err);
}

// ── Test 4: isProduction detection ───────────────────────────────────────
try {
  const sv = require(path.join(distDir, 'security/secretsValidator.js'));
  const origEnv = process.env.NODE_ENV;

  process.env.NODE_ENV = 'production';
  delete require.cache[path.join(distDir, 'security/secretsValidator.js')];
  const sv2 = require(path.join(distDir, 'security/secretsValidator.js'));
  assert.strictEqual(sv2.isProduction(), true, 'production should be detected');

  process.env.NODE_ENV = 'development';
  delete require.cache[path.join(distDir, 'security/secretsValidator.js')];
  const sv3 = require(path.join(distDir, 'security/secretsValidator.js'));
  assert.strictEqual(sv3.isProduction(), false, 'development should not be production');

  process.env.NODE_ENV = origEnv;
  pass('4. isProduction() correctly detects production environment');
} catch (err) {
  fail('4. isProduction() correctly detects production environment', err);
}

// ── Test 5: generateEphemeralKey produces 32-byte hex ────────────────────
try {
  const sv = require(path.join(distDir, 'security/secretsValidator.js'));
  const key = sv.generateEphemeralKey();
  assert.strictEqual(key.length, 64, 'Key should be 64 hex chars (32 bytes)');
  assert.ok(/^[0-9a-f]+$/.test(key), 'Key should be hex');
  const key2 = sv.generateEphemeralKey();
  assert.notStrictEqual(key, key2, 'Two calls should produce different keys');
  pass('5. generateEphemeralKey() produces 32-byte hex key');
} catch (err) {
  fail('5. generateEphemeralKey() produces 32-byte hex key', err);
}

// ── Test 6: AES-256-GCM encrypt/decrypt round-trip ───────────────────────
try {
  const configMod = require(path.join(distDir, 'config.js'));
  const plaintext = 'SuperSecret_Oracle_Password_2026!';
  const encrypted = configMod.encrypt(plaintext);
  const decrypted = configMod.decrypt(encrypted);
  assert.strictEqual(decrypted, plaintext, 'Round-trip should preserve plaintext');
  pass('6. AES-256-GCM encrypt/decrypt round-trip works');
} catch (err) {
  fail('6. AES-256-GCM encrypt/decrypt round-trip works', err);
}

// ── Test 7: GCM ciphertext format ────────────────────────────────────────
try {
  const configMod = require(path.join(distDir, 'config.js'));
  const encrypted = configMod.encrypt('test-value');
  assert.ok(encrypted.startsWith('gcm:'), 'Ciphertext should start with gcm: prefix');
  const parts = encrypted.split(':');
  assert.strictEqual(parts.length, 4, 'GCM format: gcm:<iv>:<ct>:<tag>');
  assert.strictEqual(parts[0], 'gcm', 'First part is gcm');
  assert.strictEqual(parts[1].length, 24, 'IV is 12 bytes = 24 hex chars');
  assert.ok(parts[3].length === 32, 'Auth tag is 16 bytes = 32 hex chars');
  pass('7. GCM ciphertext format is gcm:<iv>:<ciphertext>:<authTag>');
} catch (err) {
  fail('7. GCM ciphertext format is gcm:<iv>:<ciphertext>:<authTag>', err);
}

// ── Test 8: Tampered GCM ciphertext rejected ─────────────────────────────
try {
  const configMod = require(path.join(distDir, 'config.js'));
  const encrypted = configMod.encrypt('sensitive-data');
  const parts = encrypted.split(':');
  // Flip a byte in the ciphertext
  const tampered = parts[2];
  const flipped = tampered.slice(0, -2) + (tampered.slice(-2) === '00' ? 'ff' : '00');
  const tamperedCiphertext = `${parts[0]}:${parts[1]}:${flipped}:${parts[3]}`;
  const result = configMod.decrypt(tamperedCiphertext);
  assert.strictEqual(result, '', 'Tampered ciphertext should return empty string (rejected)');
  pass('8. Tampered GCM ciphertext is rejected');
} catch (err) {
  fail('8. Tampered GCM ciphertext is rejected', err);
}

// ── Test 9: Empty string round-trip ──────────────────────────────────────
try {
  const configMod = require(path.join(distDir, 'config.js'));
  assert.strictEqual(configMod.encrypt(''), '', 'Empty encrypt returns empty');
  assert.strictEqual(configMod.decrypt(''), '', 'Empty decrypt returns empty');
  pass('9. Empty string encrypt/decrypt round-trips correctly');
} catch (err) {
  fail('9. Empty string encrypt/decrypt round-trips correctly', err);
}

// ── Test 10: Legacy CBC migration path exists ────────────────────────────
try {
  const configSrc = fs.readFileSync(path.join(backendSrc, 'config.ts'), 'utf8');
  assert.ok(configSrc.includes('aes-256-cbc'), 'config.ts has CBC legacy migration code');
  assert.ok(configSrc.includes('Legacy CBC migration'), 'Has migration comment/label');
  pass('10. Legacy CBC ciphertext migration path exists');
} catch (err) {
  fail('10. Legacy CBC ciphertext migration path exists', err);
}

// ── Test 11: keyManager production guard ─────────────────────────────────
try {
  const kmSrc = fs.readFileSync(path.join(backendSrc, 'auth/keyManager.ts'), 'utf8');
  assert.ok(kmSrc.includes('production') && kmSrc.includes('GAP-022'), 'keyManager has production guard referencing GAP-022');
  assert.ok(kmSrc.includes('FATAL') || kmSrc.includes('throw new Error'), 'keyManager throws in production');
  pass('11. keyManager.ts contains production guard for ephemeral keys');
} catch (err) {
  fail('11. keyManager.ts contains production guard for ephemeral keys', err);
}

// ── Test 12: validateConfig checks production secrets ────────────────────
try {
  const configSrc = fs.readFileSync(path.join(backendSrc, 'config.ts'), 'utf8');
  assert.ok(configSrc.includes('Production deployment blocked'), 'validateConfig has production block message');
  assert.ok(configSrc.includes('ORACLE_ENCRYPTION_KEY') && configSrc.includes('GAP-004'), 'Checks ORACLE_ENCRYPTION_KEY (GAP-004)');
  assert.ok(configSrc.includes('JWT_PRIVATE_KEY') && configSrc.includes('GAP-022'), 'Checks JWT keys (GAP-022)');
  pass('12. validateConfig() checks production secrets');
} catch (err) {
  fail('12. validateConfig() checks production secrets', err);
}

// ── Test 13: No hardcoded fallback key (GAP-004) ─────────────────────────
try {
  const configSrc = fs.readFileSync(path.join(backendSrc, 'config.ts'), 'utf8');
  assert.ok(!configSrc.includes("'default-fallback-security-key-oracle-fusion'"), 'Hardcoded key must be removed');
  assert.ok(!configSrc.includes('"default-fallback-security-key-oracle-fusion"'), 'No double-quoted hardcoded key either');
  pass('13. No hardcoded fallback encryption key in config.ts (GAP-004)');
} catch (err) {
  fail('13. No hardcoded fallback encryption key in config.ts (GAP-004)', err);
}

// ── Test 14: Uses GCM not CBC for new encryptions (GAP-012) ─────────────
try {
  const configSrc = fs.readFileSync(path.join(backendSrc, 'config.ts'), 'utf8');
  assert.ok(configSrc.includes('aes-256-gcm'), 'config.ts uses aes-256-gcm');
  assert.ok(configSrc.includes('getAuthTag'), 'encrypt uses getAuthTag');
  assert.ok(configSrc.includes('setAuthTag'), 'decrypt uses setAuthTag');
  // Ensure the primary algorithm constant is GCM
  assert.ok(configSrc.includes("GCM_ALGORITHM = 'aes-256-gcm'"), 'GCM_ALGORITHM constant defined');
  pass('14. config.ts uses AES-256-GCM for new encryptions (GAP-012)');
} catch (err) {
  fail('14. config.ts uses AES-256-GCM for new encryptions (GAP-012)', err);
}

// ── Test 15: Rotation documentation exists ───────────────────────────────
try {
  const docPath = path.resolve(repoRoot, 'docs/security/VYR-055_secrets_management_and_rotation.md');
  assert.ok(fs.existsSync(docPath), 'Rotation doc exists');
  const doc = fs.readFileSync(docPath, 'utf8');
  assert.ok(doc.includes('VYR-055'), 'Doc references VYR-055');
  assert.ok(doc.length > 2000, 'Doc is substantive');
  pass('15. Rotation documentation exists');
} catch (err) {
  fail('15. Rotation documentation exists', err);
}

// ── Test 16: Rotation doc covers all secret types ────────────────────────
try {
  const docPath = path.resolve(repoRoot, 'docs/security/VYR-055_secrets_management_and_rotation.md');
  const doc = fs.readFileSync(docPath, 'utf8');
  assert.ok(doc.includes('Oracle Encryption Key Rotation'), 'Covers Oracle key rotation');
  assert.ok(doc.includes('JWT Signing Key Rotation'), 'Covers JWT key rotation');
  assert.ok(doc.includes('Encryption Master Key Rotation'), 'Covers master key rotation');
  assert.ok(doc.includes('Database Credential Rotation'), 'Covers DB credential rotation');
  assert.ok(doc.includes('Entra Client Secret Rotation'), 'Covers Entra rotation');
  pass('16. Rotation doc covers all secret types');
} catch (err) {
  fail('16. Rotation doc covers all secret types', err);
}

// ── Test 17: Incident response procedures ────────────────────────────────
try {
  const docPath = path.resolve(repoRoot, 'docs/security/VYR-055_secrets_management_and_rotation.md');
  const doc = fs.readFileSync(docPath, 'utf8');
  assert.ok(doc.includes('Incident Response'), 'Has incident response section');
  assert.ok(doc.includes('Compromised Secret'), 'Covers compromised secret scenario');
  assert.ok(doc.includes('JWT Key Compromise'), 'Covers JWT compromise response');
  assert.ok(doc.includes('Encryption Key Compromise'), 'Covers encryption key compromise');
  assert.ok(doc.includes('15 minutes'), 'Specifies response time target');
  pass('17. Rotation doc includes incident response procedures');
} catch (err) {
  fail('17. Rotation doc includes incident response procedures', err);
}

// ── Test 18: Settings API does not return secrets ────────────────────────
try {
  const apiSrc = fs.readFileSync(path.join(backendSrc, 'routes/api.ts'), 'utf8');
  // Check GET /settings returns hasPassword (boolean) not actual password
  assert.ok(apiSrc.includes('hasPassword'), 'API returns hasPassword boolean');
  // Verify no route returns config.oracle.password directly
  const passwordLeakPattern = /res\.json\(.*config\.oracle\.password[^)]*\)/;
  assert.ok(!passwordLeakPattern.test(apiSrc), 'No route leaks oracle password in response');
  // Check for hasToken boolean pattern
  assert.ok(apiSrc.includes('hasToken') || apiSrc.includes('has_token'), 'API returns token presence indicator');
  pass('18. Settings API does not return secret values');
} catch (err) {
  fail('18. Settings API does not return secret values', err);
}

// ── Test 19: .env.example documents secrets ──────────────────────────────
try {
  const envExample = fs.readFileSync(path.resolve(repoRoot, '.env.example'), 'utf8');
  assert.ok(envExample.includes('ORACLE_ENCRYPTION_KEY'), '.env.example has ORACLE_ENCRYPTION_KEY');
  assert.ok(envExample.includes('JWT_PRIVATE_KEY') || envExample.includes('JWT_PRIVATE_KEY_PATH'), '.env.example has JWT key config');
  assert.ok(envExample.includes('DATABASE_URL') || envExample.includes('POSTGRES_HOST'), '.env.example has DB config');
  pass('19. .env.example documents required secrets');
} catch (err) {
  fail('19. .env.example documents required secrets', err);
}

// ── Test 20: secretsValidator classifies all critical secrets ────────────
try {
  const sv = require(path.join(distDir, 'security/secretsValidator.js'));
  const reqs = sv.getSecretRequirements();
  assert.ok(Array.isArray(reqs), 'getSecretRequirements returns array');
  const critical = reqs.filter(r => r.severity === 'CRITICAL');
  assert.ok(critical.length >= 3, 'At least 3 CRITICAL secrets defined');
  const names = critical.map(r => r.name);
  assert.ok(names.some(n => n.includes('Oracle Encryption')), 'Oracle Encryption Key is CRITICAL');
  assert.ok(names.some(n => n.includes('JWT')), 'JWT keys are CRITICAL');
  assert.ok(names.some(n => n.includes('Master Key') || n.includes('Encryption')), 'Master encryption is CRITICAL');
  pass('20. secretsValidator classifies all critical secrets');
} catch (err) {
  fail('20. secretsValidator classifies all critical secrets', err);
}

// ── Summary ──────────────────────────────────────────────────────────────
console.log('\n================================================================');
console.log(`  Results: ${passed} passed, ${failed} failed out of ${passed + failed}`);
console.log('================================================================');

if (failed > 0) {
  process.exit(1);
}
