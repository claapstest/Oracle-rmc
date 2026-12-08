import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { fileURLToPath } from 'url';
import { pool, query } from '../db.js';
import { config } from '../config.js';
import { BipClient } from '../oracle/bipClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface InheritedRoleEdge {
  parentRoleCode: string;
  parentRoleName: string;
  inheritedRoleCount: number;
  childRoleCode: string;
  childRoleName: string;
}

export interface RoleInheritanceLookup {
  canonicalRole: {
    roleCode: string;
    roleName: string;
    inheritedRoleCount: number;
  } | null;
  children: Array<{ roleCode: string; roleName: string }>;
  parents: Array<{ roleCode: string; roleName: string }>;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripHtmlTags(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * Streams base64-encoded <reportBytes> from a SOAP XML file to a decoded output file on disk.
 */
async function streamSoapReportBytesToFile(soapFile: string, outFile: string): Promise<void> {
  const soapStream = fs.createReadStream(soapFile, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  const writer = fs.createWriteStream(outFile);
  let inBytes = false;
  let leftover = '';

  const startRegex = /<([a-zA-Z0-9_-]+:)?reportBytes[^>]*>/;
  const endRegex = /<\/([a-zA-Z0-9_-]+:)?reportBytes>/;

  await new Promise<void>((resolve, reject) => {
    soapStream.on('data', (chunk: string | Buffer) => {
      let data = leftover + String(chunk);
      leftover = '';

      if (!inBytes) {
        const startMatch = data.match(startRegex);
        if (!startMatch || startMatch.index === undefined) {
          leftover = data.slice(-64);
          return;
        }
        inBytes = true;
        data = data.slice(startMatch.index + startMatch[0].length);
      }

      if (inBytes) {
        const endMatch = data.match(endRegex);
        let b64Part = data;
        if (endMatch && endMatch.index !== undefined) {
          b64Part = data.slice(0, endMatch.index);
          inBytes = false;
        }

        const clean = b64Part.replace(/\s+/g, '');
        const usableLen = clean.length - (clean.length % 4);
        if (usableLen > 0) {
          writer.write(Buffer.from(clean.slice(0, usableLen), 'base64'));
        }
        if (inBytes && usableLen < clean.length) {
          leftover = clean.slice(usableLen);
        }
      }
    });

    soapStream.on('end', () => {
      if (leftover.length > 0 && leftover.length % 4 === 0) {
        writer.write(Buffer.from(leftover, 'base64'));
      }
      writer.end(() => resolve());
    });

    soapStream.on('error', reject);
    writer.on('error', reject);
  });
}

/**
 * Parses the HTML table output from /Custom/inherited role count report2.xdo
 * into deduplicated (parentRoleCode, childRoleCode) edges.
 */
async function parseInheritedRoleHtmlStream(htmlFile: string): Promise<{
  rawRowCount: number;
  edges: InheritedRoleEdge[];
}> {
  const edgesMap = new Map<string, InheritedRoleEdge>();
  let rawRowCount = 0;
  let carry = '';
  let headerSeen = false;

  const stream = fs.createReadStream(htmlFile, { encoding: 'utf8', highWaterMark: 256 * 1024 });

  await new Promise<void>((resolve, reject) => {
    stream.on('data', (chunk: string | Buffer) => {
      const text = carry + String(chunk);
      let searchFrom = 0;

      while (true) {
        const trStart = text.indexOf('<tr', searchFrom);
        if (trStart === -1) {
          carry = text.slice(Math.max(searchFrom, text.length - 16));
          break;
        }
        const trEnd = text.indexOf('</tr>', trStart);
        if (trEnd === -1) {
          carry = text.slice(trStart);
          break;
        }

        const trBlock = text.slice(trStart, trEnd + 5);
        searchFrom = trEnd + 5;

        const cellMatches = trBlock.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi);
        if (!cellMatches || cellMatches.length < 5) continue;

        const cells = cellMatches.slice(0, 5).map(stripHtmlTags);
        const [parentRoleName, parentRoleCode, countStr, childRoleName, childRoleCode] = cells;

        if (!headerSeen && parentRoleCode.toUpperCase() === 'ROLE_CODE') {
          headerSeen = true;
          continue;
        }

        if (!parentRoleCode || !childRoleCode) continue;
        rawRowCount++;

        const key = `${parentRoleCode.toUpperCase()}::${childRoleCode.toUpperCase()}`;
        if (!edgesMap.has(key)) {
          edgesMap.set(key, {
            parentRoleCode,
            parentRoleName: parentRoleName || parentRoleCode,
            inheritedRoleCount: Number.parseInt(countStr, 10) || 0,
            childRoleCode,
            childRoleName: childRoleName || childRoleCode,
          });
        }
      }
    });

    stream.on('end', () => resolve());
    stream.on('error', reject);
  });

  return {
    rawRowCount,
    edges: Array.from(edgesMap.values()),
  };
}

/**
 * Manages PostgreSQL-backed ingestion and lookup for
 * /Custom/inherited role count report2.xdo (complete role-to-inherited-role tree,
 * including child roles that have zero functional privileges).
 */
export class InheritedRoleHierarchyService {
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
      CREATE TABLE IF NOT EXISTS oracle_inherited_role_edges (
        id SERIAL PRIMARY KEY,
        environment_host VARCHAR(255) NOT NULL,
        parent_role_code VARCHAR(255) NOT NULL,
        parent_role_name VARCHAR(500),
        inherited_role_count INTEGER NOT NULL DEFAULT 0,
        child_role_code VARCHAR(255) NOT NULL,
        child_role_name VARCHAR(500),
        last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_inherited_role_edges_host_pair UNIQUE (environment_host, parent_role_code, child_role_code)
      );
      CREATE INDEX IF NOT EXISTS idx_inherited_role_edges_host_parent_code
        ON oracle_inherited_role_edges (environment_host, LOWER(parent_role_code));
      CREATE INDEX IF NOT EXISTS idx_inherited_role_edges_host_parent_name
        ON oracle_inherited_role_edges (environment_host, LOWER(parent_role_name));
      CREATE INDEX IF NOT EXISTS idx_inherited_role_edges_host_child_code
        ON oracle_inherited_role_edges (environment_host, LOWER(child_role_code));
      CREATE INDEX IF NOT EXISTS idx_inherited_role_edges_host_child_name
        ON oracle_inherited_role_edges (environment_host, LOWER(child_role_name));
    `);
    this.tableEnsured = true;
  }

  public async syncFromBip(
    reportPath = '/Custom/inherited role count report2.xdo'
  ): Promise<{ success: boolean; count: number; message: string }> {
    if (this.isSyncing) {
      return { success: false, count: 0, message: 'Inherited role hierarchy sync already in progress.' };
    }

    this.isSyncing = true;
    const host = this.getHost();
    const tempSoapFile = path.join(__dirname, `../../temp_inh_soap_${Date.now()}.xml`);
    const tempHtmlFile = path.join(__dirname, `../../temp_inh_data_${Date.now()}.html`);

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

      const soapEnvelope = this.bipClient.generateRunReportEnvelope(reportPath, 'html', -1);

      console.log(`[InheritedRoleHierarchyService] Fetching ${reportPath} (html)...`);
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

      await streamSoapReportBytesToFile(tempSoapFile, tempHtmlFile);
      const { rawRowCount, edges } = await parseInheritedRoleHtmlStream(tempHtmlFile);

      if (edges.length === 0) {
        return {
          success: false,
          count: 0,
          message: `Parsed ${rawRowCount} HTML rows from ${reportPath} but found 0 inherited role edges (live table preserved).`,
        };
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM oracle_inherited_role_edges WHERE environment_host = $1', [host]);

        const BATCH_SIZE = 1000;
        for (let i = 0; i < edges.length; i += BATCH_SIZE) {
          const chunk = edges.slice(i, i + BATCH_SIZE);
          const values: any[] = [];
          const placeholders: string[] = [];

          chunk.forEach((e, idx) => {
            const base = idx * 6;
            placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, NOW())`);
            values.push(host, e.parentRoleCode, e.parentRoleName, e.inheritedRoleCount, e.childRoleCode, e.childRoleName);
          });

          await client.query(
            `INSERT INTO oracle_inherited_role_edges
               (environment_host, parent_role_code, parent_role_name, inherited_role_count, child_role_code, child_role_name, last_synced_at)
             VALUES ${placeholders.join(', ')}
             ON CONFLICT (environment_host, parent_role_code, child_role_code) DO UPDATE SET
               parent_role_name = EXCLUDED.parent_role_name,
               inherited_role_count = EXCLUDED.inherited_role_count,
               child_role_name = EXCLUDED.child_role_name,
               last_synced_at = NOW()`,
            values
          );
        }

        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK');
        throw dbErr;
      } finally {
        client.release();
      }

      console.log(`[InheritedRoleHierarchyService] Synced ${edges.length} unique inherited role edges (from ${rawRowCount} raw rows).`);
      return {
        success: true,
        count: edges.length,
        message: `Synced ${edges.length} inherited role edges.`,
      };
    } catch (err: any) {
      console.error('[InheritedRoleHierarchyService] Sync failed:', err?.message || err);
      return {
        success: false,
        count: 0,
        message: err?.message || 'Inherited role hierarchy sync failed.',
      };
    } finally {
      this.isSyncing = false;
      for (const f of [tempSoapFile, tempHtmlFile]) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch (_) {}
      }
    }
  }

  /**
   * Looks up direct/inherited children and parent grantors for a role code or name.
   */
  public async getRoleInheritance(host: string, target: string): Promise<RoleInheritanceLookup | null> {
    try {
      await this.ensureTable();

      const childRes = await query<{
        parent_role_code: string;
        parent_role_name: string | null;
        inherited_role_count: number;
        child_role_code: string;
        child_role_name: string | null;
      }>(
        `SELECT parent_role_code, parent_role_name, inherited_role_count, child_role_code, child_role_name
         FROM oracle_inherited_role_edges
         WHERE environment_host = $1
           AND (LOWER(parent_role_code) = LOWER($2) OR LOWER(parent_role_name) = LOWER($2))`,
        [host, target]
      );

      // Prefer exact code match if multiple roles share a display name
      let filteredChildRows = childRes.rows;
      const exactCodeRows = childRes.rows.filter(
        (r) => r.parent_role_code.toLowerCase() === target.toLowerCase()
      );
      if (exactCodeRows.length > 0) {
        filteredChildRows = exactCodeRows;
      } else if (childRes.rows.length > 0) {
        const firstCode = childRes.rows[0].parent_role_code.toLowerCase();
        filteredChildRows = childRes.rows.filter((r) => r.parent_role_code.toLowerCase() === firstCode);
      }

      const resolvedCode = filteredChildRows[0]?.parent_role_code || target;

      const parentRes = await query<{
        parent_role_code: string;
        parent_role_name: string | null;
        child_role_code: string;
        child_role_name: string | null;
      }>(
        `SELECT DISTINCT parent_role_code, parent_role_name, child_role_code, child_role_name
         FROM oracle_inherited_role_edges
         WHERE environment_host = $1
           AND (LOWER(child_role_code) = LOWER($2) OR LOWER(child_role_name) = LOWER($2))`,
        [host, resolvedCode]
      );

      if (filteredChildRows.length === 0 && parentRes.rows.length === 0) {
        return null;
      }

      const canonicalFromChild = filteredChildRows[0];
      const canonicalFromParent = parentRes.rows.find(
        (r) => r.child_role_code.toLowerCase() === target.toLowerCase()
      ) || parentRes.rows[0];

      const canonicalRole = canonicalFromChild
        ? {
            roleCode: canonicalFromChild.parent_role_code,
            roleName: canonicalFromChild.parent_role_name || canonicalFromChild.parent_role_code,
            inheritedRoleCount: canonicalFromChild.inherited_role_count || filteredChildRows.length,
          }
        : canonicalFromParent
          ? {
              roleCode: canonicalFromParent.child_role_code,
              roleName: canonicalFromParent.child_role_name || canonicalFromParent.child_role_code,
              inheritedRoleCount: 0,
            }
          : null;

      const childSeen = new Set<string>();
      const children: Array<{ roleCode: string; roleName: string }> = [];
      for (const r of filteredChildRows) {
        const key = r.child_role_code.toUpperCase();
        if (!childSeen.has(key) && key !== canonicalRole?.roleCode.toUpperCase()) {
          childSeen.add(key);
          children.push({
            roleCode: r.child_role_code,
            roleName: r.child_role_name || r.child_role_code,
          });
        }
      }

      const parentSeen = new Set<string>();
      const parents: Array<{ roleCode: string; roleName: string }> = [];
      for (const r of parentRes.rows) {
        const key = r.parent_role_code.toUpperCase();
        if (!parentSeen.has(key) && key !== canonicalRole?.roleCode.toUpperCase()) {
          parentSeen.add(key);
          parents.push({
            roleCode: r.parent_role_code,
            roleName: r.parent_role_name || r.parent_role_code,
          });
        }
      }

      return { canonicalRole, children, parents };
    } catch (_) {
      return null;
    }
  }
}

export const inheritedRoleHierarchyService = new InheritedRoleHierarchyService();
