import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { fileURLToPath } from 'url';
import { pool, query } from '../db.js';
import { config } from '../config.js';
import { BipClient } from '../oracle/bipClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface PrivilegeDetailEntry {
  type: string;
  privilegeCode: string;
  privilegeName: string;
  sourceRoles: string;
}

export interface RolePrivilegeSummaryRecord {
  roleCode: string;
  roleName: string;
  directCount: number;
  indirectCount: number;
  totalCount: number;
  details: PrivilegeDetailEntry[];
}

export interface RolePrivilegeSummaryRow {
  roleCode: string;
  roleName: string;
  directCount: number;
  indirectCount: number;
  totalCount: number;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTag(block: string, tagName: string): string {
  const match = block.match(new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`));
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

/**
 * Streams base64-encoded <reportBytes> from a SOAP XML file to a decoded XML file on disk,
 * avoiding loading large BI Publisher payloads into a single string in memory.
 */
async function streamSoapReportBytesToXml(soapFile: string, xmlFile: string): Promise<void> {
  const soapStream = fs.createReadStream(soapFile, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  const xmlWriter = fs.createWriteStream(xmlFile);
  let inBytes = false;
  let leftover = '';

  const startRegex = /<([a-zA-Z0-9_-]+:)?reportBytes[^>]*>/;
  const endRegex = /<\/([a-zA-Z0-9_-]+:)?reportBytes>/;

  for await (const chunk of soapStream) {
    let text = leftover + chunk;
    leftover = '';

    if (!inBytes) {
      const match = text.match(startRegex);
      if (match && match.index !== undefined) {
        inBytes = true;
        text = text.slice(match.index + match[0].length);
      } else {
        leftover = text.slice(-50);
        continue;
      }
    }

    if (inBytes) {
      const endMatch = text.match(endRegex);
      let b64Part = '';
      if (endMatch && endMatch.index !== undefined) {
        b64Part = text.slice(0, endMatch.index).replace(/[\r\n\s]/g, '');
        inBytes = false;
      } else {
        const stripped = text.replace(/[\r\n\s]/g, '');
        const validLen = stripped.length - (stripped.length % 4);
        b64Part = stripped.slice(0, validLen);
        leftover = stripped.slice(validLen);
      }
      if (b64Part.length > 0) {
        xmlWriter.write(Buffer.from(b64Part, 'base64'));
      }
      if (!inBytes) break;
    }
  }

  await new Promise<void>((resolve, reject) => {
    xmlWriter.on('error', reject);
    xmlWriter.end(() => resolve());
  });
}

/**
 * Streams <G_1> blocks from the decoded Privilege Count Check XML file and groups them by roleCode.
 * Falls back to ROLE_CODE2 when ROLE_CODE is blank (e.g., standalone Abstract roles like Basic Recruiter).
 */
async function parsePrivilegeCountXmlStream(xmlFile: string): Promise<RolePrivilegeSummaryRecord[]> {
  const roleMap = new Map<string, { record: RolePrivilegeSummaryRecord; seenPrivs: Set<string> }>();
  const stream = fs.createReadStream(xmlFile, { encoding: 'utf8', highWaterMark: 128 * 1024 });
  let buffer = '';

  const processBlock = (block: string) => {
    const roleCode = extractXmlTag(block, 'ROLE_CODE') || extractXmlTag(block, 'ROLE_CODE2');
    if (!roleCode) return;

    const roleName = extractXmlTag(block, 'ROLE_NAME') || roleCode;
    const directCount = Number(extractXmlTag(block, 'DIRECT_PRIVILEGE_COUNT')) || 0;
    const indirectCount = Number(extractXmlTag(block, 'INDIRECT_PRIVILEGE_COUNT')) || 0;
    const totalCount = Number(extractXmlTag(block, 'TOTAL_PRIVILEGE_COUNT')) || 0;

    const privType = extractXmlTag(block, 'PRIVILEGE_TYPE');
    const privCode = extractXmlTag(block, 'PRIVILEGE_CODE');
    const privName = extractXmlTag(block, 'PRIVILEGE_NAME');
    const sourceRoles = extractXmlTag(block, 'SOURCE_ROLES');

    const key = roleCode.toLowerCase();
    let entry = roleMap.get(key);
    if (!entry) {
      entry = {
        record: {
          roleCode,
          roleName,
          directCount,
          indirectCount,
          totalCount,
          details: [],
        },
        seenPrivs: new Set<string>(),
      };
      roleMap.set(key, entry);
    }

    if (privName || privCode) {
      const dedupeKey = `${privType}|${privCode || privName}|${sourceRoles}`;
      if (!entry.seenPrivs.has(dedupeKey)) {
        entry.seenPrivs.add(dedupeKey);
        entry.record.details.push({
          type: privType,
          privilegeCode: privCode,
          privilegeName: privName || privCode,
          sourceRoles,
        });
      }
    }
  };

  for await (const chunk of stream) {
    buffer += chunk;
    let startIdx = buffer.indexOf('<G_1>');
    while (startIdx !== -1) {
      const endIdx = buffer.indexOf('</G_1>', startIdx);
      if (endIdx === -1) break;
      const block = buffer.slice(startIdx + 5, endIdx);
      processBlock(block);
      buffer = buffer.slice(endIdx + 6);
      startIdx = buffer.indexOf('<G_1>');
    }
    if (buffer.length > 512 * 1024) {
      const lastOpen = buffer.lastIndexOf('<G_1>');
      if (lastOpen > 0) buffer = buffer.slice(lastOpen);
    }
  }

  return Array.from(roleMap.values()).map((v) => v.record);
}

/**
 * Parses a single CSV line respecting quoted fields and escaped double-quotes ("").
 */
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Streams a CSV file from BI Publisher and groups rows by roleCode for the current page.
 */
async function parsePrivilegeCountCsvStream(csvFile: string): Promise<{
  rawRowCount: number;
  records: RolePrivilegeSummaryRecord[];
}> {
  const roleMap = new Map<string, RolePrivilegeSummaryRecord>();
  const stream = fs.createReadStream(csvFile, { encoding: 'utf8', highWaterMark: 128 * 1024 });

  let buffer = '';
  let headers: string[] | null = null;
  let rawRowCount = 0;

  const processLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) return;

    const cols = parseCsvLine(line);
    if (!headers) {
      headers = cols.map((h) =>
        h.replace(/^\uFEFF/, '').replace(/^"|"$/g, '').trim().toUpperCase().replace(/[\s.-]+/g, '_')
      );
      console.log(`[RolePrivilegeSummaryService] CSV headers detected: ${headers.join(', ')}`);
      return;
    }

    rawRowCount++;
    const get = (name: string): string => {
      // Use lastIndexOf so Data Model parameter columns (e.g. leading ROLE_CODE) don't shadow G_1 row columns
      let idx = headers!.lastIndexOf(name);
      if (idx < 0) {
        idx = headers!.findIndex((h) => h.endsWith(`_${name}`));
      }
      return idx >= 0 && idx < cols.length ? (cols[idx] || '').trim() : '';
    };

    const roleCode = get('ROLE_CODE') || get('ROLE_CODE2') || get('CODE');
    if (!roleCode) return;

    const roleName = get('ROLE_NAME') || get('NAME') || roleCode;
    const directCount = parseInt(get('DIRECT_PRIVILEGE_COUNT') || get('DIRECT_COUNT') || '0', 10) || 0;
    const indirectCount = parseInt(get('INDIRECT_PRIVILEGE_COUNT') || get('INDIRECT_COUNT') || '0', 10) || 0;
    const totalCount = parseInt(get('TOTAL_PRIVILEGE_COUNT') || get('TOTAL_COUNT') || '0', 10) || (directCount + indirectCount);
    const privilegeType = get('PRIVILEGE_TYPE') || get('TYPE') || 'INDIRECT';
    const privilegeCode = get('PRIVILEGE_CODE');
    const privilegeName = get('PRIVILEGE_NAME') || privilegeCode;
    const sourceRoles = get('SOURCE_ROLES') || get('SOURCE_ROLE');

    let entry = roleMap.get(roleCode);
    if (!entry) {
      entry = {
        roleCode,
        roleName,
        directCount,
        indirectCount,
        totalCount,
        details: [],
      };
      roleMap.set(roleCode, entry);
    }

    if (privilegeCode || privilegeName) {
      entry.details.push({
        type: privilegeType,
        privilegeCode,
        privilegeName,
        sourceRoles,
      });
    }
  };

  for await (const chunk of stream) {
    buffer += chunk;
    let newlineIdx: number;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      processLine(buffer.slice(0, newlineIdx));
      buffer = buffer.slice(newlineIdx + 1);
    }
  }
  if (buffer.trim()) {
    processLine(buffer);
  }

  return {
    rawRowCount,
    records: Array.from(roleMap.values()),
  };
}

/**
 * Manages PostgreSQL-backed ingestion and zero-latency retrieval for the BI Publisher
 * Privilege Count Check report (/Custom/privilege Count check Report.xdo).
 */
export class RolePrivilegeSummaryService {
  private bipClient = new BipClient();
  private isSyncing = false;
  private tableEnsured = false;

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
      CREATE TABLE IF NOT EXISTS oracle_role_privilege_summary (
        id SERIAL PRIMARY KEY,
        environment_host VARCHAR(255) NOT NULL,
        role_code VARCHAR(255) NOT NULL,
        role_name VARCHAR(500),
        direct_count INTEGER NOT NULL DEFAULT 0,
        indirect_count INTEGER NOT NULL DEFAULT 0,
        total_count INTEGER NOT NULL DEFAULT 0,
        details JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_role_priv_summary_host_code UNIQUE (environment_host, role_code)
      );
      CREATE INDEX IF NOT EXISTS idx_role_priv_summary_host_name
        ON oracle_role_privilege_summary (environment_host, LOWER(role_name));
      CREATE TABLE IF NOT EXISTS oracle_role_privilege_summary_staging (
        id SERIAL PRIMARY KEY,
        environment_host VARCHAR(255) NOT NULL,
        role_code VARCHAR(255) NOT NULL,
        role_name VARCHAR(500),
        direct_count INTEGER NOT NULL DEFAULT 0,
        indirect_count INTEGER NOT NULL DEFAULT 0,
        total_count INTEGER NOT NULL DEFAULT 0,
        details JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_role_priv_summary_staging_host_code UNIQUE (environment_host, role_code)
      );
    `);
    this.tableEnsured = true;
  }

  /**
   * Streams /Custom/privilege Count check Report.xdo in paginated CSV format
   * (p_offset / p_limit) into a staging table, then atomically swaps into live PostgreSQL.
   */
  public async syncFromBip(
    reportPath = '/Custom/privilege Count check Report.xdo'
  ): Promise<{ success: boolean; count: number; message: string }> {
    if (this.isSyncing) {
      return { success: false, count: 0, message: 'Privilege count sync already in progress.' };
    }

    this.isSyncing = true;
    const PAGE_LIMIT = 25000;
    const host = this.getHost();

    try {
      await this.ensureTable();
      this.bipClient = new BipClient();
      await this.bipClient.refreshCredentialsFromProvider();
      const { baseUrl, username, password } = this.bipClient.getCredentials();
      if (!baseUrl || !username || !password) {
        return { success: false, count: 0, message: 'Oracle BI Publisher credentials are not configured.' };
      }

      const endpoint = `${baseUrl}/xmlpserver/services/ExternalReportWSSService`;
      const authHeader =
        (this.bipClient as any).axiosInstance?.defaults?.headers?.common?.Authorization ||
        (this.bipClient as any).axiosInstance?.defaults?.headers?.Authorization;

      await query('DELETE FROM oracle_role_privilege_summary_staging WHERE environment_host = $1', [host]);

      let offset = 0;
      let totalRawRows = 0;
      let pageNum = 0;

      while (true) {
        pageNum++;
        const tempSoapFile = path.join(__dirname, `../../temp_priv_soap_${Date.now()}_p${pageNum}.xml`);
        const tempCsvFile = path.join(__dirname, `../../temp_priv_data_${Date.now()}_p${pageNum}.csv`);

        try {
          const soapEnvelope = this.bipClient.generateRunReportEnvelope(reportPath, 'csv', -1, {
            p_offset: String(offset),
            p_limit: String(PAGE_LIMIT),
          });

          console.log(`[RolePrivilegeSummaryService] Fetching CSV page ${pageNum} (offset=${offset}, limit=${PAGE_LIMIT})...`);
          const response = await axios.post(endpoint, soapEnvelope, {
            headers: {
              'Content-Type': 'application/soap+xml; charset=UTF-8',
              Action: 'runReport',
              Authorization: authHeader,
            },
            responseType: 'stream',
            timeout: 300000,
          });

          await new Promise<void>((resolve, reject) => {
            const writer = fs.createWriteStream(tempSoapFile);
            response.data.pipe(writer);
            writer.on('finish', () => resolve());
            writer.on('error', reject);
          });

          await streamSoapReportBytesToXml(tempSoapFile, tempCsvFile);
          const { rawRowCount, records } = await parsePrivilegeCountCsvStream(tempCsvFile);

          console.log(`[RolePrivilegeSummaryService] Page ${pageNum}: ${rawRowCount} CSV rows (${records.length} roles).`);
          totalRawRows += rawRowCount;

          if (records.length > 0) {
            await this.upsertStagingBatch(host, records);
          }

          if (rawRowCount < PAGE_LIMIT) {
            break;
          }
          offset += PAGE_LIMIT;
        } finally {
          for (const f of [tempSoapFile, tempCsvFile]) {
            try {
              if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch (_) {}
          }
        }
      }

      const stagingCountRes = await query(
        'SELECT COUNT(*)::int AS cnt FROM oracle_role_privilege_summary_staging WHERE environment_host = $1',
        [host]
      );
      const stagedRoles = stagingCountRes.rows[0]?.cnt || 0;

      if (totalRawRows === 0 || stagedRoles === 0) {
        return {
          success: false,
          count: 0,
          message: `Parsed ${totalRawRows} CSV rows but 0 role records matched expected headers (live table preserved).`,
        };
      }

      const finalRoleCount = await this.swapStagingToLive(host);
      try {
        const { auditDashboardService } = await import('./auditDashboardService.js');
        auditDashboardService.clearCache();
      } catch (_) {}
      console.log(`[RolePrivilegeSummaryService] Atomically swapped ${finalRoleCount} role privilege summaries (${totalRawRows} rows) into PostgreSQL.`);
      return { success: true, count: finalRoleCount, message: `Synced ${finalRoleCount} roles (${totalRawRows} rows) via paginated CSV.` };
    } catch (err: any) {
      let detail = err?.message || 'Privilege count sync failed.';
      if (err?.response?.data) {
        try {
          let rawBody = '';
          if (typeof err.response.data === 'string') {
            rawBody = err.response.data;
          } else if (typeof err.response.data.on === 'function') {
            const chunks: Buffer[] = [];
            for await (const c of err.response.data) {
              chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
            }
            rawBody = Buffer.concat(chunks).toString('utf8');
          }
          const faultMatch = rawBody.match(/<(?:[a-zA-Z0-9_-]+:)?(?:faultstring|Text|reason)[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?(?:faultstring|Text|reason)>/i);
          if (faultMatch?.[1]) {
            detail = `${detail} — Oracle SOAP Fault: ${faultMatch[1].trim()}`;
          } else if (rawBody) {
            detail = `${detail} — Response: ${rawBody.slice(0, 500)}`;
          }
        } catch (_) {}
      }
      console.error('[RolePrivilegeSummaryService] Sync failed (live table preserved):', detail);
      await query('DELETE FROM oracle_role_privilege_summary_staging WHERE environment_host = $1', [host]).catch(() => {});
      return { success: false, count: 0, message: detail };
    } finally {
      this.isSyncing = false;
    }
  }

  private async upsertStagingBatch(host: string, records: RolePrivilegeSummaryRecord[]): Promise<void> {
    const BATCH_SIZE = 250;
    for (let i = 0; i < records.length; i += BATCH_SIZE) {
      const chunk = records.slice(i, i + BATCH_SIZE);
      const values: any[] = [];
      const clauses: string[] = [];

      chunk.forEach((rec, idx) => {
        const base = idx * 7 + 1;
        clauses.push(
          `($${base}, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::jsonb, NOW())`
        );
        values.push(
          host,
          rec.roleCode,
          rec.roleName,
          rec.directCount,
          rec.indirectCount,
          rec.totalCount,
          JSON.stringify(rec.details || [])
        );
      });

      await query(
        `INSERT INTO oracle_role_privilege_summary_staging (
          environment_host, role_code, role_name, direct_count, indirect_count, total_count, details, last_synced_at
        ) VALUES ${clauses.join(', ')}
        ON CONFLICT (environment_host, role_code) DO UPDATE SET
          role_name = COALESCE(NULLIF(EXCLUDED.role_name, ''), oracle_role_privilege_summary_staging.role_name),
          direct_count = GREATEST(oracle_role_privilege_summary_staging.direct_count, EXCLUDED.direct_count),
          indirect_count = GREATEST(oracle_role_privilege_summary_staging.indirect_count, EXCLUDED.indirect_count),
          total_count = GREATEST(oracle_role_privilege_summary_staging.total_count, EXCLUDED.total_count),
          details = oracle_role_privilege_summary_staging.details || EXCLUDED.details,
          last_synced_at = NOW()`,
        values
      );
    }
  }

  private async swapStagingToLive(host: string): Promise<number> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM oracle_role_privilege_summary WHERE environment_host = $1', [host]);
      const ins = await client.query(
        `INSERT INTO oracle_role_privilege_summary (
          environment_host, role_code, role_name, direct_count, indirect_count, total_count, details, last_synced_at
        )
        SELECT environment_host, role_code, role_name, direct_count, indirect_count, total_count, details, last_synced_at
        FROM oracle_role_privilege_summary_staging
        WHERE environment_host = $1`,
        [host]
      );
      await client.query('DELETE FROM oracle_role_privilege_summary_staging WHERE environment_host = $1', [host]);
      await client.query('COMMIT');
      return ins.rowCount || 0;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async upsertRoleDetail(rec: RolePrivilegeSummaryRecord): Promise<void> {
    if (!rec.roleCode) return;
    await this.ensureTable();
    const host = this.getHost();
    await query(
      `INSERT INTO oracle_role_privilege_summary (
        environment_host, role_code, role_name, direct_count, indirect_count, total_count, details, last_synced_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
      ON CONFLICT (environment_host, role_code) DO UPDATE SET
        role_name = COALESCE(NULLIF(EXCLUDED.role_name, ''), oracle_role_privilege_summary.role_name),
        direct_count = EXCLUDED.direct_count,
        indirect_count = EXCLUDED.indirect_count,
        total_count = EXCLUDED.total_count,
        details = EXCLUDED.details,
        last_synced_at = NOW()`,
      [
        host,
        rec.roleCode,
        rec.roleName || rec.roleCode,
        rec.directCount,
        rec.indirectCount,
        rec.totalCount,
        JSON.stringify(rec.details || []),
      ]
    );
  }

  public async getSummaryFromDb(): Promise<{ items: RolePrivilegeSummaryRow[]; lastSyncedAt: string | null } | null> {
    try {
      await this.ensureTable();
      const host = this.getHost();
      const res = await query<{
        role_code: string;
        role_name: string | null;
        direct_count: number;
        indirect_count: number;
        total_count: number;
        last_synced_at: Date;
      }>(
        `SELECT role_code, role_name, direct_count, indirect_count, total_count, last_synced_at
         FROM oracle_role_privilege_summary
         WHERE environment_host = $1
         ORDER BY (CASE WHEN role_code LIKE 'AAA_%' THEN 0 ELSE 1 END), COALESCE(role_name, role_code) ASC`,
        [host]
      );

      if (res.rows.length === 0) return null;

      let latestTs: string | null = null;
      const items: RolePrivilegeSummaryRow[] = res.rows.map((r) => {
        if (r.last_synced_at) {
          const iso = new Date(r.last_synced_at).toISOString();
          if (!latestTs || iso > latestTs) latestTs = iso;
        }
        return {
          roleCode: r.role_code,
          roleName: r.role_name || r.role_code,
          directCount: Number(r.direct_count) || 0,
          indirectCount: Number(r.indirect_count) || 0,
          totalCount: Number(r.total_count) || 0,
        };
      });

      return { items, lastSyncedAt: latestTs };
    } catch (err: any) {
      console.warn('[RolePrivilegeSummaryService] DB summary read failed:', err?.message || err);
      return null;
    }
  }

  public async getRoleDetailFromDb(roleCodeOrName: string): Promise<(RolePrivilegeSummaryRecord & { success: boolean }) | null> {
    const clean = String(roleCodeOrName || '').trim().toLowerCase();
    if (!clean) return null;

    try {
      await this.ensureTable();
      const host = this.getHost();
      const res = await query<{
        role_code: string;
        role_name: string | null;
        direct_count: number;
        indirect_count: number;
        total_count: number;
        details: PrivilegeDetailEntry[];
      }>(
        `SELECT role_code, role_name, direct_count, indirect_count, total_count, details
         FROM oracle_role_privilege_summary
         WHERE environment_host = $1
           AND (LOWER(role_code) = $2 OR LOWER(role_name) = $2)
         ORDER BY (CASE WHEN LOWER(role_code) = $2 THEN 0 ELSE 1 END) ASC
         LIMIT 1`,
        [host, clean]
      );

      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        success: true,
        roleCode: r.role_code,
        roleName: r.role_name || r.role_code,
        directCount: Number(r.direct_count) || 0,
        indirectCount: Number(r.indirect_count) || 0,
        totalCount: Number(r.total_count) || 0,
        details: Array.isArray(r.details) ? r.details : [],
      };
    } catch (err: any) {
      console.warn('[RolePrivilegeSummaryService] DB detail read failed:', err?.message || err);
      return null;
    }
  }

  /**
   * Streams the full Privilege Count Check BI report (all 9 columns, flattened per privilege)
   * directly from PostgreSQL in batches to keep memory bounded.
   */
  public async streamFullBiReportCsv(
    res: {
      setHeader: (name: string, value: string) => void;
      write: (chunk: string) => boolean;
      end: () => void;
      headersSent?: boolean;
    },
    options?: { roleCodes?: string[]; filename?: string }
  ): Promise<{ totalRoles: number; totalRows: number }> {
    await this.ensureTable();
    const host = this.getHost();
    const cleanCodes = Array.isArray(options?.roleCodes)
      ? options!.roleCodes.map((c) => String(c || '').trim()).filter(Boolean)
      : [];
    const hasFilter = cleanCodes.length > 0;

    const escapeCsv = (val: unknown): string => {
      const s = val === null || val === undefined ? '' : String(val);
      if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const safeFilename = (options?.filename || 'role_privilege_count_report.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'no-store');

    // UTF-8 BOM + exact BI report headers
    res.write('\uFEFF');
    res.write(
      [
        'Role Name',
        'Role Code',
        'Direct Privilege Count',
        'Indirect Privilege Count',
        'Total Privilege Count',
        'Privilege Type',
        'Privilege Code',
        'Privilege Name',
        'Source Roles',
      ].join(',') + '\r\n'
    );

    const BATCH_SIZE = 100;
    let offset = 0;
    let totalRoles = 0;
    let totalRows = 0;

    while (true) {
      const sql = hasFilter
        ? `SELECT role_code, role_name, direct_count, indirect_count, total_count, details
           FROM oracle_role_privilege_summary
           WHERE environment_host = $1 AND role_code = ANY($2::text[])
           ORDER BY (CASE WHEN role_code LIKE 'AAA_%' THEN 0 ELSE 1 END), COALESCE(role_name, role_code) ASC
           LIMIT $3 OFFSET $4`
        : `SELECT role_code, role_name, direct_count, indirect_count, total_count, details
           FROM oracle_role_privilege_summary
           WHERE environment_host = $1
           ORDER BY (CASE WHEN role_code LIKE 'AAA_%' THEN 0 ELSE 1 END), COALESCE(role_name, role_code) ASC
           LIMIT $2 OFFSET $3`;

      const params = hasFilter ? [host, cleanCodes, BATCH_SIZE, offset] : [host, BATCH_SIZE, offset];
      const batch = await query<{
        role_code: string;
        role_name: string | null;
        direct_count: number;
        indirect_count: number;
        total_count: number;
        details: PrivilegeDetailEntry[];
      }>(sql, params);

      if (batch.rows.length === 0) break;

      const lines: string[] = [];
      for (const r of batch.rows) {
        totalRoles++;
        const roleName = escapeCsv(r.role_name || r.role_code);
        const roleCode = escapeCsv(r.role_code);
        const directCount = String(Number(r.direct_count) || 0);
        const indirectCount = String(Number(r.indirect_count) || 0);
        const totalCount = String(Number(r.total_count) || 0);
        const details = Array.isArray(r.details) ? r.details : [];

        if (details.length === 0) {
          lines.push([roleName, roleCode, directCount, indirectCount, totalCount, '', '', '', ''].join(','));
          totalRows++;
        } else {
          for (const d of details) {
            lines.push(
              [
                roleName,
                roleCode,
                directCount,
                indirectCount,
                totalCount,
                escapeCsv(d.type || ''),
                escapeCsv(d.privilegeCode || ''),
                escapeCsv(d.privilegeName || ''),
                escapeCsv(d.sourceRoles || ''),
              ].join(',')
            );
            totalRows++;
          }
        }
      }

      if (lines.length > 0) {
        res.write(lines.join('\r\n') + '\r\n');
      }

      if (batch.rows.length < BATCH_SIZE) break;
      offset += BATCH_SIZE;
    }

    res.end();
    return { totalRoles, totalRows };
  }

  /**
   * Returns flattened 9-column BI report rows as JSON for smaller selections (<= 25 roles),
   * enabling full-detail Excel (.xlsx) export without exhausting browser memory.
   */
  public async getFlattenedBiReportRows(
    roleCodes: string[],
    maxRoles = 25,
    maxRows = 60000
  ): Promise<Array<Record<string, any>>> {
    await this.ensureTable();
    const host = this.getHost();
    const cleanCodes = Array.isArray(roleCodes)
      ? roleCodes.map((c) => String(c || '').trim()).filter(Boolean)
      : [];

    if (cleanCodes.length === 0) {
      throw new Error('At least one role code is required for Excel detail export.');
    }
    if (cleanCodes.length > maxRoles) {
      throw new Error(`Excel (.xlsx) full BI export is limited to ${maxRoles} roles. Please use CSV for larger exports.`);
    }

    const res = await query<{
      role_code: string;
      role_name: string | null;
      direct_count: number;
      indirect_count: number;
      total_count: number;
      details: PrivilegeDetailEntry[];
    }>(
      `SELECT role_code, role_name, direct_count, indirect_count, total_count, details
       FROM oracle_role_privilege_summary
       WHERE environment_host = $1 AND role_code = ANY($2::text[])
       ORDER BY (CASE WHEN role_code LIKE 'AAA_%' THEN 0 ELSE 1 END), COALESCE(role_name, role_code) ASC`,
      [host, cleanCodes]
    );

    const rows: Array<Record<string, any>> = [];
    for (const r of res.rows) {
      const roleName = r.role_name || r.role_code;
      const roleCode = r.role_code;
      const directCount = Number(r.direct_count) || 0;
      const indirectCount = Number(r.indirect_count) || 0;
      const totalCount = Number(r.total_count) || 0;
      const details = Array.isArray(r.details) ? r.details : [];

      if (details.length === 0) {
        rows.push({
          roleName,
          roleCode,
          directCount,
          indirectCount,
          totalCount,
          privilegeType: '',
          privilegeCode: '',
          privilegeName: '',
          sourceRoles: ''
        });
      } else {
        for (const d of details) {
          rows.push({
            roleName,
            roleCode,
            directCount,
            indirectCount,
            totalCount,
            privilegeType: d.type || '',
            privilegeCode: d.privilegeCode || '',
            privilegeName: d.privilegeName || '',
            sourceRoles: d.sourceRoles || ''
          });
          if (rows.length >= maxRows) {
            throw new Error(`Selected roles exceed ${maxRows.toLocaleString()} privilege rows for Excel (.xlsx). Please use CSV instead.`);
          }
        }
      }
    }

    return rows;
  }
}

export const rolePrivilegeSummaryService = new RolePrivilegeSummaryService();
