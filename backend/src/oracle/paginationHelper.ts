/**
 * VEYRA-303: Complete Pagination, Bounded Retries & Checkpoint Resume Helper
 *
 * Provides a uniform pagination engine for both Oracle SCIM (startIndex/totalResults)
 * and Oracle REST (offset/limit/hasMore/totalResults) endpoints with:
 *   - Per-page bounded retries (exponential backoff + jitter + Retry-After)
 *   - Checkpoint resume from interrupted IN_PROGRESS / PARTIAL / FAILED runs
 *   - Strict completeness verification (never silently truncates when totalResults/hasMore indicate more)
 *   - Configurable safety ceiling (`maxPages`) that surfaces explicit truncation rather than silent success
 */

import { executeWithRetry, throttleBetweenPages, type RetryConfig } from './resilienceService.js';
import { syncCheckpointService, type SyncCheckpoint } from '../services/syncCheckpointService.js';

export type PaginationMode = 'scim' | 'rest';

export interface PaginatedFetchParams {
  /** 1-based for SCIM (`startIndex`), 0-based for REST (`offset`) */
  cursor: number;
  pageSize: number;
  pageNumber: number;
  isFirstPage: boolean;
}

export interface PaginatedPageResult<T> {
  items: T[];
  totalResults?: number | null;
  hasMore?: boolean;
  itemsPerPage?: number;
}

export interface CheckpointedPaginationOptions<T> {
  domain: string;
  tenantId?: string;
  mode: PaginationMode;
  pageSize?: number;
  maxPages?: number;
  interPageDelayMs?: number;
  retryConfig?: Partial<RetryConfig>;
  resumeFromCheckpoint?: boolean;
  contextName?: string;
  fetchPage: (params: PaginatedFetchParams) => Promise<PaginatedPageResult<T>>;
  onPagePersist?: (items: T[], params: PaginatedFetchParams) => Promise<number>;
}

export interface CheckpointedPaginationResult<T> {
  items: T[];
  pagesFetched: number;
  totalPersisted: number;
  reportedTotalResults: number | null;
  retriesAttempted: number;
  resumedFromCursor: number | null;
  completed: boolean;
  truncated: boolean;
  truncationReason?: string;
  checkpoint: SyncCheckpoint | null;
}

export function isScimUnsupportedStartIndexError(err: unknown): boolean {
  if (!err) return false;
  const msg = typeof (err as any)?.message === 'string' ? (err as any).message : '';
  if (msg.includes('ASE_SCIM_UNSUPPORTED_START_IDX')) return true;
  const data = (err as any)?.response?.data;
  if (data) {
    try {
      const serialized = typeof data === 'string' ? data : JSON.stringify(data);
      if (serialized.includes('ASE_SCIM_UNSUPPORTED_START_IDX')) return true;
    } catch {
      // ignore serialization errors
    }
  }
  return false;
}

export function parseCheckpointCursor(cursor: string | null | undefined, defaultCursor: number): number {
  if (!cursor) return defaultCursor;
  const parts = String(cursor).split(':');
  const raw = parts[parts.length - 1];
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < defaultCursor) return defaultCursor;
  return parsed;
}

export async function paginateWithCheckpoints<T>(
  options: CheckpointedPaginationOptions<T>
): Promise<CheckpointedPaginationResult<T>> {
  const tenantId = options.tenantId || '__GLOBAL__';
  const pageSize = Math.max(1, options.pageSize ?? 500);
  const maxPages = Math.max(1, options.maxPages ?? 500);
  const interPageDelayMs = options.interPageDelayMs ?? 50;
  const initialDefaultCursor = options.mode === 'scim' ? 1 : 0;
  const contextName = options.contextName || `PaginatedSync(${options.domain})`;

  let cursor = initialDefaultCursor;
  let pageNumber = 0;
  let resumedFromCursor: number | null = null;

  const existingCp = await syncCheckpointService.getCheckpoint(options.domain, tenantId);
  if (
    options.resumeFromCheckpoint !== false &&
    existingCp &&
    (existingCp.status === 'IN_PROGRESS' || existingCp.status === 'PARTIAL' || existingCp.status === 'FAILED') &&
    existingCp.watermarkCursor
  ) {
    const parsedCursor = parseCheckpointCursor(existingCp.watermarkCursor, initialDefaultCursor);
    if (parsedCursor > initialDefaultCursor) {
      cursor = parsedCursor;
      pageNumber = Math.max(0, existingCp.lastSuccessfulBatch || 0);
      resumedFromCursor = parsedCursor;
    }
  }

  await syncCheckpointService.startCheckpoint(options.domain, tenantId);

  const collected: T[] = [];
  let pagesFetched = 0;
  let totalPersisted = 0;
  let retriesAttempted = 0;
  let reportedTotalResults: number | null = null;
  let truncated = false;
  let truncationReason: string | undefined;
  let finalCheckpoint: SyncCheckpoint | null = null;

  try {
    while (pagesFetched < maxPages) {
      const nextPageNumber = pageNumber + 1;
      const isFirstPage = pagesFetched === 0 && resumedFromCursor === null;

      let pageRes: PaginatedPageResult<T>;
      let attempts: number;
      try {
        const execRes = await executeWithRetry(
          () =>
            options.fetchPage({
              cursor,
              pageSize,
              pageNumber: nextPageNumber,
              isFirstPage,
            }),
          options.retryConfig || {},
          `${contextName} [page=${nextPageNumber}, cursor=${cursor}]`
        );
        pageRes = execRes.result;
        attempts = execRes.attempts;
      } catch (fetchErr: any) {
        if (options.mode === 'scim' && isScimUnsupportedStartIndexError(fetchErr)) {
          if (resumedFromCursor !== null && pagesFetched === 0) {
            console.warn(
              `[Pagination] ${contextName} resumed SCIM cursor=${cursor} rejected with ASE_SCIM_UNSUPPORTED_START_IDX; resetting checkpoint and restarting from startIndex=${initialDefaultCursor}.`
            );
            await syncCheckpointService.resetCheckpoint(options.domain, tenantId);
            cursor = initialDefaultCursor;
            pageNumber = 0;
            resumedFromCursor = null;
            continue;
          }
          if (pagesFetched > 0) {
            console.warn(
              `[Pagination] ${contextName} received ASE_SCIM_UNSUPPORTED_START_IDX at page=${nextPageNumber}, cursor=${cursor}; treating as end of SCIM pagination.`
            );
            break;
          }
        }
        throw fetchErr;
      }
      retriesAttempted += Math.max(0, attempts - 1);

      const pageItems = Array.isArray(pageRes?.items) ? pageRes.items : [];
      if (typeof pageRes?.totalResults === 'number' && Number.isFinite(pageRes.totalResults)) {
        reportedTotalResults = pageRes.totalResults;
      }

      if (pageItems.length === 0) {
        break;
      }

      let persistedInBatch = pageItems.length;
      if (options.onPagePersist) {
        persistedInBatch = await options.onPagePersist(pageItems, {
          cursor,
          pageSize,
          pageNumber: nextPageNumber,
          isFirstPage,
        });
      }

      collected.push(...pageItems);
      totalPersisted += persistedInBatch;
      pagesFetched++;
      pageNumber = nextPageNumber;

      const nextCursor = cursor + pageItems.length;
      finalCheckpoint = await syncCheckpointService.commitCheckpoint({
        domain: options.domain,
        tenantId,
        batchNumber: pageNumber,
        cursor: `${options.domain}:${nextCursor}`,
        persistedInBatch,
        isComplete: false,
      });

      cursor = nextCursor;

      // Determine whether more pages exist without silently truncating smaller server-capped pages
      if (pageRes.hasMore === false) {
        break;
      }
      if (reportedTotalResults !== null) {
        const fetchedUpTo = options.mode === 'scim' ? cursor - 1 : cursor;
        if (fetchedUpTo >= reportedTotalResults) {
          break;
        }
      } else if (pageRes.hasMore !== true) {
        const effectivePageCap =
          typeof pageRes.itemsPerPage === 'number' && pageRes.itemsPerPage > 0
            ? Math.min(pageSize, pageRes.itemsPerPage)
            : pageSize;
        if (pageItems.length < effectivePageCap) {
          break;
        }
      }

      if (pagesFetched >= maxPages) {
        truncated = true;
        truncationReason = `Reached maxPages safety ceiling (${maxPages}) before source exhausted`;
        break;
      }

      await throttleBetweenPages(interPageDelayMs);
    }

    // Check for silent truncation if source reported totalResults higher than what we received
    if (!truncated && reportedTotalResults !== null) {
      const coveredCount = options.mode === 'scim' ? cursor - 1 : cursor;
      if (coveredCount < reportedTotalResults) {
        truncated = true;
        truncationReason = `Source reported ${reportedTotalResults} total records but pagination stopped at ${coveredCount}`;
      }
    }

    if (truncated) {
      finalCheckpoint = await syncCheckpointService.failCheckpoint(
        options.domain,
        truncationReason || 'Pagination truncated before completion',
        tenantId
      );
    } else {
      finalCheckpoint = await syncCheckpointService.commitCheckpoint({
        domain: options.domain,
        tenantId,
        batchNumber: pageNumber,
        persistedInBatch: 0,
        isComplete: true,
      });
    }

    return {
      items: collected,
      pagesFetched,
      totalPersisted,
      reportedTotalResults,
      retriesAttempted,
      resumedFromCursor,
      completed: !truncated,
      truncated,
      ...(truncationReason ? { truncationReason } : {}),
      checkpoint: finalCheckpoint,
    };
  } catch (err: any) {
    await syncCheckpointService.failCheckpoint(
      options.domain,
      err?.message || 'Paginated sync failed',
      tenantId
    );
    throw err;
  }
}
