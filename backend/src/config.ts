import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables from the parent directories or workspace root if needed
dotenv.config({ path: path.join(__dirname, '../../.env') });
dotenv.config({ path: path.join(__dirname, '../.env') });
dotenv.config({ path: path.join(process.cwd(), '../.env') });
dotenv.config(); // fallback to current working directory .env

function parseRoleMapping(raw?: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') {
          result[k.trim()] = v.trim().toUpperCase();
        }
      }
      return result;
    } catch {
      console.warn('[Config] Failed to parse ENTRA_ROLE_MAPPING as JSON, falling back to empty mapping.');
      return {};
    }
  }
  const result: Record<string, string> = {};
  for (const pair of trimmed.split(',')) {
    const [claim, role] = pair.split(':').map(s => s?.trim());
    if (claim && role) {
      result[claim] = role.toUpperCase();
    }
  }
  return result;
}

export const config = {
  port: process.env.PORT ? parseInt(process.env.PORT, 10) : 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  environmentMode: (process.env.ENVIRONMENT_MODE || 'ORACLE_FUSION').toUpperCase() as 'DEMO' | 'ORACLE_FUSION',
  authProvider: (process.env.AUTH_PROVIDER || 'LOCAL').trim().toUpperCase() as 'LOCAL' | 'ENTRA',
  entra: {
    tenantId: process.env.ENTRA_TENANT_ID || process.env.AZURE_TENANT_ID || '',
    clientId: process.env.ENTRA_CLIENT_ID || process.env.AZURE_CLIENT_ID || '',
    clientSecret: process.env.ENTRA_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET || '',
    redirectUri: process.env.ENTRA_REDIRECT_URI || '',
    jitProvisioning: process.env.ENTRA_JIT_PROVISIONING === 'true',
    defaultRole: (process.env.ENTRA_DEFAULT_ROLE || 'AUDIT_USER').trim().toUpperCase(),
    roleMapping: parseRoleMapping(process.env.ENTRA_ROLE_MAPPING),
    requireRoleMapping: process.env.ENTRA_REQUIRE_ROLE_MAPPING === 'true',
  },
  oracle: {
    baseUrl: process.env.ORACLE_FUSION_BASE_URL || process.env.FUSION_HOST || 'https://eiiv-dev14.fa.us6.oraclecloud.com',
    authType: (process.env.ORACLE_AUTH_TYPE || 'BASIC').toUpperCase() as 'BASIC' | 'BEARER',
    username: process.env.ORACLE_USERNAME || '',
    password: process.env.ORACLE_PASSWORD || '',
    token: process.env.ORACLE_TOKEN || '',
  },
  jwt: {
    issuer: process.env.JWT_ISSUER || 'veyra',
    audience: process.env.JWT_AUDIENCE || 'veyra-api',
    keyId: process.env.JWT_KEY_ID || 'veyra-key-1',
    privateKey: process.env.JWT_PRIVATE_KEY || '',
    publicKey: process.env.JWT_PUBLIC_KEY || '',
    privateKeyPath: process.env.JWT_PRIVATE_KEY_PATH || '',
    publicKeyPath: process.env.JWT_PUBLIC_KEY_PATH || '',
    previousPublicKey: process.env.JWT_PREVIOUS_PUBLIC_KEY || '',
    previousKeyId: process.env.JWT_PREVIOUS_KEY_ID || '',
  }
};

const CONFIG_FILE_PATH = path.join(__dirname, '../oracle_config.json');

// VYR-055 / GAP-004: No hardcoded fallback — require explicit key or generate ephemeral for dev
const ENCRYPTION_KEY_RAW = process.env.ORACLE_ENCRYPTION_KEY || '';
let ENCRYPTION_KEY: Buffer;

if (ENCRYPTION_KEY_RAW) {
  ENCRYPTION_KEY = crypto.createHash('sha256').update(ENCRYPTION_KEY_RAW).digest();
} else {
  const nodeEnv = (process.env.NODE_ENV || '').toLowerCase();
  if (nodeEnv === 'production' || nodeEnv === 'prod') {
    console.error('[Config] FATAL: ORACLE_ENCRYPTION_KEY is required in production (GAP-004).');
    process.exit(1);
  }
  console.warn('[Config] ORACLE_ENCRYPTION_KEY not set — using ephemeral key. Encrypted data will not survive restarts.');
  ENCRYPTION_KEY = crypto.randomBytes(32);
}

// VYR-055 / GAP-012: Upgraded from AES-256-CBC to AES-256-GCM (authenticated encryption)
const GCM_ALGORITHM = 'aes-256-gcm';
const GCM_IV_LENGTH = 12;
const GCM_AUTH_TAG_LENGTH = 16;

export function encrypt(text: string): string {
  if (!text) return '';
  const iv = crypto.randomBytes(GCM_IV_LENGTH);
  const cipher = crypto.createCipheriv(GCM_ALGORITHM, ENCRYPTION_KEY, iv, { authTagLength: GCM_AUTH_TAG_LENGTH });
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return 'gcm:' + iv.toString('hex') + ':' + encrypted + ':' + authTag;
}

export function decrypt(text: string): string {
  if (!text) return '';
  const parts = text.split(':');

  // GCM format: gcm:<iv>:<ciphertext>:<authTag>
  if (parts.length === 4 && parts[0] === 'gcm') {
    try {
      const iv = Buffer.from(parts[1], 'hex');
      const encryptedText = Buffer.from(parts[2], 'hex');
      const authTag = Buffer.from(parts[3], 'hex');
      const decipher = crypto.createDecipheriv(GCM_ALGORITHM, ENCRYPTION_KEY, iv, { authTagLength: GCM_AUTH_TAG_LENGTH });
      decipher.setAuthTag(authTag);
      let decrypted = decipher.update(encryptedText, undefined, 'utf8') as string;
      decrypted += decipher.final('utf8') as string;
      return decrypted;
    } catch (err) {
      console.error('[Crypto Error] GCM decryption failed — ciphertext may be tampered.', (err as Error).message);
      return '';
    }
  }

  // Legacy CBC migration: iv:ciphertext (2 parts)
  if (parts.length === 2) {
    try {
      const iv = Buffer.from(parts[0], 'hex');
      const encryptedText = Buffer.from(parts[1], 'hex');
      const decipher = crypto.createDecipheriv('aes-256-cbc', ENCRYPTION_KEY, iv);
      let decrypted = decipher.update(encryptedText, undefined, 'utf8') as string;
      decrypted += decipher.final('utf8') as string;
      console.warn('[Crypto] Decrypted legacy CBC ciphertext. It will be re-encrypted as GCM on next save.');
      return decrypted;
    } catch {
      // Not valid CBC either — treat as plaintext migration
      return text;
    }
  }

  // Plaintext migration fallback
  return text;
}

export function loadPersistedConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE_PATH)) {
      const fileData = fs.readFileSync(CONFIG_FILE_PATH, 'utf8');
      const persisted = JSON.parse(fileData);
      
      if (persisted.environmentMode !== undefined) {
        config.environmentMode = persisted.environmentMode;
      }
      if (persisted.oracle) {
        if (persisted.oracle.baseUrl !== undefined) config.oracle.baseUrl = persisted.oracle.baseUrl;
        if (persisted.oracle.authType !== undefined) config.oracle.authType = persisted.oracle.authType;
        if (persisted.oracle.username !== undefined) config.oracle.username = persisted.oracle.username;
        if (persisted.oracle.password !== undefined) {
          config.oracle.password = decrypt(persisted.oracle.password);
        }
        if (persisted.oracle.token !== undefined) {
          config.oracle.token = decrypt(persisted.oracle.token);
        }
      }
      console.log(`[Config] Loaded persisted configuration from ${CONFIG_FILE_PATH}`);
    }
  } catch (err) {
    console.error(`[Config Error] Failed to load persisted configuration:`, err);
  }
}

// Ensure persisted configuration is loaded on module import
loadPersistedConfig();

export function savePersistedConfig() {
  try {
    const dataToSave = {
      environmentMode: config.environmentMode,
      oracle: {
        baseUrl: config.oracle.baseUrl,
        authType: config.oracle.authType,
        username: config.oracle.username,
        password: encrypt(config.oracle.password),
        token: encrypt(config.oracle.token),
      }
    };
    
    // Write configuration atomically to prevent file corruption
    const tempFilePath = CONFIG_FILE_PATH + '.tmp';
    fs.writeFileSync(tempFilePath, JSON.stringify(dataToSave, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tempFilePath, CONFIG_FILE_PATH);
    
    console.log(`[Config] Persisted configuration saved to ${CONFIG_FILE_PATH}`);
  } catch (err) {
    console.error(`[Config Error] Failed to save persisted configuration:`, err);
    throw new Error(`Failed to save configuration: ${(err as Error).message}`);
  }
}

export function validateConfig() {
  const isProd = (config.nodeEnv || '').toLowerCase() === 'production' || (config.nodeEnv || '').toLowerCase() === 'prod';

  // VYR-055: Production secrets enforcement
  if (isProd) {
    const missingCritical: string[] = [];

    if (!process.env.ORACLE_ENCRYPTION_KEY) {
      missingCritical.push('ORACLE_ENCRYPTION_KEY (GAP-004)');
    }
    if (!process.env.JWT_PRIVATE_KEY && !process.env.JWT_PRIVATE_KEY_PATH) {
      missingCritical.push('JWT_PRIVATE_KEY or JWT_PRIVATE_KEY_PATH (GAP-022)');
    }
    if (!process.env.DATABASE_URL && !process.env.DATABASE_URI && !process.env.POSTGRES_HOST) {
      missingCritical.push('DATABASE_URL / DATABASE_URI / POSTGRES_HOST');
    }
    const needsEncMaster = !(process.env.VEYRA_ENCRYPTION_MASTER_KEY || process.env.VEYRA_KMS_MASTER_KEY || process.env.ORACLE_ENCRYPTION_KEY);
    if (needsEncMaster) {
      missingCritical.push('VEYRA_ENCRYPTION_MASTER_KEY or VEYRA_KMS_MASTER_KEY');
    }

    if (missingCritical.length > 0) {
      throw new Error(
        `[Config Error] Production deployment blocked — missing critical secrets:\n` +
        missingCritical.map(s => `  • ${s}`).join('\n') +
        `\nConfigure these secrets before deploying to production.`
      );
    }
  }

  // 1. Validate AUTH_PROVIDER deployment configuration (fails closed if invalid or missing required keys)
  const providerType = config.authProvider;
  if (providerType !== 'LOCAL' && providerType !== 'ENTRA') {
    throw new Error(`[Config Error] Invalid AUTH_PROVIDER "${providerType}". Supported providers are LOCAL and ENTRA.`);
  }

  if (providerType === 'ENTRA') {
    const missing: string[] = [];
    if (!config.entra.tenantId || config.entra.tenantId.trim() === '') missing.push('ENTRA_TENANT_ID');
    if (!config.entra.clientId || config.entra.clientId.trim() === '') missing.push('ENTRA_CLIENT_ID');
    if (!config.entra.redirectUri || config.entra.redirectUri.trim() === '') missing.push('ENTRA_REDIRECT_URI');
    if (isProd && !config.entra.clientSecret) missing.push('ENTRA_CLIENT_SECRET');
    if (missing.length > 0) {
      throw new Error(`[Config Error] AUTH_PROVIDER is set to ENTRA, but required configuration is missing: ${missing.join(', ')}.`);
    }
  }

  if (providerType === 'LOCAL') {
    const hasDb = Boolean(process.env.DATABASE_URL || process.env.DATABASE_URI || process.env.POSTGRES_HOST);
    if (!hasDb) {
      console.warn('[Config Warning] AUTH_PROVIDER is set to LOCAL, but no PostgreSQL configuration (DATABASE_URL / DATABASE_URI / POSTGRES_HOST) was detected.');
    }
  }

  // 2. Validate Oracle configuration if active
  if (config.environmentMode === 'ORACLE_FUSION') {
    if (!config.oracle.baseUrl) {
      console.warn('[Config Warning] ENVIRONMENT_MODE is set to ORACLE_FUSION, but ORACLE_FUSION_BASE_URL is missing.');
    }
  }
}
