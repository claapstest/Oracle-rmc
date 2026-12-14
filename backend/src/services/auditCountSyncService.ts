import { query } from '../db.js';
import { config } from '../config.js';
import { auditProductCatalogService, type AuditBusinessObject, type AuditProduct } from './auditProductCatalogService.js';

export interface DailyAuditCountRow {
  productId: string;
  productName: string;
  businessObjectId: string;
  businessObjectName: string;
  recordCount: number;
  syncedAt: string;
}

export interface YesterdayAuditAnalytics {
  eventTypeBreakdown: {
    inserts: number;
    updates: number;
    deletes: number;
    securityAccess: number;
    other: number;
  };
  topProducts: Array<{
    productId: string;
    productName: string;
    recordCount: number;
    sharePct: number;
  }>;
  securityEventsCount: number;
  coverage: {
    activeBusinessObjects: number;
    silentBusinessObjects: number;
    totalBusinessObjects: number;
  };
}

export interface AuditCountSyncStatus {
  isSyncing: boolean;
  targetDate: string;
  completedProducts: number;
  totalProducts: number;
  completedBusinessObjects: number;
  totalBusinessObjects: number;
  currentProduct: string | null;
  lastSyncCompletedAt: string | null;
  error: string | null;
}

function getYesterdayIsoDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function cleanProductDisplayName(name?: string): string {
  if (!name) return '';
  return name.replace(/\s*\([^)]*\)$/, '').trim();
}

export class AuditCountSyncService {
  private tableEnsured = false;
  private syncState: AuditCountSyncStatus = {
    isSyncing: false,
    targetDate: getYesterdayIsoDate(),
    completedProducts: 0,
    totalProducts: 0,
    completedBusinessObjects: 0,
    totalBusinessObjects: 0,
    currentProduct: null,
    lastSyncCompletedAt: null,
    error: null
  };

  private getHost(): string {
    const rawUrl = process.env.FUSION_HOST || config.oracle.baseUrl || 'eiiv-dev14.fa.us6.oraclecloud.com';
    try {
      if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
        return new URL(rawUrl).host;
      }
    } catch (_) {}
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '') || 'eiiv-dev14.fa.us6.oraclecloud.com';
  }

  public async ensureTable(): Promise<void> {
    if (this.tableEnsured) return;
    await query(`
      CREATE TABLE IF NOT EXISTS oracle_audit_daily_counts (
        id SERIAL PRIMARY KEY,
        environment_host VARCHAR(255) NOT NULL,
        target_date DATE NOT NULL,
        product_id VARCHAR(255) NOT NULL,
        product_name VARCHAR(500) NOT NULL,
        business_object_id VARCHAR(255) NOT NULL,
        business_object_name VARCHAR(500) NOT NULL,
        record_count INTEGER NOT NULL DEFAULT 0,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_audit_daily_count UNIQUE (environment_host, target_date, product_id, business_object_id)
      );
      CREATE INDEX IF NOT EXISTS idx_audit_daily_counts_host_date
        ON oracle_audit_daily_counts (environment_host, target_date);

      CREATE TABLE IF NOT EXISTS oracle_audit_daily_event_counts (
        id SERIAL PRIMARY KEY,
        environment_host VARCHAR(255) NOT NULL,
        target_date DATE NOT NULL,
        product_id VARCHAR(255) NOT NULL,
        business_object_id VARCHAR(255) NOT NULL,
        event_type VARCHAR(150) NOT NULL,
        record_count INTEGER NOT NULL DEFAULT 0,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_audit_daily_event_count UNIQUE (environment_host, target_date, product_id, business_object_id, event_type)
      );
      CREATE INDEX IF NOT EXISTS idx_audit_daily_event_counts_host_date
        ON oracle_audit_daily_event_counts (environment_host, target_date);
    `);
    this.tableEnsured = true;
  }

  public getSyncStatus(): AuditCountSyncStatus {
    return { ...this.syncState };
  }

  private buildPayload(
    product: AuditProduct,
    bo: AuditBusinessObject | null,
    fromDate: string,
    toDate: string,
    eventType = 'ALL'
  ): Record<string, any> {
    const template = bo?.payloadTemplate || product.defaultPayloadTemplate;
    const restProduct = bo?.restProduct || product.restProduct || product.shortCodes?.[0] || product.productName;
    const restBO = bo?.restBusinessObjectType || bo?.restValue;
    const isZeroBo = !product.requiresBusinessObjectType;

    const payload: Record<string, any> = {
      fromDate,
      toDate,
      eventType
    };

    if (template?.productId) payload.productId = template.productId;
    else if (product.productId) payload.productId = product.productId;

    if (template?.product) payload.product = String(template.product).trim();
    else if (!payload.productId && restProduct) payload.product = String(restProduct).trim();

    if (template?.businessObjectType !== undefined) payload.businessObjectType = template.businessObjectType;
    else if (restBO) payload.businessObjectType = restBO;

    payload.timeZone = template?.timeZone || 'UTC';
    payload.includeChildObjects = template?.includeChildObjects ?? (isZeroBo ? 'false' : 'true');
    payload.includeImpersonator = template?.includeImpersonator ?? 'false';
    payload.includeAttributes = template?.includeAttributes ?? (isZeroBo ? 'false' : 'true');
    payload.attributeDetailMode = template?.attributeDetailMode ?? (isZeroBo ? 'false' : 'true');
    payload.includeExtendedObjectIdentiferColumns =
      template?.includeExtendedObjectIdentiferColumns ?? (isZeroBo ? 'false' : 'true');

    return payload;
  }

  private isSecurityProduct(product: AuditProduct): boolean {
    const text = `${product.id} ${product.productName} ${product.displayName}`.toLowerCase();
    return /audit_polic|opss|security|risk|identity|user/.test(text);
  }

  public async getYesterdayCountsSummary(): Promise<{
    targetDate: string;
    items: DailyAuditCountRow[];
    totalBusinessObjects: number;
    totalRecords: number;
    lastSyncedAt: string | null;
    syncStatus: AuditCountSyncStatus;
    analytics: YesterdayAuditAnalytics;
  }> {
    await this.ensureTable();
    const host = this.getHost();
    const yesterday = getYesterdayIsoDate();

    const [res, eventRes] = await Promise.all([
      query<{
        product_id: string;
        product_name: string;
        business_object_id: string;
        business_object_name: string;
        record_count: number;
        synced_at: Date;
      }>(
        `SELECT product_id, product_name, business_object_id, business_object_name, record_count, synced_at
         FROM oracle_audit_daily_counts
         WHERE environment_host = $1 AND target_date = $2::date
         ORDER BY record_count DESC, product_name ASC, business_object_name ASC`,
        [host, yesterday]
      ),
      query<{
        product_id: string;
        event_type: string;
        total_count: string;
      }>(
        `SELECT product_id, event_type, COALESCE(SUM(record_count), 0)::text AS total_count
         FROM oracle_audit_daily_event_counts
         WHERE environment_host = $1 AND target_date = $2::date
         GROUP BY product_id, event_type`,
        [host, yesterday]
      )
    ]);

    let totalRecords = 0;
    let lastSyncedAt: string | null = null;
    let activeBusinessObjects = 0;
    let silentBusinessObjects = 0;
    const productTotals = new Map<string, { productId: string; productName: string; recordCount: number }>();

    const items: DailyAuditCountRow[] = res.rows.map((r) => {
      const count = Number(r.record_count) || 0;
      totalRecords += count;
      if (count > 0) activeBusinessObjects += 1;
      else silentBusinessObjects += 1;

      const existing = productTotals.get(r.product_id);
      if (existing) {
        existing.recordCount += count;
      } else {
        productTotals.set(r.product_id, {
          productId: r.product_id,
          productName: r.product_name,
          recordCount: count
        });
      }

      const iso = r.synced_at ? new Date(r.synced_at).toISOString() : '';
      if (iso && (!lastSyncedAt || iso > lastSyncedAt)) {
        lastSyncedAt = iso;
      }
      return {
        productId: r.product_id,
        productName: r.product_name,
        businessObjectId: r.business_object_id,
        businessObjectName: r.business_object_name,
        recordCount: count,
        syncedAt: iso
      };
    });

    let inserts = 0;
    let updates = 0;
    let deletes = 0;
    let securityAccess = 0;
    let other = 0;

    for (const row of eventRes.rows) {
      const cnt = Number(row.total_count) || 0;
      const et = row.event_type;
      if (et === 'INSERT' || et === 'Object Data Insert') inserts += cnt;
      else if (et === 'UPDATE' || et === 'Object Data Update') updates += cnt;
      else if (et === 'DELETE' || et === 'Object Data Delete') deletes += cnt;
      else if (
        et === 'RoleMembershipAdd' ||
        et === 'RoleMembershipRevoke' ||
        et === 'Role Membership Add' ||
        et === 'Role Membership Revoke' ||
        et === 'PolicyGrant' ||
        et === 'PolicyRevoke' ||
        et === 'CreateCredential' ||
        et === 'DeleteCredential'
      ) {
        securityAccess += cnt;
      } else {
        other += cnt;
      }
    }

    // If event-type breakdown hasn't been synced yet for existing totalRecords, attribute to "other" so totals match
    const breakdownSum = inserts + updates + deletes + securityAccess + other;
    if (totalRecords > breakdownSum) {
      other += totalRecords - breakdownSum;
    }

    const securityProductRecords = Array.from(productTotals.values())
      .filter((p) => /audit_polic|opss|security|risk/i.test(`${p.productId} ${p.productName}`))
      .reduce((sum, p) => sum + p.recordCount, 0);

    const topProducts = Array.from(productTotals.values())
      .filter((p) => p.recordCount > 0)
      .sort((a, b) => b.recordCount - a.recordCount)
      .slice(0, 5)
      .map((p) => ({
        ...p,
        sharePct: totalRecords > 0 ? Number(((p.recordCount / totalRecords) * 100).toFixed(1)) : 0
      }));

    return {
      targetDate: yesterday,
      items,
      totalBusinessObjects: items.length,
      totalRecords,
      lastSyncedAt,
      syncStatus: this.getSyncStatus(),
      analytics: {
        eventTypeBreakdown: {
          inserts,
          updates,
          deletes,
          securityAccess,
          other
        },
        topProducts,
        securityEventsCount: Math.max(securityAccess, securityProductRecords),
        coverage: {
          activeBusinessObjects,
          silentBusinessObjects,
          totalBusinessObjects: items.length
        }
      }
    };
  }

  public startBackgroundSync(
    oracleService: any,
    options?: { productId?: string }
  ): { started: boolean; syncStatus: AuditCountSyncStatus } {
    if (this.syncState.isSyncing) {
      return { started: false, syncStatus: this.getSyncStatus() };
    }
    void this.syncYesterdayCounts(oracleService, options).catch((err) => {
      console.error('[AuditCountSync] Background sync error:', err?.message || err);
    });
    return { started: true, syncStatus: this.getSyncStatus() };
  }

  /**
   * Syncs Yesterday's audit record counts product-by-product using early-abort streaming
   * (reading only the first few lines for "pageSize"), and deletes any older dates.
   */
  public async syncYesterdayCounts(
    oracleService: any,
    options?: { productId?: string }
  ): Promise<{ success: boolean; targetDate: string; syncedBusinessObjects: number; totalRecords: number }> {
    if (this.syncState.isSyncing) {
      return {
        success: true,
        targetDate: this.syncState.targetDate,
        syncedBusinessObjects: this.syncState.completedBusinessObjects,
        totalRecords: 0
      };
    }

    await this.ensureTable();
    const host = this.getHost();
    const yesterday = getYesterdayIsoDate();

    if (typeof oracleService?.recreateClientFromProvider === 'function') {
      await oracleService.recreateClientFromProvider().catch(() => {});
    }
    const client = typeof oracleService?.getClient === 'function' ? oracleService.getClient() : null;
    if (!client || typeof client.getAuditHistoryCountFast !== 'function') {
      throw new Error('Oracle client is not available for audit count sync.');
    }

    // Delete older dates so only Yesterday's non-confidential counts are retained
    await query(
      `DELETE FROM oracle_audit_daily_counts WHERE environment_host = $1 AND target_date <> $2::date`,
      [host, yesterday]
    );
    await query(
      `DELETE FROM oracle_audit_daily_event_counts WHERE environment_host = $1 AND target_date <> $2::date`,
      [host, yesterday]
    );

    const allProducts = auditProductCatalogService.getAllProducts();
    const targetProducts = options?.productId
      ? allProducts.filter((p) => {
          const q = options.productId!.trim().toLowerCase();
          return p.id.toLowerCase() === q || p.productName.toLowerCase() === q || cleanProductDisplayName(p.displayName).toLowerCase() === q;
        })
      : allProducts;

    const productJobs = targetProducts.map((p) => {
      const supported = (p.businessObjects || []).filter((b) => b.isSupported !== false);
      const bos: Array<{ boId: string; boName: string; boObj: AuditBusinessObject | null }> =
        supported.length > 0
          ? supported.map((b) => ({ boId: b.id, boName: b.displayName, boObj: b }))
          : !p.requiresBusinessObjectType
            ? [{ boId: '__ALL_EVENTS__', boName: 'All Platform Events', boObj: null }]
            : [];
      return { product: p, bos };
    }).filter((j) => j.bos.length > 0);

    const totalBOs = productJobs.reduce((sum, j) => sum + j.bos.length, 0);
    this.syncState = {
      isSyncing: true,
      targetDate: yesterday,
      completedProducts: 0,
      totalProducts: productJobs.length,
      completedBusinessObjects: 0,
      totalBusinessObjects: totalBOs,
      currentProduct: null,
      lastSyncCompletedAt: this.syncState.lastSyncCompletedAt,
      error: null
    };

    let syncedBOs = 0;
    let totalRecordsSum = 0;
    const BO_CONCURRENCY = 4;

    try {
      for (const job of productJobs) {
        const prodName = cleanProductDisplayName(job.product.displayName || job.product.productName);
        this.syncState.currentProduct = prodName;

        for (let i = 0; i < job.bos.length; i += BO_CONCURRENCY) {
          const slice = job.bos.slice(i, i + BO_CONCURRENCY);
          await Promise.all(
            slice.map(async (item) => {
              const payload = this.buildPayload(job.product, item.boObj, yesterday, yesterday);
              let count = 0;
              try {
                const res = await client.getAuditHistoryCountFast(payload, 25000);
                count = Number(res?.count) || 0;
              } catch (err: any) {
                console.warn(`[AuditCountSync] ${prodName} -> ${item.boName} failed: ${err?.message || err}`);
                count = 0;
              }

              totalRecordsSum += count;
              await query(
                `INSERT INTO oracle_audit_daily_counts (
                   environment_host, target_date, product_id, product_name,
                   business_object_id, business_object_name, record_count, synced_at
                 ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, NOW())
                 ON CONFLICT (environment_host, target_date, product_id, business_object_id)
                 DO UPDATE SET
                   product_name = EXCLUDED.product_name,
                   business_object_name = EXCLUDED.business_object_name,
                   record_count = EXCLUDED.record_count,
                   synced_at = NOW()`,
                [host, yesterday, job.product.id, prodName, item.boId, item.boName, count]
              );

              // Only query event-type breakdown for active (count > 0) Business Objects
              if (count > 0) {
                const eventTypesToCheck = [
                  'INSERT',
                  'UPDATE',
                  'DELETE',
                  ...(this.isSecurityProduct(job.product)
                    ? ['RoleMembershipAdd', 'RoleMembershipRevoke', 'PolicyGrant', 'PolicyRevoke', 'CreateCredential', 'DeleteCredential']
                    : [])
                ];

                const eventCounts = await Promise.all(
                  eventTypesToCheck.map(async (et) => {
                    try {
                      const etPayload = this.buildPayload(job.product, item.boObj, yesterday, yesterday, et);
                      const etRes = await client.getAuditHistoryCountFast(etPayload, 25000);
                      return { eventType: et, count: Number(etRes?.count) || 0 };
                    } catch {
                      return { eventType: et, count: 0 };
                    }
                  })
                );

                const knownSum = eventCounts.reduce((acc, e) => acc + e.count, 0);
                const otherCount = Math.max(0, count - knownSum);
                const rowsToSave = [
                  ...eventCounts.filter((e) => e.count > 0),
                  ...(otherCount > 0 ? [{ eventType: 'Other', count: otherCount }] : [])
                ];

                await query(
                  `DELETE FROM oracle_audit_daily_event_counts
                   WHERE environment_host = $1 AND target_date = $2::date AND product_id = $3 AND business_object_id = $4`,
                  [host, yesterday, job.product.id, item.boId]
                );

                for (const row of rowsToSave) {
                  await query(
                    `INSERT INTO oracle_audit_daily_event_counts (
                       environment_host, target_date, product_id, business_object_id, event_type, record_count, synced_at
                     ) VALUES ($1, $2::date, $3, $4, $5, $6, NOW())
                     ON CONFLICT (environment_host, target_date, product_id, business_object_id, event_type)
                     DO UPDATE SET record_count = EXCLUDED.record_count, synced_at = NOW()`,
                    [host, yesterday, job.product.id, item.boId, row.eventType, row.count]
                  );
                }
              } else {
                await query(
                  `DELETE FROM oracle_audit_daily_event_counts
                   WHERE environment_host = $1 AND target_date = $2::date AND product_id = $3 AND business_object_id = $4`,
                  [host, yesterday, job.product.id, item.boId]
                );
              }

              syncedBOs++;
              this.syncState.completedBusinessObjects = syncedBOs;
            })
          );
        }

        this.syncState.completedProducts += 1;
        // Brief breather between products to avoid overloading Oracle Fusion
        await new Promise((r) => setTimeout(r, 350));
      }

      this.syncState.isSyncing = false;
      this.syncState.currentProduct = null;
      this.syncState.lastSyncCompletedAt = new Date().toISOString();
      return {
        success: true,
        targetDate: yesterday,
        syncedBusinessObjects: syncedBOs,
        totalRecords: totalRecordsSum
      };
    } catch (err: any) {
      this.syncState.isSyncing = false;
      this.syncState.currentProduct = null;
      this.syncState.error = err?.message || 'Audit count sync failed.';
      throw err;
    }
  }
}

export const auditCountSyncService = new AuditCountSyncService();
