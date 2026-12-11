import { oracleSyncService } from './oracleSyncService.js';

export class ScheduledSyncService {
  private timer: NodeJS.Timeout | null = null;
  private auditTimer: NodeJS.Timeout | null = null;
  private isInitialized = false;

  /**
   * Initializes the off-peak scheduled sync.
   * Runs daily at the configured off-peak hour (default: 23 = 11:00 PM).
   *
   * @param oracleService The oracleService instance used to perform data sync
   * @param targetHour The target hour in 24h format (default: 23 = 11:00 PM)
   */
  public initialize(oracleService: any, targetHour = 23): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    const envHour = process.env.SYNC_OFFPEAK_HOUR;
    const hour = envHour !== undefined ? parseInt(envHour, 10) : targetHour;
    const validHour = isNaN(hour) || hour < 0 || hour > 23 ? 23 : hour;

    this.scheduleNextRun(oracleService, validHour);
    this.scheduleAuditMidnightRun(oracleService, 0);
    console.log(`[ScheduledSyncService] Initialized off-peak synchronization schedule for ${validHour}:00 daily, and audit count sync at 00:00 (12:00 AM) daily.`);
  }

  private scheduleNextRun(oracleService: any, targetHour: number): void {
    const now = new Date();
    const nextRun = new Date();
    nextRun.setHours(targetHour, 0, 0, 0);

    // If target hour has already passed today, schedule for tomorrow
    if (now.getTime() >= nextRun.getTime()) {
      nextRun.setDate(nextRun.getDate() + 1);
    }

    const delayMs = nextRun.getTime() - now.getTime();
    const hoursAway = (delayMs / (1000 * 60 * 60)).toFixed(1);

    console.log(`[ScheduledSyncService] Next off-peak synchronization scheduled at ${nextRun.toLocaleString()} (~${hoursAway} hours from now).`);

    this.timer = setTimeout(async () => {
      console.log(`[ScheduledSyncService] Off-peak window reached (${targetHour}:00). Initiating background synchronization...`);
      try {
        // VYR-042 & VYR-043: Non-interactive execution under dedicated 'veyra-sync-worker' service identity.
        // Protected by distributed locking across replicas. Never passes or requires a human user's browser JWT.
        const syncResult = await oracleSyncService.runFullSync(oracleService, 'SCHEDULED_OFFPEAK_CRON');
        if (!syncResult.success && syncResult.message?.includes('already in progress')) {
          console.log('[ScheduledSyncService] Scheduled sync skipped: another worker replica currently holds the distributed lock.');
        }
      } catch (err: any) {
        console.error('[ScheduledSyncService] Nightly synchronization encountered error:', err.message);
      } finally {
        // Schedule next run for 24 hours later
        this.scheduleNextRun(oracleService, targetHour);
      }
    }, delayMs);

    if (this.timer && typeof (this.timer as any).unref === 'function') {
      (this.timer as any).unref();
    }
  }

  private scheduleAuditMidnightRun(oracleService: any, targetHour = 0): void {
    const now = new Date();
    const nextRun = new Date();
    nextRun.setHours(targetHour, 0, 0, 0);

    if (now.getTime() >= nextRun.getTime()) {
      nextRun.setDate(nextRun.getDate() + 1);
    }

    const delayMs = nextRun.getTime() - now.getTime();
    const hoursAway = (delayMs / (1000 * 60 * 60)).toFixed(1);

    console.log(`[ScheduledSyncService] Next midnight audit count sync scheduled at ${nextRun.toLocaleString()} (~${hoursAway} hours from now).`);

    this.auditTimer = setTimeout(async () => {
      console.log('[ScheduledSyncService] Midnight window reached (00:00). Initiating Yesterday audit count synchronization...');
      try {
        const { ingestionPipeline } = await import('./ingestionPipelineService.js');
        const syncResult = await ingestionPipeline.run({
          triggeredBy: 'SCHEDULED_MIDNIGHT_AUDIT',
          oracleService,
          domains: ['audit']
        });
        if (!syncResult.success && syncResult.message?.includes('already in progress')) {
          console.log('[ScheduledSyncService] Midnight audit sync skipped: another sync currently holds the distributed lock.');
        }
      } catch (err: any) {
        console.error('[ScheduledSyncService] Midnight audit count synchronization encountered error:', err.message);
      } finally {
        this.scheduleAuditMidnightRun(oracleService, targetHour);
      }
    }, delayMs);

    if (this.auditTimer && typeof (this.auditTimer as any).unref === 'function') {
      (this.auditTimer as any).unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.auditTimer) {
      clearTimeout(this.auditTimer);
      this.auditTimer = null;
    }
    this.isInitialized = false;
  }
}

export const scheduledSyncService = new ScheduledSyncService();
