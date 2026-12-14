/**
 * VEYRA-301: Independent Oracle Synchronization Worker Entry Point
 *
 * Runs Oracle -> PostgreSQL ingestion completely outside the Express HTTP server:
 *   1. Validates PostgreSQL & Oracle Fusion configuration at startup without logging secrets.
 *   2. Reuses the unified `ingestionPipeline` service (global scope: Controls, Incidents,
 *      Role Hierarchy, Users/Roles, and optional Audit Trail).
 *   3. Handles SIGTERM / SIGINT gracefully both when idle and during an active sync run,
 *      releasing distributed locks, preserving recoverable checkpoints, and closing DB pools.
 *
 * CLI usage:
 *   npm --prefix backend run worker:sync -- --once
 *   npm --prefix backend run worker:sync -- --once --domains=controls,usersRoles
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config, loadPersistedConfig } from '../config.js';
import { pool, readOnlyPool, query } from '../db.js';
import { oracleService } from '../services/oracleService.js';
import { ingestionPipeline, ALL_SYNC_DOMAINS, type SyncDomain, type PipelineResult } from '../services/ingestionPipelineService.js';
import { distributedLockService } from '../services/distributedLockService.js';
import { sanitizeErrorMessage } from '../security/auditRedaction.js';

export interface WorkerConfigValidation {
  valid: boolean;
  errors: string[];
  oracleHost: string;
  environmentMode: string;
}

export interface WorkerRunOptions {
  domains?: SyncDomain[];
  triggeredBy?: string;
  validateDbConnection?: boolean;
  skipPoolClose?: boolean;
  exitOnSignal?: boolean;
  oracleServiceOverride?: any;
}

export interface WorkerRunOutcome {
  success: boolean;
  exitCode: number;
  abortedBySignal?: string;
  pipelineResult?: PipelineResult;
  errors: string[];
}

export const WORKER_GLOBAL_DOMAINS: readonly SyncDomain[] = [
  ...ALL_SYNC_DOMAINS,
  'audit'
];

/**
 * Validates required Oracle and PostgreSQL settings without ever printing
 * credentials, passwords, or connection strings to stdout/stderr.
 */
export async function validateWorkerStartupConfig(opts?: {
  checkDbReachable?: boolean;
  oracleSvc?: any;
}): Promise<WorkerConfigValidation> {
  const errors: string[] = [];
  const svc = opts?.oracleSvc || oracleService;

  try {
    loadPersistedConfig();
  } catch (err: any) {
    errors.push(`Persisted config load warning: ${sanitizeErrorMessage(err)}`);
  }

  const hasPgUrl = Boolean(process.env.DATABASE_URL || process.env.DATABASE_URI);
  const hasPgHost = Boolean(process.env.POSTGRES_HOST || '127.0.0.1');
  if (!hasPgUrl && !hasPgHost) {
    errors.push('PostgreSQL configuration missing (set DATABASE_URL or POSTGRES_HOST/POSTGRES_DB).');
  }

  const oracleHost = String(config.oracle?.baseUrl || '').trim();
  if (!oracleHost || !/^https?:\/\//i.test(oracleHost)) {
    errors.push('Oracle Fusion base URL is missing or invalid (ORACLE_FUSION_BASE_URL).');
  }

  if (config.environmentMode === 'ORACLE_FUSION') {
    const hasBasic = Boolean(config.oracle?.username && config.oracle?.password);
    const hasBearer = Boolean(config.oracle?.token);
    const configuredViaSvc = typeof svc?.isConfigured === 'function' ? svc.isConfigured() : false;
    if (!hasBasic && !hasBearer && !configuredViaSvc) {
      errors.push('Oracle Fusion credentials missing (configure ORACLE_USERNAME/ORACLE_PASSWORD or ORACLE_TOKEN).');
    }
  }

  if (opts?.checkDbReachable) {
    try {
      await query('SELECT 1 AS ok', [], 0);
    } catch (dbErr: any) {
      errors.push(`PostgreSQL connectivity check failed: ${sanitizeErrorMessage(dbErr)}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    oracleHost: oracleHost.replace(/\/\/[^@]+@/, '//[REDACTED]@'),
    environmentMode: config.environmentMode
  };
}

export function parseWorkerCliArgs(argv: string[]): {
  domains: SyncDomain[];
  triggeredBy: string;
  checkConfigOnly: boolean;
} {
  let domains: SyncDomain[] = [...ALL_SYNC_DOMAINS];
  let triggeredBy = 'SYNC_WORKER_CLI';
  let checkConfigOnly = false;

  for (const arg of argv) {
    if (arg.startsWith('--domains=')) {
      const rawList = arg
        .slice('--domains='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as SyncDomain[];
      const validSet = new Set<SyncDomain>([
        'controls',
        'roleHierarchy',
        'audit',
        'usersRoles',
        'roles',
        'users',
        'userAccess'
      ]);
      const filtered = rawList.filter((d) => validSet.has(d));
      if (filtered.length > 0) domains = filtered;
    } else if (arg.startsWith('--triggered-by=')) {
      triggeredBy = arg.slice('--triggered-by='.length).trim() || triggeredBy;
    } else if (arg === '--check-config') {
      checkConfigOnly = true;
    }
  }

  return { domains, triggeredBy, checkConfigOnly };
}

export async function closeWorkerResources(): Promise<void> {
  try {
    await distributedLockService.releaseAllHeldLocks();
  } catch (err: any) {
    console.warn(`[SyncWorker] Lock release warning during shutdown: ${sanitizeErrorMessage(err)}`);
  }

  try {
    if (readOnlyPool && readOnlyPool !== pool) {
      await readOnlyPool.end();
    }
  } catch {}

  try {
    await pool.end();
  } catch {}
}

/**
 * Executes a single independent synchronization cycle with graceful signal handling
 * and deterministic resource cleanup.
 */
export async function runOracleSyncWorker(options: WorkerRunOptions = {}): Promise<WorkerRunOutcome> {
  const oracleSvc = options.oracleServiceOverride || oracleService;
  const triggeredBy = options.triggeredBy || 'SYNC_WORKER_CLI';
  const domains = options.domains && options.domains.length > 0 ? options.domains : [...ALL_SYNC_DOMAINS];

  const validation = await validateWorkerStartupConfig({
    checkDbReachable: Boolean(options.validateDbConnection),
    oracleSvc
  });

  if (!validation.valid) {
    console.error(`[SyncWorker] Startup validation failed: ${validation.errors.join(' | ')}`);
    if (!options.skipPoolClose) {
      await closeWorkerResources();
    }
    return {
      success: false,
      exitCode: 1,
      errors: validation.errors
    };
  }

  console.log(
    `[SyncWorker] Starting independent sync (mode=${validation.environmentMode}, host=${validation.oracleHost}, domains=${domains.join(',')}, triggeredBy=${triggeredBy})`
  );

  let abortedBySignal: string | undefined;
  let shutdownPromise: Promise<void> | null = null;

  const handleSignal = (sig: NodeJS.Signals) => {
    if (abortedBySignal) return;
    abortedBySignal = sig;
    console.warn(`[SyncWorker] Received ${sig} — initiating graceful shutdown and releasing locks...`);
    shutdownPromise = (async () => {
      await distributedLockService.releaseAllHeldLocks().catch(() => {});
      if (!options.skipPoolClose) {
        await closeWorkerResources();
      }
      if (options.exitOnSignal) {
        process.exit(0);
      }
    })();
  };

  const onSigTerm = () => handleSignal('SIGTERM');
  const onSigInt = () => handleSignal('SIGINT');
  process.on('SIGTERM', onSigTerm);
  process.on('SIGINT', onSigInt);

  try {
    if (typeof oracleSvc?.recreateClient === 'function') {
      oracleSvc.recreateClient();
    }

    const pipelineResult = await ingestionPipeline.run({
      triggeredBy,
      domains,
      oracleService: oracleSvc
    });

    if (shutdownPromise) {
      await shutdownPromise;
    }

    const ok = Boolean(pipelineResult?.success) && !abortedBySignal;
    console.log(
      `[SyncWorker] Finished sync cycle (success=${ok}, durationMs=${pipelineResult?.durationMs ?? 0}, abortedBy=${abortedBySignal || 'none'})`
    );

    return {
      success: ok,
      exitCode: ok ? 0 : 1,
      ...(abortedBySignal ? { abortedBySignal } : {}),
      pipelineResult,
      errors: ok ? [] : [pipelineResult?.message || 'Sync failed']
    };
  } catch (err: any) {
    const safeErr = sanitizeErrorMessage(err);
    console.error(`[SyncWorker] Unhandled worker error: ${safeErr}`);
    return {
      success: false,
      exitCode: 1,
      ...(abortedBySignal ? { abortedBySignal } : {}),
      errors: [safeErr]
    };
  } finally {
    process.removeListener('SIGTERM', onSigTerm);
    process.removeListener('SIGINT', onSigInt);
    if (!options.skipPoolClose && !shutdownPromise) {
      await closeWorkerResources();
    }
  }
}

const isDirectExecution = (() => {
  try {
    const thisFile = path.resolve(fileURLToPath(import.meta.url));
    const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
    return thisFile === entryFile;
  } catch {
    return false;
  }
})();

if (isDirectExecution) {
  const cli = parseWorkerCliArgs(process.argv.slice(2));
  if (cli.checkConfigOnly) {
    validateWorkerStartupConfig({ checkDbReachable: false })
      .then((res) => {
        console.log(JSON.stringify({ valid: res.valid, environmentMode: res.environmentMode, oracleHost: res.oracleHost, errors: res.errors }));
        process.exit(res.valid ? 0 : 1);
      })
      .catch((err) => {
        console.error(`[SyncWorker] Config check failed: ${sanitizeErrorMessage(err)}`);
        process.exit(1);
      });
  } else {
    runOracleSyncWorker({
      domains: cli.domains,
      triggeredBy: cli.triggeredBy,
      validateDbConnection: true,
      exitOnSignal: true
    }).then((outcome) => {
      process.exit(outcome.exitCode);
    });
  }
}
