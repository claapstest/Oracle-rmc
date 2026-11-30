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
    `);
    this.tableEnsured = true;
  }

  /**
   * Streams /Custom/privilege Count check Report.xdo in XML format (all roles)
   * and persists all role privilege summaries and details into PostgreSQL.
   */
  public async syncFromBip(
    reportPath = '/Custom/privilege Count check Report.xdo'
  ): Promise<{ success: boolean; count: number; message: string }> {
    if (this.isSyncing) {
      return { success: false, count: 0, message: 'Privilege count sync already in progress.' };
    }

    this.isSyncing = true;
    const tempSoapFile = path.join(__dirname, `../../temp_priv_soap_${Date.now()}.xml`);
    const tempXmlFile = path.join(__dirname, `../../temp_priv_data_${Date.now()}.xml`);

    try {
      await this.ensureTable();
      this.bipClient = new BipClient();
      const { baseUrl } = (this.bipClient as any).getCredentials();
      if (!baseUrl) {
        return { success: false, count: 0, message: 'Oracle BI Publisher credentials are not configured.' };
      }

      const endpoint = `${baseUrl}/xmlpserver/services/ExternalReportWSSService`;
      const soapEnvelope = this.bipClient.generateRunReportEnvelope(reportPath, 'xml', -1, {});

      console.log(`[RolePrivilegeSummaryService] Streaming bulk XML report "${reportPath}"...`);
      const response = await axios.post(endpoint, soapEnvelope, {
        headers: {
          'Content-Type': 'application/soap+xml; charset=UTF-8',
          Action: 'runReport',
          Authorization: (this.bipClient as any).axiosInstance?.defaults?.headers?.common?.Authorization
            || (this.bipClient as any).axiosInstance?.defaults?.headers?.Authorization,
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

      await streamSoapReportBytesToXml(tempSoapFile, tempXmlFile);
      const records = await parsePrivilegeCountXmlStream(tempXmlFile);

      if (records.length === 0) {
        return { success: false, count: 0, message: 'No role privilege records parsed from BI Publisher XML.' };
      }

      await this.replaceHostRecords(records);
      try {
        const { auditDashboardService } = await import('./auditDashboardService.js');
        auditDashboardService.clearCache();
      } catch (_) {}
      console.log(`[RolePrivilegeSummaryService] Persisted ${records.length} role privilege summaries to PostgreSQL.`);
      return { success: true, count: records.length, message: `Synced ${records.length} roles from Privilege Count Check.` };
    } catch (err: any) {
      console.error('[RolePrivilegeSummaryService] Sync failed:', err?.message || err);
      return { success: false, count: 0, message: err?.message || 'Privilege count sync failed.' };
    } finally {
      this.isSyncing = false;
      for (const f of [tempSoapFile, tempXmlFile]) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch (_) {}
      }
    }
  }

  private async replaceHostRecords(records: RolePrivilegeSummaryRecord[]): Promise<void> {
    const host = this.getHost();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM oracle_role_privilege_summary WHERE environment_host = $1`, [host]);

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

        await client.query(
          `INSERT INTO oracle_role_privilege_summary (
            environment_host, role_code, role_name, direct_count, indirect_count, total_count, details, last_synced_at
          ) VALUES ${clauses.join(', ')}`,
          values
        );
      }

      await client.query('COMMIT');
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
}

export const rolePrivilegeSummaryService = new RolePrivilegeSummaryService();
