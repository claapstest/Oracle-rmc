/**
 * VEYRA-303: Complete Pagination, Bounded Retries & Checkpoints Test Suite
 *
 * Verifies all VEYRA-303 acceptance criteria & test scenarios:
 *   1. Complete SCIM pagination across server-capped pages (no premature <pageSize truncation)
 *   2. Complete REST pagination (offset + hasMore)
 *   3. Bounded retries on transient 429/503 errors & immediate fast-fail on permanent 401/403/400
 *   4. Checkpoint resume from mid-run failure without advancing past unpersisted data
 *   5. Explicit truncation detection when source totalResults/maxPages cannot be satisfied
 *   6. Ingestion pipeline `roles` domain executes checkpointed pagination end-to-end
 *
 * Usage:
 *   npm --prefix backend run test:sync-pagination
 */

process.env.TEST_OFFLINE = 'true';

import assert from 'node:assert/strict';

import { paginateWithCheckpoints } from '../src/oracle/paginationHelper.js';
import { getRetryAfterMs, isTransientError } from '../src/oracle/resilienceService.js';
import { syncCheckpointService } from '../src/services/syncCheckpointService.js';
import { ingestionPipeline } from '../src/services/ingestionPipelineService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';

async function runTests() {
  console.log('=== VEYRA-303: Complete Pagination, Bounded Retries & Checkpoints Tests ===\n');
  syncCheckpointService.setOfflineMode(true);

  // 1. Complete SCIM pagination even when server caps page size below requested 500
  {
    const dataset = Array.from({ length: 550 }, (_, i) => ({ id: `role-${i + 1}` }));
    const res = await paginateWithCheckpoints({
      domain: 'test-scim-cap',
      mode: 'scim',
      pageSize: 500,
      interPageDelayMs: 0,
      resumeFromCheckpoint: false,
      fetchPage: async ({ cursor }) => {
        const startIdx = cursor - 1;
        const slice = dataset.slice(startIdx, startIdx + 200);
        return {
          items: slice,
          totalResults: dataset.length,
          itemsPerPage: 200,
        };
      },
    });

    assert.equal(res.items.length, 550, 'All 550 items must be fetched across server-capped pages');
    assert.equal(res.pagesFetched, 3);
    assert.equal(res.completed, true);
    assert.equal(res.truncated, false);
    assert.equal(res.checkpoint?.status, 'SUCCESS');
    console.log('PASS [1]: Complete SCIM pagination across server-capped pages (550 items / 3 pages)');
  }

  // 2. Complete REST pagination (offset + hasMore)
  {
    const dataset = Array.from({ length: 250 }, (_, i) => ({ id: `inc-${i + 1}` }));
    const res = await paginateWithCheckpoints({
      domain: 'test-rest-hasmore',
      mode: 'rest',
      pageSize: 100,
      interPageDelayMs: 0,
      resumeFromCheckpoint: false,
      fetchPage: async ({ cursor, pageSize }) => {
        const slice = dataset.slice(cursor, cursor + pageSize);
        const hasMore = cursor + slice.length < dataset.length;
        return {
          items: slice,
          hasMore,
        };
      },
    });

    assert.equal(res.items.length, 250);
    assert.equal(res.pagesFetched, 3);
    assert.equal(res.completed, true);
    assert.equal(res.checkpoint?.status, 'SUCCESS');
    console.log('PASS [2]: Complete REST pagination (offset + hasMore) verified');
  }

  // 3. Bounded retries on transient 503/429 & Retry-After parsing + permanent 401 fast-fail
  {
    assert.equal(isTransientError({ response: { status: 429 } }), true);
    assert.equal(isTransientError({ response: { status: 503 } }), true);
    assert.equal(isTransientError({ response: { status: 401 } }), false);
    assert.equal(getRetryAfterMs({ response: { headers: { 'retry-after': '2' } } }), 2000);

    let page2Calls = 0;
    const res = await paginateWithCheckpoints({
      domain: 'test-retry-transient',
      mode: 'rest',
      pageSize: 50,
      interPageDelayMs: 0,
      resumeFromCheckpoint: false,
      retryConfig: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 30, jitter: false },
      fetchPage: async ({ cursor }) => {
        if (cursor === 50) {
          page2Calls++;
          if (page2Calls === 1) {
            const err: any = new Error('Service Unavailable');
            err.response = { status: 503 };
            throw err;
          }
        }
        if (cursor === 0) return { items: Array.from({ length: 50 }, (_, i) => ({ id: i })), hasMore: true };
        return { items: Array.from({ length: 25 }, (_, i) => ({ id: 50 + i })), hasMore: false };
      },
    });

    assert.equal(page2Calls, 2, 'Transient 503 should retry and succeed on attempt 2');
    assert.equal(res.retriesAttempted, 1);
    assert.equal(res.items.length, 75);

    // Permanent 401 should fail immediately without retries
    let permCalls = 0;
    await assert.rejects(
      () =>
        paginateWithCheckpoints({
          domain: 'test-perm-401',
          mode: 'rest',
          pageSize: 50,
          interPageDelayMs: 0,
          resumeFromCheckpoint: false,
          retryConfig: { maxAttempts: 3, baseDelayMs: 10 },
          fetchPage: async () => {
            permCalls++;
            const err: any = new Error('Unauthorized');
            err.response = { status: 401 };
            throw err;
          },
        }),
      /Unauthorized/
    );
    assert.equal(permCalls, 1, 'Permanent 401 must fail fast on attempt 1 without retrying');
    console.log('PASS [3]: Bounded transient retries, Retry-After parsing & permanent fast-fail verified');
  }

  // 4. Checkpoint resume after mid-run failure
  {
    const dataset = Array.from({ length: 220 }, (_, i) => ({ id: `u-${i + 1}` }));
    const persistedIds: string[] = [];

    // Run 1: page 1 succeeds, page 2 fails permanently (400)
    await assert.rejects(
      () =>
        paginateWithCheckpoints<{ id: string }>({
          domain: 'test-resume',
          mode: 'scim',
          pageSize: 100,
          interPageDelayMs: 0,
          retryConfig: { maxAttempts: 2, baseDelayMs: 5 },
          fetchPage: async ({ cursor, pageSize }) => {
            if (cursor === 101) {
              const err: any = new Error('Bad Request');
              err.response = { status: 400 };
              throw err;
            }
            const slice = dataset.slice(cursor - 1, cursor - 1 + pageSize);
            return { items: slice, totalResults: dataset.length };
          },
          onPagePersist: async (items) => {
            persistedIds.push(...items.map((x) => x.id));
            return items.length;
          },
        }),
      /Bad Request/
    );

    const failedCp = await syncCheckpointService.getCheckpoint('test-resume');
    assert.equal(failedCp?.status, 'FAILED');
    assert.equal(failedCp?.watermarkCursor, 'test-resume:101');
    assert.equal(persistedIds.length, 100);

    // Run 2: resumes from cursor 101 without re-fetching page 1
    const seenCursors: number[] = [];
    const resumed = await paginateWithCheckpoints<{ id: string }>({
      domain: 'test-resume',
      mode: 'scim',
      pageSize: 100,
      interPageDelayMs: 0,
      fetchPage: async ({ cursor, pageSize }) => {
        seenCursors.push(cursor);
        const slice = dataset.slice(cursor - 1, cursor - 1 + pageSize);
        return { items: slice, totalResults: dataset.length };
      },
      onPagePersist: async (items) => {
        persistedIds.push(...items.map((x) => x.id));
        return items.length;
      },
    });

    assert.equal(resumed.resumedFromCursor, 101);
    assert.deepEqual(seenCursors, [101, 201], 'Resume must start at cursor 101 and never re-fetch page 1');
    assert.equal(persistedIds.length, 220, 'All 220 records persisted across interrupted + resumed run');
    assert.equal(resumed.completed, true);
    assert.equal(resumed.checkpoint?.status, 'SUCCESS');
    console.log('PASS [4]: Mid-run failure preserves checkpoint and resumes cleanly from cursor 101');
  }

  // 5. Truncation detection (totalResults mismatch & maxPages ceiling)
  {
    const truncatedBySource = await paginateWithCheckpoints({
      domain: 'test-trunc-total',
      mode: 'rest',
      pageSize: 100,
      interPageDelayMs: 0,
      resumeFromCheckpoint: false,
      fetchPage: async ({ cursor }) => {
        if (cursor === 0) return { items: Array.from({ length: 100 }, (_, i) => ({ id: i })), totalResults: 300, hasMore: true };
        return { items: [], totalResults: 300, hasMore: false };
      },
    });
    assert.equal(truncatedBySource.completed, false);
    assert.equal(truncatedBySource.truncated, true);
    assert.equal(truncatedBySource.checkpoint?.status, 'FAILED');

    const truncatedByCap = await paginateWithCheckpoints({
      domain: 'test-trunc-cap',
      mode: 'rest',
      pageSize: 50,
      maxPages: 2,
      interPageDelayMs: 0,
      resumeFromCheckpoint: false,
      fetchPage: async () => ({
        items: Array.from({ length: 50 }, (_, i) => ({ id: i })),
        hasMore: true,
      }),
    });
    assert.equal(truncatedByCap.completed, false);
    assert.equal(truncatedByCap.truncated, true);
    assert.equal(truncatedByCap.pagesFetched, 2);
    assert.equal(truncatedByCap.checkpoint?.status, 'FAILED');
    console.log('PASS [5]: Silent truncation & maxPages ceiling explicitly flagged as incomplete/FAILED');
  }

  // 6. Ingestion pipeline `roles` domain uses checkpointed pagination end-to-end
  {
    const origSaveRoles = userRoleRawDbService.saveRawRolesBatch.bind(userRoleRawDbService);
    const savedRoles: any[] = [];
    (userRoleRawDbService as any).saveRawRolesBatch = async (batch: any[]) => {
      savedRoles.push(...batch);
      return batch.length;
    };

    try {
      const mockClient = {
        getRoles: async ({ startIndex }: { count: number; startIndex: number }) => {
          if (startIndex === 1) {
            return {
              Resources: [
                { id: 'r1', roleName: 'ROLE_ONE' },
                { id: 'r2', roleName: 'ROLE_TWO' }
              ],
              totalResults: 3,
              itemsPerPage: 2
            };
          }
          return {
            Resources: [{ id: 'r3', roleName: 'ROLE_THREE' }],
            totalResults: 3,
            itemsPerPage: 2
          };
        }
      };

      const domainRes = await ingestionPipeline.runDomain(
        'roles',
        { client: mockClient },
        'TEST_303'
      );

      assert.equal(domainRes.success, true);
      assert.equal(savedRoles.length, 3, 'All 3 roles across 2 pages must be persisted');
      const cp = await syncCheckpointService.getCheckpoint('roles');
      assert.equal(cp?.status, 'SUCCESS');
      console.log('PASS [6]: Ingestion pipeline roles domain executes checkpointed pagination end-to-end');
    } finally {
      (userRoleRawDbService as any).saveRawRolesBatch = origSaveRoles;
    }
  }

  // 7. SCIM ASE_SCIM_UNSUPPORTED_START_IDX on resumed FAILED checkpoint resets to startIndex=1
  {
    await syncCheckpointService.startCheckpoint('test-scim-stale-cursor');
    await syncCheckpointService.commitCheckpoint({
      domain: 'test-scim-stale-cursor',
      batchNumber: 1,
      cursor: 'test-scim-stale-cursor:3251',
      persistedInBatch: 3250,
      isComplete: false,
    });
    await syncCheckpointService.failCheckpoint(
      'test-scim-stale-cursor',
      '{"Errors":[{"description":"ASE_SCIM_UNSUPPORTED_START_IDX","code":"400"}]}'
    );

    const seenCursors: number[] = [];
    const res = await paginateWithCheckpoints<{ id: string }>({
      domain: 'test-scim-stale-cursor',
      mode: 'scim',
      pageSize: 500,
      interPageDelayMs: 0,
      fetchPage: async ({ cursor }) => {
        seenCursors.push(cursor);
        if (cursor === 3251) {
          throw new Error('{"Errors":[{"description":"ASE_SCIM_UNSUPPORTED_START_IDX","code":"400"}]}');
        }
        return {
          items: [{ id: 'u-1' }, { id: 'u-2' }],
          totalResults: 2,
        };
      },
    });

    assert.deepEqual(seenCursors, [3251, 1], 'Should reset to startIndex=1 after ASE_SCIM_UNSUPPORTED_START_IDX on resume');
    assert.equal(res.completed, true);
    assert.equal(res.items.length, 2);
    assert.equal(res.checkpoint?.status, 'SUCCESS');
    assert.equal(res.checkpoint?.recordsPersisted, 2);
    console.log('PASS [7]: Stale SCIM cursor rejected with ASE_SCIM_UNSUPPORTED_START_IDX resets and completes from startIndex=1');
  }

  // 8. SCIM ASE_SCIM_UNSUPPORTED_START_IDX on page 2+ ends pagination cleanly when totalResults is null/satisfied
  {
    const seenCursors: number[] = [];
    const res = await paginateWithCheckpoints<{ id: string }>({
      domain: 'test-scim-end-idx',
      mode: 'scim',
      pageSize: 500,
      interPageDelayMs: 0,
      resumeFromCheckpoint: false,
      fetchPage: async ({ cursor }) => {
        seenCursors.push(cursor);
        if (cursor === 1) {
          return {
            items: Array.from({ length: 500 }, (_, i) => ({ id: `u-${i + 1}` })),
            totalResults: null,
          };
        }
        throw new Error('{"Errors":[{"description":"ASE_SCIM_UNSUPPORTED_START_IDX","code":"400"}]}');
      },
    });

    assert.deepEqual(seenCursors, [1, 501]);
    assert.equal(res.completed, true);
    assert.equal(res.truncated, false);
    assert.equal(res.items.length, 500);
    assert.equal(res.checkpoint?.status, 'SUCCESS');
    console.log('PASS [8]: Mid-run ASE_SCIM_UNSUPPORTED_START_IDX on page 2+ completes cleanly without failing');
  }

  console.log('\nALL VEYRA-303 TESTS PASSED (8/8 scenarios)');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VEYRA-303 test suite failed:', err);
    process.exit(1);
  });
