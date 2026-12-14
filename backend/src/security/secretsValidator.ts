import crypto from 'crypto';

/**
 * VYR-055: Startup secrets validator
 * Classifies env vars, enforces presence in production, warns in development.
 * Closes GAP-004 (hardcoded fallback key) and GAP-022 (ephemeral JWT keys).
 */

export type SecretSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface SecretRequirement {
  name: string;
  envVars: string[];
  severity: SecretSeverity;
  description: string;
  gapId?: string;
  devFallback?: 'ephemeral' | 'warn' | 'skip';
}

const SECRET_REQUIREMENTS: SecretRequirement[] = [
  {
    name: 'Oracle Encryption Key',
    envVars: ['ORACLE_ENCRYPTION_KEY'],
    severity: 'CRITICAL',
    description: 'AES-256 key for Oracle credential storage',
    gapId: 'GAP-004',
    devFallback: 'ephemeral',
  },
  {
    name: 'Encryption Master Key',
    envVars: ['VEYRA_ENCRYPTION_MASTER_KEY', 'VEYRA_KMS_MASTER_KEY', 'ORACLE_ENCRYPTION_KEY'],
    severity: 'CRITICAL',
    description: 'Master encryption key for field-level and envelope encryption',
    devFallback: 'ephemeral',
  },
  {
    name: 'JWT Signing Keys',
    envVars: ['JWT_PRIVATE_KEY', 'JWT_PRIVATE_KEY_PATH'],
    severity: 'CRITICAL',
    description: 'RSA private key for JWT signing',
    gapId: 'GAP-022',
    devFallback: 'ephemeral',
  },
  {
    name: 'Database Connection',
    envVars: ['DATABASE_URL', 'DATABASE_URI', 'POSTGRES_HOST'],
    severity: 'HIGH',
    description: 'PostgreSQL connection credentials',
    devFallback: 'warn',
  },
  {
    name: 'Entra Client Secret',
    envVars: ['ENTRA_CLIENT_SECRET', 'AZURE_CLIENT_SECRET'],
    severity: 'HIGH',
    description: 'Microsoft Entra ID client secret for OIDC',
    devFallback: 'skip',
  },
  {
    name: 'Oracle Credentials',
    envVars: ['ORACLE_PASSWORD', 'ORACLE_TOKEN'],
    severity: 'MEDIUM',
    description: 'Oracle Fusion access credentials',
    devFallback: 'warn',
  },
  {
    name: 'AI API Key',
    envVars: ['TOGETHER_API_KEY', 'GROQ_API_KEY'],
    severity: 'LOW',
    description: 'Together/Groq AI engine API key',
    devFallback: 'skip',
  },
];

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  summary: { present: number; missing: number; ephemeral: number };
}

function hasAnyEnvVar(envVars: string[]): boolean {
  return envVars.some(v => {
    const val = process.env[v];
    return val !== undefined && val.trim() !== '';
  });
}

export function isProduction(): boolean {
  const env = (process.env.NODE_ENV || '').toLowerCase();
  return env === 'production' || env === 'prod';
}

export function isStaging(): boolean {
  const env = (process.env.NODE_ENV || '').toLowerCase();
  return env === 'staging' || env === 'stage';
}

export function generateEphemeralKey(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function validateSecrets(): ValidationResult {
  const prod = isProduction();
  const staging = isStaging();
  const strictMode = prod || staging;
  const errors: string[] = [];
  const warnings: string[] = [];
  let present = 0;
  let missing = 0;
  let ephemeral = 0;

  for (const req of SECRET_REQUIREMENTS) {
    const found = hasAnyEnvVar(req.envVars);

    if (found) {
      present++;
      continue;
    }

    if (strictMode && (req.severity === 'CRITICAL' || req.severity === 'HIGH')) {
      // Entra secret is only required when AUTH_PROVIDER=ENTRA
      if (req.name === 'Entra Client Secret') {
        const authProvider = (process.env.AUTH_PROVIDER || 'LOCAL').trim().toUpperCase();
        if (authProvider !== 'ENTRA') {
          continue;
        }
      }

      errors.push(
        `[${req.severity}] ${req.name} is not configured. ` +
        `Set one of: ${req.envVars.join(', ')}` +
        (req.gapId ? ` (${req.gapId})` : '')
      );
      missing++;
    } else if (!strictMode) {
      if (req.devFallback === 'ephemeral') {
        warnings.push(
          `[DEV] ${req.name}: using ephemeral/generated fallback. ` +
          `Set ${req.envVars[0]} for persistent behavior.` +
          (req.gapId ? ` (${req.gapId})` : '')
        );
        ephemeral++;
      } else if (req.devFallback === 'warn') {
        warnings.push(
          `[DEV] ${req.name}: not configured. ` +
          `Set one of: ${req.envVars.join(', ')}`
        );
        missing++;
      } else {
        missing++;
      }
    } else {
      missing++;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary: { present, missing, ephemeral },
  };
}

export function enforceSecrets(): void {
  const result = validateSecrets();

  for (const w of result.warnings) {
    console.warn(`[SecretsValidator] ${w}`);
  }

  if (!result.valid) {
    console.error('╔══════════════════════════════════════════════════════════════╗');
    console.error('║  FATAL: Missing required secrets for production deployment  ║');
    console.error('╚══════════════════════════════════════════════════════════════╝');
    for (const e of result.errors) {
      console.error(`[SecretsValidator] ${e}`);
    }
    console.error(
      `\n[SecretsValidator] ${result.summary.missing} secret(s) missing. ` +
      `Configure them before starting in production.`
    );
    process.exit(1);
  }

  const env = isProduction() ? 'production' : isStaging() ? 'staging' : 'development';
  console.log(
    `[SecretsValidator] Environment: ${env} | ` +
    `Secrets: ${result.summary.present} present, ${result.summary.ephemeral} ephemeral, ${result.summary.missing} optional-missing`
  );
}

export function getSecretRequirements(): SecretRequirement[] {
  return [...SECRET_REQUIREMENTS];
}
