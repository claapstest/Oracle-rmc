import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { auditProductCatalogService } from './auditProductCatalogService.js';
import { oracleService } from './oracleService.js';

export interface AuditExportProductSelection {
  productId: string;
  businessObjectMode: 'ALL' | 'SELECTED';
  businessObjectIds?: string[];
}

export interface StartAuditExportJobInput {
  products: AuditExportProductSelection[];
  fromDate: string;
  toDate: string;
  eventType?: string;
  username?: string;
  requestedBy?: string;
}

export type AuditExportJobStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface AuditExportJobProgress {
  jobId: string;
  status: AuditExportJobStatus;
  progress: number;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  rowsWritten: number;
  currentProduct: string;
  currentBusinessObject: string;
  stageMessage: string;
  error?: string;
  filename: string;
  createdAt: string;
  completedAt?: string;
}

interface ExportTask {
  productId: string;
  productDisplayName: string;
  businessObjectId?: string;
  boDisplayName: string;
  fromDate: string;
  toDate: string;
}

interface AuditExportJobRecord extends AuditExportJobProgress {
  filePath: string;
  cancelled: boolean;
  input: StartAuditExportJobInput;
  tasks: ExportTask[];
}

const EXPORT_DIR = path.join(os.tmpdir(), 'oracle-rmc-audit-exports');
const JOB_TTL_MS = 60 * 60 * 1000; // 1 hour retention after completion
const CONCURRENCY = 2;

function ensureExportDir(): void {
  if (!fs.existsSync(EXPORT_DIR)) {
    fs.mkdirSync(EXPORT_DIR, { recursive: true });
  }
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildDateChunks(startIso: string, endIso: string): Array<{ fromDate: string; toDate: string }> {
  const sParts = startIso.split('-').map(Number);
  const eParts = endIso.split('-').map(Number);
  let curMs = Date.UTC(sParts[0], sParts[1] - 1, sParts[2]);
  const endMs = Date.UTC(eParts[0], eParts[1] - 1, eParts[2]);

  if (curMs > endMs) {
    const tmp = curMs;
    curMs = endMs;
    const swappedEnd = tmp;
    return buildDateChunks(
      new Date(curMs).toISOString().split('T')[0],
      new Date(swappedEnd).toISOString().split('T')[0]
    );
  }

  const chunks: Array<{ fromDate: string; toDate: string }> = [];
  const dayMs = 24 * 60 * 60 * 1000;
  const fmtUtc = (ms: number) => new Date(ms).toISOString().split('T')[0];

  while (curMs <= endMs) {
    const chunkEndMs = Math.min(curMs + 29 * dayMs, endMs);
    chunks.push({ fromDate: fmtUtc(curMs), toDate: fmtUtc(chunkEndMs) });
    curMs = chunkEndMs + dayMs;
  }

  return chunks;
}

function formatLogDate(log: any): string {
  if (log?.date) return String(log.date);
  if (log?.timestamp) {
    const d = new Date(log.timestamp);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return '';
}

class AuditExportJobService {
  private jobs = new Map<string, AuditExportJobRecord>();

  constructor() {
    ensureExportDir();
    // Periodic cleanup of expired jobs and temp files
    const timer = setInterval(() => this.cleanupExpiredJobs(), 10 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  private cleanupExpiredJobs(): void {
    const now = Date.now();
    for (const [jobId, job] of this.jobs.entries()) {
      if (job.completedAt && now - new Date(job.completedAt).getTime() > JOB_TTL_MS) {
        this.deleteJobFiles(job);
        this.jobs.delete(jobId);
      }
    }
  }

  private deleteJobFiles(job: AuditExportJobRecord): void {
    try {
      if (job.filePath && fs.existsSync(job.filePath)) {
        fs.unlinkSync(job.filePath);
      }
    } catch (err) {
      console.warn(`[AuditExportJob] Failed to remove temp file ${job.filePath}:`, (err as Error).message);
    }
  }

  public startJob(input: StartAuditExportJobInput): AuditExportJobProgress {
    if (!Array.isArray(input.products) || input.products.length === 0) {
      throw new Error('At least one product must be selected for audit export.');
    }

    const isoRegex = /^\d{4}-\d{2}-\d{2}$/;
    const toDate = isoRegex.test(String(input.toDate || '').trim())
      ? String(input.toDate).trim()
      : new Date().toISOString().split('T')[0];
    const fromDate = isoRegex.test(String(input.fromDate || '').trim())
      ? String(input.fromDate).trim()
      : toDate;

    const catalog = auditProductCatalogService.getPublicCatalog();
    const catalogById = new Map(catalog.map((p) => [p.id, p]));
    const dateChunks = buildDateChunks(fromDate, toDate);
    const tasks: ExportTask[] = [];

    for (const sel of input.products) {
      const prod = catalogById.get(sel.productId);
      if (!prod) continue;

      const productDisplayName = (prod.displayName || prod.productName || prod.id)
        .replace(/\s*\([^)]*\)$/, '')
        .trim();

      if (!prod.requiresBusinessObjectType || !prod.businessObjects || prod.businessObjects.length === 0) {
        for (const chunk of dateChunks) {
          tasks.push({
            productId: prod.id,
            productDisplayName,
            businessObjectId: undefined,
            boDisplayName: 'All Platform Events',
            fromDate: chunk.fromDate,
            toDate: chunk.toDate
          });
        }
        continue;
      }

      const supportedBos = prod.businessObjects.filter(
        (bo) => bo.isSupported !== false && bo.status !== 'UNSUPPORTED'
      );

      let targetBos = supportedBos;
      if (sel.businessObjectMode === 'SELECTED') {
        const selectedSet = new Set(Array.isArray(sel.businessObjectIds) ? sel.businessObjectIds : []);
        targetBos = supportedBos.filter((bo) => selectedSet.has(bo.id));
      }

      for (const bo of targetBos) {
        for (const chunk of dateChunks) {
          tasks.push({
            productId: prod.id,
            productDisplayName,
            businessObjectId: bo.id,
            boDisplayName: bo.displayName,
            fromDate: chunk.fromDate,
            toDate: chunk.toDate
          });
        }
      }
    }

    if (tasks.length === 0) {
      throw new Error('No supported business objects or date chunks matched your selection.');
    }

    ensureExportDir();
    const jobId = crypto.randomUUID();
    const filename = `audit_history_${fromDate}_to_${toDate}.csv`;
    const filePath = path.join(EXPORT_DIR, `audit_export_${jobId}.csv`);

    const job: AuditExportJobRecord = {
      jobId,
      status: 'PENDING',
      progress: 2,
      totalTasks: tasks.length,
      completedTasks: 0,
      failedTasks: 0,
      rowsWritten: 0,
      currentProduct: tasks[0].productDisplayName,
      currentBusinessObject: tasks[0].boDisplayName,
      stageMessage: `Queued ${tasks.length} audit fetch ${tasks.length === 1 ? 'task' : 'tasks'}...`,
      filename,
      createdAt: new Date().toISOString(),
      filePath,
      cancelled: false,
      input: {
        ...input,
        fromDate,
        toDate
      },
      tasks
    };

    this.jobs.set(jobId, job);

    // Run asynchronously in background
    void this.executeJob(job);

    return this.toPublicProgress(job);
  }

  public getJobStatus(jobId: string): AuditExportJobProgress | null {
    const job = this.jobs.get(jobId);
    return job ? this.toPublicProgress(job) : null;
  }

  public getJobFile(jobId: string): { filePath: string; filename: string; status: AuditExportJobStatus } | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    return {
      filePath: job.filePath,
      filename: job.filename,
      status: job.status
    };
  }

  public cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    job.cancelled = true;
    if (job.status === 'PENDING' || job.status === 'RUNNING') {
      job.status = 'CANCELLED';
      job.stageMessage = 'Export cancelled by user.';
      job.completedAt = new Date().toISOString();
    }
    return true;
  }

  private toPublicProgress(job: AuditExportJobRecord): AuditExportJobProgress {
    return {
      jobId: job.jobId,
      status: job.status,
      progress: job.progress,
      totalTasks: job.totalTasks,
      completedTasks: job.completedTasks,
      failedTasks: job.failedTasks,
      rowsWritten: job.rowsWritten,
      currentProduct: job.currentProduct,
      currentBusinessObject: job.currentBusinessObject,
      stageMessage: job.stageMessage,
      error: job.error,
      filename: job.filename,
      createdAt: job.createdAt,
      completedAt: job.completedAt
    };
  }

  private async writeChunk(stream: fs.WriteStream, text: string): Promise<void> {
    if (!stream.write(text)) {
      await new Promise<void>((resolve) => stream.once('drain', resolve));
    }
  }

  private async executeJob(job: AuditExportJobRecord): Promise<void> {
    job.status = 'RUNNING';
    job.stageMessage = `Fetching ${job.tasks[0].productDisplayName} — ${job.tasks[0].boDisplayName}...`;

    const stream = fs.createWriteStream(job.filePath, { encoding: 'utf8' });
    const rawUsername = (job.input.username || '').trim();
    const usernameTerms = rawUsername
      ? rawUsername.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
      : [];
    const singleUsernameForQuery = usernameTerms.length === 1 ? usernameTerms[0] : undefined;

    try {
      // UTF-8 BOM + CSV Header
      const header = [
        'Product',
        'Date',
        'User',
        'User ID',
        'Event Type',
        'Business Object Type',
        'Description',
        'Attribute',
        'Old Value',
        'New Value'
      ].join(',') + '\r\n';
      await this.writeChunk(stream, '\uFEFF' + header);

      let nextIndex = 0;
      const activeTaskFraction = new Map<number, number>();

      const recomputeProgress = () => {
        let inFlight = 0;
        for (const frac of activeTaskFraction.values()) {
          inFlight += frac;
        }
        const effectiveCompleted = Math.min(job.totalTasks, job.completedTasks + inFlight);
        const ratio = effectiveCompleted / job.totalTasks;
        const computed = Math.min(98, Math.max(2, Math.round(ratio * 96) + 2));
        if (computed > job.progress) {
          job.progress = computed;
        }
      };

      const worker = async () => {
        while (!job.cancelled) {
          const idx = nextIndex++;
          if (idx >= job.tasks.length) return;

          const task = job.tasks[idx];
          activeTaskFraction.set(idx, 0.05);
          recomputeProgress();
          job.currentProduct = task.productDisplayName;
          job.currentBusinessObject = task.boDisplayName;
          job.stageMessage = `Task ${Math.min(job.completedTasks + 1, job.totalTasks)}/${job.totalTasks}: Fetching ${task.productDisplayName} — ${task.boDisplayName} · ${job.rowsWritten.toLocaleString()} rows`;

          try {
            const res = await oracleService.getAuditHistory({
              product: task.productId,
              businessObjectType: task.businessObjectId,
              fromDate: task.fromDate,
              toDate: task.toDate,
              username: singleUsernameForQuery,
              action: job.input.eventType || 'ALL',
              pageNumber: 1,
              pageSize: 500,
              onPageProgress: ({ pageNumber, fetchedCount, totalResults }) => {
                const frac =
                  totalResults && totalResults > 0
                    ? Math.min(0.95, fetchedCount / totalResults)
                    : Math.min(0.9, 1 - Math.exp(-pageNumber / 3));
                activeTaskFraction.set(idx, Math.max(activeTaskFraction.get(idx) || 0, frac));
                recomputeProgress();
                job.stageMessage = `Task ${Math.min(job.completedTasks + 1, job.totalTasks)}/${job.totalTasks}: ${task.productDisplayName} — ${task.boDisplayName} (Page ${pageNumber}) · ${job.rowsWritten.toLocaleString()} rows`;
              }
            });

            if (job.cancelled) return;

            let rows = Array.isArray(res?.logs) ? res.logs : [];

            // Support comma-separated multi-username filter
            if (usernameTerms.length > 1 && rows.length > 0) {
              rows = rows.filter((log: any) => {
                const u = String(log.user || log.username || '').toLowerCase();
                const uid = String(log.userId || log.userInternalName || '').toLowerCase();
                return usernameTerms.some((term) => u.includes(term) || uid.includes(term));
              });
            }

            if (rows.length > 0) {
              const csvLines: string[] = [];
              let writtenForTask = 0;

              for (const log of rows) {
                const basePrefix = [
                  escapeCsvCell(task.productDisplayName),
                  escapeCsvCell(formatLogDate(log)),
                  escapeCsvCell(log.user || log.username || ''),
                  escapeCsvCell(log.userId || log.userInternalName || ''),
                  escapeCsvCell(log.eventType || log.action || ''),
                  escapeCsvCell(log.businessObjectType || log.businessObject || task.boDisplayName),
                  escapeCsvCell(log.description || log.identifier || '')
                ];

                if (Array.isArray(log.attributeDetails) && log.attributeDetails.length > 0) {
                  for (const attr of log.attributeDetails) {
                    const attrName = attr?.attribute || attr?.attributeInternalName || '';
                    const attrOld = attr?.oldValue !== null && attr?.oldValue !== undefined ? attr.oldValue : '';
                    const attrNew = attr?.newValue !== null && attr?.newValue !== undefined ? attr.newValue : '';
                    csvLines.push(
                      [
                        ...basePrefix,
                        escapeCsvCell(attrName),
                        escapeCsvCell(attrOld),
                        escapeCsvCell(attrNew)
                      ].join(',')
                    );
                    writtenForTask += 1;
                  }
                } else {
                  csvLines.push(
                    [
                      ...basePrefix,
                      escapeCsvCell(log.attribute !== null && log.attribute !== undefined ? log.attribute : ''),
                      escapeCsvCell(log.oldValue !== null && log.oldValue !== undefined ? log.oldValue : ''),
                      escapeCsvCell(log.newValue !== null && log.newValue !== undefined ? log.newValue : '')
                    ].join(',')
                  );
                  writtenForTask += 1;
                }
              }

              await this.writeChunk(stream, csvLines.join('\r\n') + '\r\n');
              job.rowsWritten += writtenForTask;
            }
          } catch (taskErr) {
            job.failedTasks += 1;
            console.warn(
              `[AuditExportJob ${job.jobId}] Task failed (${task.productId}/${task.businessObjectId || 'ALL'} ${task.fromDate}..${task.toDate}):`,
              (taskErr as Error).message
            );
          } finally {
            activeTaskFraction.delete(idx);
            job.completedTasks += 1;
            recomputeProgress();
            job.stageMessage = `Completed ${job.completedTasks}/${job.totalTasks} tasks · ${job.rowsWritten.toLocaleString()} rows collected...`;
          }
        }
      };

      const workers = Array.from({ length: Math.min(CONCURRENCY, job.tasks.length) }, () => worker());
      await Promise.all(workers);

      await new Promise<void>((resolve, reject) => {
        stream.end(() => resolve());
        stream.on('error', reject);
      });

      if (job.cancelled) {
        this.deleteJobFiles(job);
        return;
      }

      if (job.failedTasks === job.totalTasks) {
        job.status = 'FAILED';
        job.progress = 0;
        job.error = 'All audit export tasks failed. Please check Oracle connection or filter criteria.';
        job.stageMessage = '';
        job.completedAt = new Date().toISOString();
        this.deleteJobFiles(job);
        return;
      }

      job.status = 'COMPLETED';
      job.progress = 100;
      job.completedAt = new Date().toISOString();
      job.stageMessage = `Export ready (${job.rowsWritten.toLocaleString()} rows). Starting download...`;
    } catch (err) {
      console.error(`[AuditExportJob ${job.jobId}] Fatal error:`, err);
      try {
        stream.destroy();
      } catch {}
      this.deleteJobFiles(job);
      job.status = 'FAILED';
      job.progress = 0;
      job.error = (err as Error).message || 'Unexpected error during audit export.';
      job.stageMessage = '';
      job.completedAt = new Date().toISOString();
    }
  }
}

export const auditExportJobService = new AuditExportJobService();
