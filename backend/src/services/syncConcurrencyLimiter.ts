/**
 * VEYRA-302: Bounded Concurrency Limiter for Oracle Sync & DB Writes
 *
 * Ensures background/worker Oracle synchronization never saturates the Oracle
 * REST/BIP endpoints or exhausts the PostgreSQL connection pool needed for
 * concurrent user read traffic (Dashboards, Reports, Ask VEYRA).
 */

export interface LimiterStats {
  name: string;
  maxConcurrency: number;
  active: number;
  queued: number;
  peakActive: number;
  totalExecuted: number;
}

export class BoundedConcurrencyLimiter {
  private active = 0;
  private peakActive = 0;
  private totalExecuted = 0;
  private queue: Array<() => void> = [];

  constructor(
    public readonly name: string,
    private maxConcurrency: number
  ) {
    this.maxConcurrency = Math.max(1, Math.trunc(maxConcurrency));
  }

  public setMaxConcurrency(nextMax: number): void {
    this.maxConcurrency = Math.max(1, Math.trunc(nextMax));
  }

  public async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      this.totalExecuted++;
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active++;
      if (this.active > this.peakActive) this.peakActive = this.active;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active++;
        if (this.active > this.peakActive) this.peakActive = this.active;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  public getStats(): LimiterStats {
    return {
      name: this.name,
      maxConcurrency: this.maxConcurrency,
      active: this.active,
      queued: this.queue.length,
      peakActive: this.peakActive,
      totalExecuted: this.totalExecuted
    };
  }
}

export function resolveSyncConcurrencyConfig(): {
  maxOracleRequests: number;
  maxDbWrites: number;
  poolReserveRatio: number;
} {
  const rawPoolMax = Number(process.env.POSTGRES_POOL_MAX || 10);
  const poolMax = Number.isFinite(rawPoolMax) && rawPoolMax > 0 ? rawPoolMax : 10;

  // Reserve >= 60% of PostgreSQL pool for interactive API reads (VEYRA-103 contention baseline)
  const poolSafeWriteCap = Math.max(1, Math.floor(poolMax * 0.4));
  const envDbWrites = parseInt(process.env.SYNC_MAX_DB_WRITE_CONCURRENCY || '2', 10);
  const maxDbWrites = Math.min(Math.max(1, Number.isNaN(envDbWrites) ? 2 : envDbWrites), poolSafeWriteCap);

  const envOracleReq = parseInt(process.env.SYNC_MAX_ORACLE_CONCURRENCY || '3', 10);
  const maxOracleRequests = Math.min(Math.max(1, Number.isNaN(envOracleReq) ? 3 : envOracleReq), 6);

  return {
    maxOracleRequests,
    maxDbWrites,
    poolReserveRatio: Number(((poolMax - maxDbWrites) / poolMax).toFixed(2))
  };
}

const initialCfg = resolveSyncConcurrencyConfig();

export const oracleRequestLimiter = new BoundedConcurrencyLimiter(
  'OracleApiRequests',
  initialCfg.maxOracleRequests
);

export const dbWriteLimiter = new BoundedConcurrencyLimiter(
  'PostgresSyncWrites',
  initialCfg.maxDbWrites
);
