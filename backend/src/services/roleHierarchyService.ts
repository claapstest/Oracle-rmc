import axios from 'axios';
import * as xml2js from 'xml2js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { query } from '../db.js';
import { config } from '../config.js';
import { BipClient } from '../oracle/bipClient.js';
import { rolePrivilegeCatalogService } from './rolePrivilegeCatalogService.js';
import { rolePrivilegeSummaryService } from './rolePrivilegeSummaryService.js';
import { inheritedRoleHierarchyService } from './inheritedRoleHierarchyService.js';
import { encryptRawField, trackingColumns } from '../security/encryptedRecordWriter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getHierarchyCacheFilePath(): string {
  const candidates = [
    path.resolve(__dirname, '../../oracle_role_hierarchy_cache.json'),
    path.resolve(process.cwd(), 'oracle_role_hierarchy_cache.json'),
    path.resolve(process.cwd(), 'backend/oracle_role_hierarchy_cache.json'),
    path.resolve(__dirname, '../oracle_role_hierarchy_cache.json'),
    path.resolve(__dirname, '../../../oracle_role_hierarchy_cache.json'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function getPrivilegeCountCacheFilePath(): string {
  const candidates = [
    path.resolve(__dirname, '../../role_privilege_count_cache.json'),
    path.resolve(process.cwd(), 'role_privilege_count_cache.json'),
    path.resolve(process.cwd(), 'backend/role_privilege_count_cache.json'),
    path.resolve(__dirname, '../role_privilege_count_cache.json'),
    path.resolve(__dirname, '../../../role_privilege_count_cache.json'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

const CACHE_FILE_PATH = getHierarchyCacheFilePath();
const ROLE_PRIVILEGE_COUNT_CACHE_PATH = getPrivilegeCountCacheFilePath();

export interface RolePrivilegeSummaryItem {
  roleCode: string;
  roleName: string;
  directCount: number;
  indirectCount: number;
  totalCount: number;
}
function getSeedFilePath(): string {
  const candidates = [
    path.join(__dirname, '../config/role_hierarchy_seed.json'),
    path.resolve(__dirname, '../../src/config/role_hierarchy_seed.json'),
    path.resolve(process.cwd(), 'src/config/role_hierarchy_seed.json'),
    path.resolve(process.cwd(), 'backend/src/config/role_hierarchy_seed.json'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}
const SEED_FILE_PATH = getSeedFilePath();

export interface RoleHierarchyItem {
  id: number | string;
  roleName: string;
  roleCode: string;
  category: string;
  parentRole: string;
  parentRoleType: string;
  childRole: string;
  childRoleType: string;
  relationshipType: string;
  privileges?: Array<{ code: string; name: string; description?: string }>;
  privilegeCount?: number;
}

export interface RoleHierarchyTreeNode {
  name: string;
  code: string;
  type: string;
  category: string;
  relationship?: string;
  children?: RoleHierarchyTreeNode[];
  privileges?: Array<{ code: string; name: string; description?: string }>;
}

export interface RoleHierarchyTreeResult {
  roleName: string;
  roleCode: string;
  category: string;
  parents: Array<{ name: string; type: string }>;
  childrenTree: RoleHierarchyTreeNode[];
  privileges: Array<{ code: string; name: string; description?: string }>;
  totalDescendants: number;
}

export class RoleHierarchyService {
  private bipClient: BipClient;
  private memoryCache: RoleHierarchyItem[] | null = null;
  private compactCache: { items: any[]; privilegesCatalog: any[]; privilegeSets: number[][]; lastSyncedAt: string | null } | null = null;
  private dbLoaded = false;
  private dbLoadPromise: Promise<void> | null = null;
  private isSyncing = false;
  private lastSyncedAt: string | null = null;

  constructor() {
    this.bipClient = new BipClient();
    this.loadCacheFromDisk();
  }

  private getHost(): string {
    const rawUrl = (process.env.FUSION_HOST || config.oracle.baseUrl || 'eiiv-dev14.fa.us6.oraclecloud.com').trim().toLowerCase();
    try {
      if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
        return new URL(rawUrl).host;
      }
    } catch (_) { }
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '') || 'eiiv-dev14.fa.us6.oraclecloud.com';
  }

  private loadCacheFromDisk() {
    try {
      if (fs.existsSync(CACHE_FILE_PATH)) {
        const raw = fs.readFileSync(CACHE_FILE_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          this.memoryCache = parsed.items;
          this.lastSyncedAt = parsed.lastSyncedAt || null;
          console.log(`[RoleHierarchyService] Loaded ${this.memoryCache?.length || 0} cached hierarchy relationships from disk.`);
          return;
        }
      }
      // Note: We do NOT load SEED_FILE_PATH here to avoid poisoning memoryCache with the truncated 8-privilege bootstrap set.
      // Full hierarchy with all complete privileges will be loaded directly from PostgreSQL.
    } catch (err) {
      console.warn('[RoleHierarchyService] Failed to load disk cache:', (err as Error).message);
    }
  }

  private saveCacheToDisk(items: RoleHierarchyItem[]) {
    try {
      this.lastSyncedAt = new Date().toISOString();
      fs.writeFileSync(
        CACHE_FILE_PATH,
        JSON.stringify({
          lastSyncedAt: this.lastSyncedAt,
          totalCount: items.length,
          items,
        }, null, 2),
        'utf8'
      );
    } catch (err) {
      console.warn('[RoleHierarchyService] Failed to save disk cache:', (err as Error).message);
    }
  }

  /**
   * Runs the Oracle Fusion BI Publisher report /Custom/Role_Hierarchy_Privileges.xdo live,
   * parses the XML data, and persists records with live privileges to PostgreSQL and local disk cache.
   */
  public async syncFromBip(reportPath = '/Custom/Role_Hierarchy_Privileges.xdo'): Promise<{ success: boolean; count: number; message: string }> {
    if (this.isSyncing) {
      return { success: false, count: 0, message: 'Sync already in progress.' };
    }

    this.isSyncing = true;
    console.log(`[RoleHierarchyService] Starting BIP sync for report: "${reportPath}"...`);

    try {
      const { baseUrl } = (this.bipClient as any).getCredentials();
      const endpoint = `${baseUrl}/xmlpserver/services/ExternalReportWSSService`;
      const soapEnvelope = this.bipClient.generateRunReportEnvelope(reportPath, 'xml', -1);

      const tempSoapFile = path.join(__dirname, `../../temp_bip_soap_${Date.now()}.xml`);
      const tempXmlFile = path.join(__dirname, `../../temp_bip_hierarchy_${Date.now()}.xml`);

      console.log(`[RoleHierarchyService] Downloading live report via HTTP stream to "${tempSoapFile}"...`);

      const response = await axios.post(endpoint, soapEnvelope, {
        headers: {
          'Content-Type': 'application/soap+xml; charset=UTF-8',
          'Action': 'runReport',
        },
        responseType: 'stream',
        timeout: 300000,
      });

      // Stream HTTP response directly to temporary file on disk (never creates a 512MB string)
      await new Promise<void>((resolve, reject) => {
        const writer = fs.createWriteStream(tempSoapFile);
        response.data.pipe(writer);
        writer.on('finish', () => resolve());
        writer.on('error', (err) => reject(err));
      });

      const soapSize = fs.statSync(tempSoapFile).size;
      console.log(`[RoleHierarchyService] Downloaded ${(soapSize / (1024 * 1024)).toFixed(2)} MB SOAP envelope. Stream-decoding base64 reportBytes...`);

      // Stream decode base64 between <reportBytes> and </reportBytes> (with optional namespace prefixes like pub: or ns2:) directly to XML file
      const soapStream = fs.createReadStream(tempSoapFile, { encoding: 'utf8', highWaterMark: 64 * 1024 });
      const xmlWriter = fs.createWriteStream(tempXmlFile);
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
      await new Promise<void>((resolve) => xmlWriter.end(() => resolve()));

      // Clean up SOAP file immediately
      try {
        if (fs.existsSync(tempSoapFile)) fs.unlinkSync(tempSoapFile);
      } catch (_) { }

      const xmlSize = fs.statSync(tempXmlFile).size;
      console.log(`[RoleHierarchyService] Decoded ${(xmlSize / (1024 * 1024)).toFixed(2)} MB raw XML payload. Extracting hierarchy records...`);

      // Pre-load existing roles from oracle_raw_roles to resolve role codes if missing
      const host = this.getHost();
      const roleCodeMap = new Map<string, string>();
      try {
        const rolesRes = await query('SELECT role_code, role_name FROM oracle_raw_roles WHERE environment_host = $1', [host]);
        for (const r of rolesRes.rows) {
          if (r.role_name) {
            roleCodeMap.set(r.role_name.trim().toLowerCase(), r.role_code);
          }
        }
      } catch (_) { }

      // Stream extract <G_1> or <ROW> items in 128KB chunks, deduplicating by (parent, child) on the fly
      // so we never hold 500k+ duplicate rawRows or seenPrivKeys strings in V8 heap.
      const pairMap = new Map<string, {
        item: RoleHierarchyItem;
        privCodes: Set<string>;
      }>();
      let totalRowsProcessed = 0;

      try {
        const stream = fs.createReadStream(tempXmlFile, { encoding: 'utf8', highWaterMark: 128 * 1024 });
        let buffer = '';
        const rowRegex = /<(?:G_1|ROW)>([\s\S]*?)<\/(?:G_1|ROW)>/g;

        for await (const chunk of stream) {
          buffer += chunk;
          rowRegex.lastIndex = 0;
          let lastConsumed = 0;
          let match: RegExpExecArray | null;

          while ((match = rowRegex.exec(buffer)) !== null) {
            lastConsumed = rowRegex.lastIndex;
            const block = match[1];

            const parent = block.match(/<(?:PARENT_ROLE|PARENT_ROLE_NAME)>([\s\S]*?)<\/(?:PARENT_ROLE|PARENT_ROLE_NAME)>/)?.[1]?.trim() || '';
            const child = block.match(/<(?:CHILD_ROLE|CHILD_ROLE_NAME)>([\s\S]*?)<\/(?:CHILD_ROLE|CHILD_ROLE_NAME)>/)?.[1]?.trim() || '';
            if (!parent || !child) continue;

            totalRowsProcessed++;
            const dedupeKey = `${parent.toLowerCase()}|||${child.toLowerCase()}`;
            let entry = pairMap.get(dedupeKey);

            if (!entry) {
              const parentType = block.match(/<PARENT_ROLE_TYPE>([\s\S]*?)<\/PARENT_ROLE_TYPE>/)?.[1]?.trim() || 'DUTY';
              const childType = block.match(/<CHILD_ROLE_TYPE>([\s\S]*?)<\/CHILD_ROLE_TYPE>/)?.[1]?.trim() || 'JOB';
              const rawRoleCode = block.match(/<(?:CHILD_ROLE_CODE|ROLE_CODE)>([\s\S]*?)<\/(?:CHILD_ROLE_CODE|ROLE_CODE)>/)?.[1]?.trim() || '';

              let category = 'Duty';
              const pUpper = parentType.toUpperCase();
              const cUpper = childType.toUpperCase();
              if (pUpper.includes('JOB') || cUpper.includes('JOB')) {
                category = 'Job';
              } else if (pUpper.includes('ABSTRACT') || cUpper.includes('ABSTRACT')) {
                category = 'Abstract';
              } else if (pUpper.includes('DATA') || cUpper.includes('DATA')) {
                category = 'Data';
              } else if (pUpper.includes('GRC') || cUpper.includes('GRC')) {
                category = 'GRC';
              }

              const roleCode = rawRoleCode ||
                roleCodeMap.get(child.toLowerCase()) ||
                roleCodeMap.get(parent.toLowerCase()) ||
                `ORA_${child.toUpperCase().replace(/[^A-Z0-9_]/g, '_').substring(0, 30)}`;

              entry = {
                item: {
                  id: pairMap.size + 1,
                  roleName: child,
                  roleCode,
                  category,
                  parentRole: parent,
                  parentRoleType: parentType,
                  childRole: child,
                  childRoleType: childType,
                  relationshipType: `${parentType} grants ${childType}`,
                  privileges: [],
                  privilegeCount: 0,
                },
                privCodes: new Set<string>(),
              };
              pairMap.set(dedupeKey, entry);
            }

            const priv = block.match(/<PRIVILEGE>([\s\S]*?)<\/PRIVILEGE>/)?.[1]?.trim() || '';
            const privName = block.match(/<PRIVILEGE_DISPLAY_NAME>([\s\S]*?)<\/PRIVILEGE_DISPLAY_NAME>/)?.[1]?.trim() || '';
            if (priv || privName) {
              const privKey = priv.toLowerCase() || privName.toLowerCase();
              if (!entry.privCodes.has(privKey)) {
                entry.privCodes.add(privKey);
                const privDesc = block.match(/<(?:PRIVILEGE_DESCRIPTION|PRIVILEGE_DESC|DESCRIPTION)>([\s\S]*?)<\/(?:PRIVILEGE_DESCRIPTION|PRIVILEGE_DESC|DESCRIPTION)>/)?.[1]?.trim() || '';
                const privs = (entry.item.privileges ??= []);
                privs.push({
                  code: priv,
                  name: privName || priv,
                  description: privDesc || undefined,
                });
                entry.item.privilegeCount = privs.length;
              }
            }
          }

          if (lastConsumed > 0) {
            buffer = buffer.slice(lastConsumed);
          } else {
            const nextOpen = buffer.search(/<(?:G_1|ROW)>/);
            if (nextOpen > 0) {
              buffer = buffer.slice(nextOpen);
            }
          }
        }
      } finally {
        try {
          if (fs.existsSync(tempXmlFile)) {
            fs.unlinkSync(tempXmlFile);
          }
        } catch (_) { }
      }

      const items: RoleHierarchyItem[] = Array.from(pairMap.values(), (v) => v.item);
      pairMap.clear();

      console.log(`[RoleHierarchyService] Extracted ${totalRowsProcessed.toLocaleString()} raw rows into ${items.length.toLocaleString()} unique hierarchy pairs.`);

      if (items.length === 0) {
        return { success: true, count: 0, message: 'BIP report returned 0 records.' };
      }

      // Persist to PostgreSQL database in batches
      try {
        await this.persistItemsToDatabase(items);
        console.log(`[RoleHierarchyService] Successfully persisted ${items.length} records to oracle_raw_role_hierarchy in PostgreSQL.`);
      } catch (dbErr) {
        console.error('[RoleHierarchyService] DB persist error (fallback to file cache):', (dbErr as Error).message);
      }

      // Save to memory and disk cache
      this.memoryCache = items;
      this.compactCache = null;
      this.dbLoaded = true;
      this.saveCacheToDisk(items);

      return {
        success: true,
        count: items.length,
        message: `Successfully synchronized ${items.length.toLocaleString()} role hierarchy relationships with functional privileges from Oracle Fusion.`,
      };
    } catch (err: any) {
      console.error('[RoleHierarchyService] BIP sync failed:', err.message);
      throw err;
    } finally {
      this.isSyncing = false;
    }
  }

  public async persistItemsToDatabase(items: RoleHierarchyItem[]): Promise<void> {
    if (!Array.isArray(items) || items.length === 0) return;
    const host = this.getHost();
    const BATCH_SIZE = 500;
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      const batch = items.slice(i, i + BATCH_SIZE);
      const values: any[] = [];
      const valueClauses: string[] = [];
      const pending: Array<() => Promise<void>> = [];

      batch.forEach((item, bIdx) => {
        const offset = bIdx * 9;
        // Encrypted sync writes are awaited sequentially below (forEach body stays sync).
        pending.push(async () => {
          const write = await encryptRawField(
            'oracle_raw_role_hierarchy',
            { parent_role_name: item.parentRole, child_role_name: item.childRole },
            item,
            host
          );
          valueClauses.push(
            `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}::jsonb, $${offset + 10}, $${offset + 11}, $${offset + 12}, $${offset + 13})`
          );
          values.push(
            host,
            item.parentRole,
            item.parentRoleType,
            item.childRole,
            item.childRoleType,
            item.roleCode,
            item.category,
            item.relationshipType,
            typeof write.rawValue === 'string' ? write.rawValue : JSON.stringify(write.rawValue),
            ...trackingColumns(write)
          );
        });
      });

      for (const task of pending) await task();

      const sql = `
        INSERT INTO oracle_raw_role_hierarchy 
          (environment_host, parent_role_name, parent_role_type, child_role_name, child_role_type, role_code, category, relationship_type, raw_record, is_encrypted, encryption_format_version, encryption_key_id, encrypted_at)
        VALUES ${valueClauses.join(', ')}
        ON CONFLICT (environment_host, parent_role_name, child_role_name) DO UPDATE SET
          parent_role_type = EXCLUDED.parent_role_type,
          child_role_type = EXCLUDED.child_role_type,
          role_code = EXCLUDED.role_code,
          category = EXCLUDED.category,
          relationship_type = EXCLUDED.relationship_type,
          raw_record = EXCLUDED.raw_record,
          is_encrypted = EXCLUDED.is_encrypted,
          encryption_format_version = EXCLUDED.encryption_format_version,
          encryption_key_id = EXCLUDED.encryption_key_id,
          encrypted_at = EXCLUDED.encrypted_at,
          last_synced_at = NOW();
      `;
      await query(sql, values);
    }
  }

  private async ensureLoadedFromDb(forceRefresh = false): Promise<void> {
    if (!forceRefresh && this.dbLoaded) return;
    if (this.dbLoadPromise) return this.dbLoadPromise;

    this.dbLoadPromise = (async () => {
      const host = this.getHost();
      try {
        const hostPickRes = await query<{ environment_host: string }>(
          `SELECT environment_host
           FROM oracle_raw_role_hierarchy
           WHERE environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com' OR true
           ORDER BY (CASE WHEN environment_host = $1 THEN 0 WHEN environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com' THEN 1 ELSE 2 END)
           LIMIT 1`,
          [host]
        );
        const targetHost = hostPickRes.rows[0]?.environment_host;
        if (targetHost) {
          // Fetch edge metadata + MD5 hashes in parallel with only distinct privilege sets (~759 rows instead of 17,481)
          const [edgesRes, setsRes] = await Promise.all([
            query(
              `SELECT id, parent_role_name, parent_role_type, child_role_name, child_role_type, role_code, category, relationship_type,
                      md5(COALESCE((raw_record->'privileges')::text, '[]')) AS priv_hash,
                      last_synced_at
               FROM oracle_raw_role_hierarchy
               WHERE environment_host = $1
               ORDER BY child_role_name ASC, id ASC`,
              [targetHost]
            ),
            query(
              `SELECT DISTINCT ON (md5(COALESCE((raw_record->'privileges')::text, '[]')))
                      md5(COALESCE((raw_record->'privileges')::text, '[]')) AS priv_hash,
                      COALESCE(raw_record->'privileges', '[]'::jsonb) AS privileges
               FROM oracle_raw_role_hierarchy
               WHERE environment_host = $1
                 AND jsonb_array_length(COALESCE(raw_record->'privileges', '[]'::jsonb)) > 0`,
              [targetHost]
            )
          ]);

          const privIntern = new Map<string, { code: string; name: string; description: string }>();
          const privByHash = new Map<string, Array<{ code: string; name: string; description: string }>>();
          for (const s of setsRes.rows) {
            const rawPrivs = Array.isArray(s.privileges) ? s.privileges : [];
            const interned: Array<{ code: string; name: string; description: string }> = rawPrivs.map((p: any) => {
              const code = p?.code || '';
              const name = p?.name || '';
              const desc = p?.description || '';
              const pk = `${code}\u0000${name}\u0000${desc}`;
              let obj = privIntern.get(pk);
              if (!obj) {
                obj = { code, name, description: desc };
                privIntern.set(pk, obj);
              }
              return obj;
            });
            privByHash.set(String(s.priv_hash), interned);
          }

          if (edgesRes.rows.length > 0) {
            const syncedAtIso = edgesRes.rows[0].last_synced_at
              ? new Date(edgesRes.rows[0].last_synced_at).toISOString()
              : null;
            const loaded: RoleHierarchyItem[] = edgesRes.rows.map((r, idx) => {
              const sharedPrivs = privByHash.get(String(r.priv_hash)) || [];
              return {
                id: r.id || idx + 1,
                roleName: r.child_role_name,
                roleCode: r.role_code || `ORA_ROLE_${idx + 1}`,
                category: r.category || 'Duty',
                parentRole: r.parent_role_name,
                parentRoleType: r.parent_role_type || 'DUTY',
                childRole: r.child_role_name,
                childRoleType: r.child_role_type || 'JOB',
                relationshipType: r.relationship_type || `${r.parent_role_type || 'DUTY'} grants ${r.child_role_type || 'JOB'}`,
                privileges: sharedPrivs,
                privilegeCount: sharedPrivs.length,
              };
            });

            this.memoryCache = loaded;
            this.compactCache = null;
            this.lastSyncedAt = syncedAtIso;
            this.dbLoaded = true;
            console.log(`[RoleHierarchyService] Loaded ${loaded.length} authoritative role hierarchy relationships from PostgreSQL (${privIntern.size} unique privileges, ${privByHash.size} unique sets).`);
          }
        }
      } catch (err) {
        console.warn('[RoleHierarchyService] PostgreSQL load warning:', (err as Error).message);
      }

      // One-time backfill to PostgreSQL if DB table is empty and disk cache already exists locally
      if (!this.dbLoaded && this.memoryCache && this.memoryCache.length > 0) {
        try {
          await this.persistItemsToDatabase(this.memoryCache);
          this.compactCache = null;
          this.dbLoaded = true;
          console.log(`[RoleHierarchyService] Backfilled ${this.memoryCache.length} hierarchy rows into PostgreSQL.`);
        } catch (seedErr) {
          console.warn('[RoleHierarchyService] Backfill warning:', (seedErr as Error).message);
        }
      }

      // Fallback to seed file ONLY if database and disk cache are completely empty
      if ((!this.memoryCache || this.memoryCache.length === 0) && fs.existsSync(SEED_FILE_PATH)) {
        try {
          const rawSeed = fs.readFileSync(SEED_FILE_PATH, 'utf8');
          const parsedSeed = JSON.parse(rawSeed);
          if (Array.isArray(parsedSeed.items) && parsedSeed.items.length > 0) {
            this.memoryCache = parsedSeed.items;
            this.compactCache = null;
            this.lastSyncedAt = parsedSeed.lastSyncedAt || new Date().toISOString();
            this.seedDatabaseIfEmpty(parsedSeed.items).catch(() => { });
          }
        } catch (_) { }
      }
    })().finally(() => {
      this.dbLoadPromise = null;
    });

    return this.dbLoadPromise;
  }

  /**
   * Retrieves role hierarchy rows from PostgreSQL with filtering and optional lossless privilege deduplication.
   */
  public async getHierarchyReport(options?: {
    search?: string;
    category?: string;
    page?: number;
    limit?: number;
    forceRefresh?: boolean;
    compact?: boolean;
  }): Promise<{
    success: boolean;
    dataSource: string;
    items: any[];
    privilegesCatalog?: Array<{ code: string; name: string; description: string }>;
    privilegeSets?: number[][];
    totalCount: number;
    lastSyncedAt: string | null;
  }> {
    if (options?.forceRefresh) {
      await this.ensureLoadedFromDb(true);
    } else if (!this.dbLoaded) {
      // Serve warm disk cache immediately instead of blocking HTTP requests for ~9s;
      // reconcile PostgreSQL asynchronously once in the background.
      if (this.memoryCache && this.memoryCache.length > 0) {
        if (!this.dbLoadPromise) {
          this.ensureLoadedFromDb(false).catch(() => { });
        }
      } else {
        await this.ensureLoadedFromDb(false);
      }
    }

    let allItems = this.memoryCache || [];

    // Filter by search (checks role names, role codes, relationship, and privileges)
    if (options?.search) {
      const q = options.search.toLowerCase().trim();
      allItems = allItems.filter(
        i =>
          i.roleName.toLowerCase().includes(q) ||
          i.roleCode.toLowerCase().includes(q) ||
          i.parentRole.toLowerCase().includes(q) ||
          i.childRole.toLowerCase().includes(q) ||
          i.relationshipType.toLowerCase().includes(q) ||
          (i.privileges && i.privileges.some(p => p.code.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)))
      );
    }

    // Filter by category
    if (options?.category && options.category !== 'ALL') {
      const cat = options.category.toLowerCase().trim();
      allItems = allItems.filter(i => i.category.toLowerCase() === cat);
    }

    if (options?.compact) {
      const isUnfiltered = !options?.search && (!options?.category || options.category === 'ALL');
      if (isUnfiltered && this.compactCache && this.compactCache.lastSyncedAt === this.lastSyncedAt) {
        return {
          success: true,
          dataSource: 'PostgreSQL Database',
          items: this.compactCache.items,
          privilegesCatalog: this.compactCache.privilegesCatalog,
          privilegeSets: this.compactCache.privilegeSets,
          totalCount: this.compactCache.items.length,
          lastSyncedAt: this.lastSyncedAt,
        };
      }

      const privilegesCatalog: Array<{ code: string; name: string; description: string }> = [];
      const privIdxMap = new Map<string, number>();
      const privilegeSets: number[][] = [];
      const setIdxMap = new Map<string, number>();

      const compactItems = allItems.map((it) => {
        const { privileges, ...rest } = it;
        let privSetId = -1;
        if (Array.isArray(privileges) && privileges.length > 0) {
          const ids = privileges.map((p: any) => {
            const code = p?.code || '';
            const name = p?.name || '';
            const description = p?.description || '';
            const pk = `${code}\u0000${name}\u0000${description}`;
            let idx = privIdxMap.get(pk);
            if (idx === undefined) {
              idx = privilegesCatalog.length;
              privIdxMap.set(pk, idx);
              privilegesCatalog.push({ code, name, description });
            }
            return idx;
          });
          const sk = ids.join(',');
          const existingSetId = setIdxMap.get(sk);
          if (existingSetId !== undefined) {
            privSetId = existingSetId;
          } else {
            privSetId = privilegeSets.length;
            setIdxMap.set(sk, privSetId);
            privilegeSets.push(ids);
          }
        }
        return { ...rest, privSetId };
      });

      if (isUnfiltered) {
        this.compactCache = { items: compactItems, privilegesCatalog, privilegeSets, lastSyncedAt: this.lastSyncedAt };
      }

      return {
        success: true,
        dataSource: 'PostgreSQL Database',
        items: compactItems,
        privilegesCatalog,
        privilegeSets,
        totalCount: compactItems.length,
        lastSyncedAt: this.lastSyncedAt,
      };
    }

    return {
      success: true,
      dataSource: 'PostgreSQL Database',
      items: allItems,
      totalCount: allItems.length,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  /**
   * Returns cached hierarchy items synchronously (loading from disk/seed if needed)
   */
  public getCachedItems(): RoleHierarchyItem[] {
    if (!this.memoryCache || this.memoryCache.length === 0) {
      this.loadCacheFromDisk();
    }
    return this.memoryCache || [];
  }

  /**
   * Constructs an interactive multi-level hierarchy tree for a given role name.
   * Pulls authoritative duty role inheritances and functional privileges directly from the database role hierarchy.
   */
  private async buildTreeFromPrivilegeSummary(target: string): Promise<RoleHierarchyTreeResult | null> {
    try {
      const host = this.getHost();
      const [summaryRes, inheritance] = await Promise.all([
        query<{
          role_code: string;
          role_name: string | null;
          details: any;
        }>(
          `SELECT role_code, role_name, details
           FROM oracle_role_privilege_summary
           WHERE environment_host = $1
             AND (LOWER(role_code) = LOWER($2) OR LOWER(role_name) = LOWER($2))
           ORDER BY (CASE WHEN LOWER(role_code) = LOWER($2) THEN 0 ELSE 1 END) ASC
           LIMIT 1`,
          [host, target]
        ),
        inheritedRoleHierarchyService.getRoleInheritance(host, target),
      ]);

      if ((!summaryRes || summaryRes.rows.length === 0) && !inheritance) {
        return null;
      }

      const row = summaryRes?.rows?.[0];
      const roleCode = row?.role_code || inheritance?.canonicalRole?.roleCode || target;
      const canonicalName = row?.role_name || inheritance?.canonicalRole?.roleName || roleCode;
      const details: Array<{ type?: string; privilegeCode?: string; privilegeName?: string; sourceRoles?: string }> =
        Array.isArray(row?.details) ? row.details : [];

      const directPrivs: Array<{ code: string; name: string; description?: string }> = [];
      const directSeen = new Set<string>();
      const sourceRolePrivs = new Map<string, Array<{ code: string; name: string; description?: string }>>();
      const sourceRolePrivSeen = new Map<string, Set<string>>();

      for (const d of details) {
        const pCode = (d.privilegeCode || '').trim();
        const pName = (d.privilegeName || pCode).trim();
        if (!pCode && !pName) continue;

        const isDirect = (d.type || '').toUpperCase() === 'DIRECT';
        if (isDirect) {
          const key = pCode.toUpperCase() || pName.toUpperCase();
          if (!directSeen.has(key)) {
            directSeen.add(key);
            directPrivs.push({ code: pCode || pName, name: pName || pCode, description: '' });
          }
        }

        const sources = (d.sourceRoles || '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && s.toLowerCase() !== roleCode.toLowerCase());

        for (const srcCode of sources) {
          const srcUpper = srcCode.toUpperCase();
          if (!sourceRolePrivs.has(srcUpper)) {
            sourceRolePrivs.set(srcUpper, []);
            sourceRolePrivSeen.set(srcUpper, new Set<string>());
          }
          const seenSet = sourceRolePrivSeen.get(srcUpper)!;
          const pKey = pCode.toUpperCase() || pName.toUpperCase();
          if (!seenSet.has(pKey)) {
            seenSet.add(pKey);
            sourceRolePrivs.get(srcUpper)!.push({
              code: pCode || pName,
              name: pName || pCode,
              description: `Granted via ${srcCode}`,
            });
          }
        }
      }

      // Merge authoritative child roles from /Custom/inherited role count report2.xdo
      // with any sourceRoles discovered in privilege summary (preserving zero-privilege children).
      const mergedChildrenMap = new Map<string, { roleCode: string; roleName: string }>();
      for (const c of inheritance?.children || []) {
        const upper = c.roleCode.toUpperCase();
        if (!mergedChildrenMap.has(upper)) {
          mergedChildrenMap.set(upper, { roleCode: c.roleCode, roleName: c.roleName || c.roleCode });
        }
      }
      for (const d of details) {
        const sources = (d.sourceRoles || '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && s.toLowerCase() !== roleCode.toLowerCase());
        for (const srcCode of sources) {
          const upper = srcCode.toUpperCase();
          if (!mergedChildrenMap.has(upper)) {
            mergedChildrenMap.set(upper, { roleCode: srcCode, roleName: srcCode });
          }
        }
      }

      const allChildCodes = Array.from(mergedChildrenMap.values()).map((c) => c.roleCode);
      const summaryNameMap = new Map<string, string>();
      const summaryChildPrivsMap = new Map<string, Array<{ code: string; name: string; description?: string }>>();

      if (allChildCodes.length > 0) {
        try {
          const childSummaryRes = await query<{ role_code: string; role_name: string | null; details: any }>(
            `SELECT role_code, role_name, details
             FROM oracle_role_privilege_summary
             WHERE environment_host = $1 AND role_code = ANY($2::text[])`,
            [host, allChildCodes]
          );
          for (const nr of childSummaryRes.rows) {
            if (!nr.role_code) continue;
            const upper = nr.role_code.toUpperCase();
            summaryNameMap.set(upper, nr.role_name || nr.role_code);
            if (!sourceRolePrivs.has(upper) && Array.isArray(nr.details) && nr.details.length > 0) {
              const seen = new Set<string>();
              const privList: Array<{ code: string; name: string; description?: string }> = [];
              for (const d of nr.details) {
                const pCode = String(d.privilegeCode || '').trim();
                const pName = String(d.privilegeName || pCode).trim();
                const pKey = pCode.toUpperCase() || pName.toUpperCase();
                if (!pKey || seen.has(pKey)) continue;
                seen.add(pKey);
                privList.push({
                  code: pCode || pName,
                  name: pName || pCode,
                  description: d.sourceRoles ? `Granted via ${d.sourceRoles}` : '',
                });
              }
              summaryChildPrivsMap.set(upper, privList);
            }
          }
        } catch (_) {}
      }

      const inferType = (code: string): string => {
        const u = code.toUpperCase();
        if (u.includes('_JOB')) return 'JOB';
        if (u.includes('_ABSTRACT')) return 'ABSTRACT';
        if (u.includes('_DATA')) return 'DATA';
        return 'DUTY';
      };

      const childrenTree: RoleHierarchyTreeNode[] = Array.from(mergedChildrenMap.values()).map((child) => {
        const upper = child.roleCode.toUpperCase();
        const friendlyName =
          child.roleName && child.roleName !== child.roleCode
            ? child.roleName
            : summaryNameMap.get(upper) || child.roleCode;
        const srcType = inferType(child.roleCode);
        const privs = sourceRolePrivs.get(upper) || summaryChildPrivsMap.get(upper) || [];
        return {
          name: friendlyName,
          code: child.roleCode,
          type: srcType,
          category: srcType === 'JOB' ? 'Job' : srcType === 'ABSTRACT' ? 'Abstract' : srcType === 'DATA' ? 'Data' : 'Duty',
          relationship: `${srcType} granted to ${inferType(roleCode)}`,
          privileges: privs,
          children: [],
        };
      });

      const parents: Array<{ name: string; type: string }> = (inheritance?.parents || []).map((p) => ({
        name: p.roleName || p.roleCode,
        type: inferType(p.roleCode),
      }));

      childrenTree.sort((a, b) => a.name.localeCompare(b.name));
      parents.sort((a, b) => a.name.localeCompare(b.name));

      const rType = inferType(roleCode);
      return {
        roleName: canonicalName,
        roleCode,
        category: rType === 'JOB' ? 'Job' : rType === 'ABSTRACT' ? 'Abstract' : rType === 'DATA' ? 'Data' : 'Duty',
        parents,
        childrenTree,
        privileges: directPrivs,
        totalDescendants: childrenTree.length,
      };
    } catch (_) {
      return null;
    }
  }

  public async getRoleHierarchyTree(roleName: string): Promise<RoleHierarchyTreeResult> {
    const target = roleName.trim();
    const targetLower = target.toLowerCase();

    // Primary: build tree from freshly synced oracle_role_privilege_summary (/Custom/privilege Count check Report.xdo)
    const summaryTree = await this.buildTreeFromPrivilegeSummary(target);
    if (summaryTree) {
      return summaryTree;
    }

    // Query targeted role relations directly from PostgreSQL (<20ms)
    let targetedItems: RoleHierarchyItem[] = [];
    try {
      const res = await query(
        `SELECT id, parent_role_name, parent_role_type, child_role_name, child_role_type, role_code, category, relationship_type,
                COALESCE(raw_record->'privileges', '[]'::jsonb) AS privileges
         FROM oracle_raw_role_hierarchy 
         WHERE (LOWER(child_role_name) = LOWER($1) OR LOWER(parent_role_name) = LOWER($1) OR LOWER(role_code) = LOWER($1))`,
        [target]
      );
      if (res.rows.length > 0) {
        targetedItems = res.rows.map((r, i) => ({
          id: r.id || i + 1,
          roleName: r.child_role_name,
          roleCode: r.role_code || `ORA_ROLE_${i + 1}`,
          category: r.category || 'Duty',
          parentRole: r.parent_role_name,
          parentRoleType: r.parent_role_type || 'DUTY',
          childRole: r.child_role_name,
          childRoleType: r.child_role_type || 'JOB',
          relationshipType: r.relationship_type || `${r.parent_role_type} grants ${r.child_role_type}`,
          privileges: Array.isArray(r.privileges) ? r.privileges : [],
          privilegeCount: Array.isArray(r.privileges) ? r.privileges.length : 0,
        }));
      }
    } catch (_) { }

    const report = targetedItems.length > 0 ? { items: targetedItems } : await this.getHierarchyReport();
    const items = report.items;

    // Find direct match or canonical record
    const directMatch = items.find(
      i =>
        i.roleName.toLowerCase() === targetLower ||
        i.childRole.toLowerCase() === targetLower ||
        (i.roleCode && i.roleCode.toLowerCase() === targetLower) ||
        i.parentRole.toLowerCase() === targetLower
    );

    const canonicalName = directMatch
      ? (directMatch.childRole.toLowerCase() === targetLower || (directMatch.roleCode && directMatch.roleCode.toLowerCase() === targetLower)
        ? directMatch.childRole
        : (directMatch.roleName.toLowerCase() === targetLower ? directMatch.roleName : directMatch.parentRole))
      : target;
    const canonicalLower = canonicalName.toLowerCase();
    const roleCode = directMatch?.roleCode || `ORA_${canonicalName.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`;

    // 1. Gather all unique functional privileges across ALL matching records for this role in the database
    const privMap = new Map<string, { code: string; name: string; description?: string }>();
    items.forEach(item => {
      const match =
        item.childRole.toLowerCase() === canonicalLower ||
        item.roleName.toLowerCase() === canonicalLower ||
        (item.roleCode && item.roleCode.toLowerCase() === targetLower) ||
        item.parentRole.toLowerCase() === canonicalLower;

      if (match && item.privileges && item.privileges.length > 0) {
        item.privileges.forEach((p: any) => {
          if (p.code && !privMap.has(p.code.toUpperCase())) {
            privMap.set(p.code.toUpperCase(), {
              code: p.code,
              name: p.name || p.code,
              description: p.description || ''
            });
          }
        });
      }
    });

    let rootPrivs = Array.from(privMap.values());
    if (rootPrivs.length === 0) {
      const rootPrivResult = rolePrivilegeCatalogService.getPrivilegesByRole(canonicalName);
      rootPrivs = (rootPrivResult?.privileges || []).map(p =>
        typeof p === 'string'
          ? { code: p, name: p, description: '' }
          : { code: (p as any).code || '', name: (p as any).name || (p as any).code || '', description: (p as any).description || '' }
      );
    }

    // 2. Parents: Roles containing or granting this role
    const parents: Array<{ name: string; type: string }> = [];
    const parentSet = new Set<string>();
    items.forEach(item => {
      if (item.childRole.toLowerCase() === canonicalLower && item.parentRole.toLowerCase() !== canonicalLower) {
        if (!parentSet.has(item.parentRole)) {
          parentSet.add(item.parentRole);
          parents.push({ name: item.parentRole, type: item.parentRoleType });
        }
      }
    });

    // 3. Direct Child Inherited Roles:
    // Show only direct child roles (direct duty inheritances) belonging to this role.
    const directChildren: RoleHierarchyTreeNode[] = [];
    const childNames = new Set<string>();

    items.forEach(item => {
      // Condition 1: item.parentRole is canonicalName -> item.childRole is a direct child role
      if (item.parentRole.toLowerCase() === canonicalLower) {
        const cName = item.childRole;
        const cKey = cName.toLowerCase();
        if (cKey !== canonicalLower && !childNames.has(cKey)) {
          childNames.add(cKey);

          let privs: Array<{ code: string; name: string; description?: string }> = item.privileges && item.privileges.length > 0
            ? item.privileges
            : [];
          if (privs.length === 0) {
            const privResult = rolePrivilegeCatalogService.getPrivilegesByRole(cName);
            privs = (privResult?.privileges || []).map(p => typeof p === 'string' ? { code: p, name: p } : { code: (p as any).code || '', name: (p as any).name || '' });
          }

          directChildren.push({
            name: cName,
            code: item.roleCode || `ORA_${cName.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`,
            type: item.childRoleType || 'DUTY',
            category: item.category || 'Duty',
            relationship: item.relationshipType || `${item.parentRoleType} grants ${item.childRoleType}`,
            privileges: privs,
            children: [] // Direct child roles only
          });
        }
      }
      // Condition 2: item.childRole is canonicalName and item.parentRole is DUTY
      // (In Oracle BIP, a Job Role inherits its direct Duty roles via item.parentRole)
      else if (item.childRole.toLowerCase() === canonicalLower && item.parentRoleType === 'DUTY') {
        const dName = item.parentRole;
        const dKey = dName.toLowerCase();
        if (dKey !== canonicalLower && !childNames.has(dKey)) {
          childNames.add(dKey);

          let privs: Array<{ code: string; name: string; description?: string }> = item.privileges && item.privileges.length > 0
            ? item.privileges
            : [];
          if (privs.length === 0) {
            const privResult = rolePrivilegeCatalogService.getPrivilegesByRole(dName);
            privs = (privResult?.privileges || []).map(p => typeof p === 'string' ? { code: p, name: p } : { code: (p as any).code || '', name: (p as any).name || '' });
          }

          directChildren.push({
            name: dName,
            code: `ORA_${dName.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`,
            type: item.parentRoleType || 'DUTY',
            category: 'Duty',
            relationship: item.relationshipType || `${item.parentRoleType} granted to ${item.childRoleType}`,
            privileges: privs,
            children: [] // Direct child roles only
          });
        }
      }
    });

    const childrenTree = directChildren;
    const category = directMatch?.category || (directMatch?.childRoleType === 'JOB' ? 'Job' : (parents.length > 0 ? 'Duty' : 'Job'));

    return {
      roleName: canonicalName,
      roleCode,
      category,
      parents,
      childrenTree,
      privileges: rootPrivs,
      totalDescendants: childrenTree.length,
    };
  }

  private completePrivilegeCountCache = new Map<string, { data: any; ts: number }>();
  private readonly completePrivilegeCountTtl = 10 * 60 * 1000;

  private loadPersistentPrivilegeCountCache(): Record<string, any> {
    try {
      if (fs.existsSync(ROLE_PRIVILEGE_COUNT_CACHE_PATH)) {
        const raw = fs.readFileSync(ROLE_PRIVILEGE_COUNT_CACHE_PATH, 'utf8');
        return JSON.parse(raw);
      }
    } catch (err) {
      console.warn('[RoleHierarchyService] Error reading persistent privilege count cache:', (err as Error).message);
    }
    return {};
  }

  private saveToPersistentPrivilegeCountCache(roleCode: string, data: any) {
    try {
      const existing = this.loadPersistentPrivilegeCountCache();
      existing[roleCode.toLowerCase()] = {
        ...data,
        cachedAt: new Date().toISOString()
      };
      fs.writeFileSync(ROLE_PRIVILEGE_COUNT_CACHE_PATH, JSON.stringify(existing, null, 2), 'utf8');
    } catch (err) {
      console.warn('[RoleHierarchyService] Error saving persistent privilege count cache:', (err as Error).message);
    }
  }

  public async getCompletePrivilegeCount(roleCode: string, forceRefresh = false): Promise<any> {
    const code = String(roleCode || '').trim();
    if (!code) return { success: false, error: 'Role code is required.' };
    const cacheKey = code.toLowerCase();

    // Primary source: PostgreSQL oracle_role_privilege_summary
    if (!forceRefresh) {
      const dbDetail = await rolePrivilegeSummaryService.getRoleDetailFromDb(code);
      if (dbDetail) {
        this.completePrivilegeCountCache.set(cacheKey, { data: dbDetail, ts: Date.now() });
        return { ...dbDetail, cached: true };
      }
    }

    // In-memory cache
    const cached = this.completePrivilegeCountCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.ts < this.completePrivilegeCountTtl) {
      return { ...cached.data, cached: true };
    }

    // Persistent disk cache check
    if (!forceRefresh) {
      const diskCache = this.loadPersistentPrivilegeCountCache();
      if (diskCache[cacheKey]) {
        this.completePrivilegeCountCache.set(cacheKey, { data: diskCache[cacheKey], ts: Date.now() });
        return { ...diskCache[cacheKey], cached: true };
      }
    }

    try {
      const result = await this.bipClient.runCompletePrivilegeCountReport(code);
      if (result && result.success && Array.isArray(result.details) && result.details.length > 0) {
        if (!result.roleName || result.roleName.trim().toLowerCase() === code.toLowerCase()) {
          const resolvedName = await this.lookupRoleDisplayName(code);
          if (resolvedName) result.roleName = resolvedName;
        }
        this.completePrivilegeCountCache.set(cacheKey, { data: result, ts: Date.now() });
        this.saveToPersistentPrivilegeCountCache(cacheKey, result);
        rolePrivilegeSummaryService.upsertRoleDetail(result).catch(() => { });
        return { ...result, cached: false };
      }
    } catch (err: any) {
      console.warn(`[RoleHierarchyService] Live BIP privilege count fetch notice for ${code}:`, err.message);
    }

    if (cached) return { ...cached.data, cached: true, stale: true };
    const diskCache = this.loadPersistentPrivilegeCountCache();
    if (diskCache[cacheKey]) return { ...diskCache[cacheKey], cached: true, stale: true };

    // Robust Database / In-Memory Fallback: Extract privileges from oracle_raw_role_hierarchy
    // (Do not persist fallback counts to disk cache so they cannot mask authoritative BIP summary data.)
    const dbFallback = await this.getPrivilegeDetailFromDbOrMemory(code);
    if (dbFallback && dbFallback.success) {
      this.completePrivilegeCountCache.set(cacheKey, { data: dbFallback, ts: Date.now() });
      return { ...dbFallback, cached: false };
    }

    const fallbackName = await this.lookupRoleDisplayName(code);
    return {
      success: true,
      roleCode: code,
      roleName: fallbackName || code,
      directCount: 0,
      indirectCount: 0,
      totalCount: 0,
      details: []
    };
  }

  private async lookupRoleDisplayName(roleCode: string): Promise<string | null> {
    const clean = String(roleCode || '').trim().toLowerCase();
    if (!clean) return null;
    try {
      const res = await query<{ role_name: string | null }>(
        `SELECT role_name FROM oracle_raw_roles WHERE LOWER(role_code) = $1 AND role_name IS NOT NULL AND TRIM(role_name) <> '' LIMIT 1`,
        [clean]
      );
      const name = res.rows[0]?.role_name?.trim();
      if (name && name.toLowerCase() !== clean) return name;
    } catch (_) { }
    try {
      const res = await query<{ role_name: string | null }>(
        `SELECT role_name FROM oracle_role_privilege_summary WHERE LOWER(role_code) = $1 AND role_name IS NOT NULL AND TRIM(role_name) <> '' LIMIT 1`,
        [clean]
      );
      const name = res.rows[0]?.role_name?.trim();
      if (name && name.toLowerCase() !== clean) return name;
    } catch (_) { }
    return null;
  }

  private async getPrivilegeDetailFromDbOrMemory(roleCode: string): Promise<any> {
    const code = String(roleCode || '').trim();
    if (!code) return null;
    const lower = code.toLowerCase();

    // 1. Try PostgreSQL database query with JSON extraction
    try {
      const res = await query<{
        priv_code: string;
        priv_name: string;
        parent_role_name: string;
        child_role_name: string;
        role_code: string;
        relationship_type: string | null;
      }>(`
        SELECT DISTINCT
          COALESCE(p->>'code', p->>'name') as priv_code,
          COALESCE(p->>'name', p->>'code') as priv_name,
          parent_role_name,
          child_role_name,
          role_code,
          relationship_type
        FROM oracle_raw_role_hierarchy,
        jsonb_array_elements(COALESCE(raw_record->'privileges', '[]'::jsonb)) as p
        WHERE LOWER(role_code) = $1 OR LOWER(child_role_name) = $1 OR LOWER(parent_role_name) = $1
      `, [lower]);

      if (res.rows && res.rows.length > 0) {
        const seen = new Set<string>();
        const details: Array<{ type: string; privilegeCode: string; privilegeName: string; sourceRoles: string }> = [];
        let roleName = '';

        for (const r of res.rows) {
          const privCode = String(r.priv_code || '').trim();
          if (!privCode || seen.has(privCode.toLowerCase())) continue;
          seen.add(privCode.toLowerCase());
          if (!roleName && r.child_role_name) roleName = r.child_role_name;

          const isDirect = r.parent_role_name === r.child_role_name || (r.relationship_type && r.relationship_type.toUpperCase().includes('DIRECT'));
          details.push({
            type: isDirect ? 'DIRECT' : 'INDIRECT',
            privilegeCode: privCode,
            privilegeName: String(r.priv_name || privCode).trim(),
            sourceRoles: r.parent_role_name || code
          });
        }

        const directCount = details.filter(d => d.type === 'DIRECT').length;
        const indirectCount = details.filter(d => d.type === 'INDIRECT').length;
        if (!roleName || roleName.trim().toLowerCase() === lower) {
          roleName = (await this.lookupRoleDisplayName(code)) || roleName;
        }

        return {
          success: true,
          roleCode: code,
          roleName: roleName || code,
          directCount,
          indirectCount,
          totalCount: details.length,
          details,
          dataSource: 'PostgreSQL Database'
        };
      }
    } catch (dbErr: any) {
      console.warn('[RoleHierarchyService] DB fallback lookup error:', dbErr.message);
    }

    // 2. Try in-memory cache
    if (this.memoryCache && this.memoryCache.length > 0) {
      const matches = this.memoryCache.filter(m =>
        String(m.roleCode || '').toLowerCase() === lower ||
        String(m.childRole || '').toLowerCase() === lower ||
        String(m.parentRole || '').toLowerCase() === lower
      );
      if (matches.length > 0) {
        const seen = new Set<string>();
        const details: Array<{ type: string; privilegeCode: string; privilegeName: string; sourceRoles: string }> = [];
        let roleName = matches[0].roleName || matches[0].childRole || code;

        for (const m of matches) {
          if (Array.isArray(m.privileges)) {
            for (const p of m.privileges) {
              const privCode = typeof p === 'string' ? p : (p.code || p.name);
              if (!privCode || seen.has(privCode.toLowerCase())) continue;
              seen.add(privCode.toLowerCase());
              const isDirect = m.parentRole === m.childRole || (m.relationshipType && m.relationshipType.toUpperCase().includes('DIRECT'));
              details.push({
                type: isDirect ? 'DIRECT' : 'INDIRECT',
                privilegeCode: privCode,
                privilegeName: typeof p === 'object' ? (p.name || privCode) : privCode,
                sourceRoles: m.parentRole || code
              });
            }
          }
        }

        if (details.length > 0) {
          const directCount = details.filter(d => d.type === 'DIRECT').length;
          const indirectCount = details.filter(d => d.type === 'INDIRECT').length;
          return {
            success: true,
            roleCode: code,
            roleName,
            directCount,
            indirectCount,
            totalCount: details.length,
            details,
            dataSource: 'Memory Cache'
          };
        }
      }
    }

    return null;
  }

  public async getRolePrivilegeSummary(forceRefresh = false): Promise<{
    success: boolean;
    dataSource: string;
    items: RolePrivilegeSummaryItem[];
    totalCount: number;
    lastSyncedAt: string | null;
  }> {
    if (forceRefresh) {
      await Promise.all([
        rolePrivilegeSummaryService.syncFromBip(),
        inheritedRoleHierarchyService.syncFromBip(),
      ]);
    }

    // Primary source: PostgreSQL oracle_role_privilege_summary (populated by bulk Privilege Count Check XML sync)
    const dbSummary = await rolePrivilegeSummaryService.getSummaryFromDb();
    if (dbSummary && dbSummary.items.length > 0) {
      return {
        success: true,
        dataSource: 'PostgreSQL Database (BIP Privilege Count)',
        items: dbSummary.items,
        totalCount: dbSummary.items.length,
        lastSyncedAt: dbSummary.lastSyncedAt,
      };
    }

    if (forceRefresh) {
      await this.ensureLoadedFromDb(true);
    } else if (!this.dbLoaded) {
      if (this.memoryCache && this.memoryCache.length > 0) {
        if (!this.dbLoadPromise) {
          this.ensureLoadedFromDb(false).catch(() => { });
        }
      } else {
        await this.ensureLoadedFromDb(false);
      }
    }

    const allItems = this.memoryCache || [];
    const persistentCounts = this.loadPersistentPrivilegeCountCache();
    const roleMap = new Map<string, RolePrivilegeSummaryItem>();

    // 1. Process all hierarchy items
    for (const it of allItems) {
      const code = String(it.roleCode || '').trim();
      if (!code) continue;
      const lower = code.toLowerCase();
      if (!roleMap.has(lower)) {
        const cached = persistentCounts[lower] || this.completePrivilegeCountCache.get(lower)?.data;
        if (cached && typeof cached.directCount === 'number') {
          roleMap.set(lower, {
            roleCode: cached.roleCode || code,
            roleName: cached.roleName || it.roleName || code,
            directCount: cached.directCount ?? 0,
            indirectCount: cached.indirectCount ?? 0,
            totalCount: cached.totalCount ?? 0,
          });
        } else {
          const privCount = Array.isArray(it.privileges) ? it.privileges.length : (it.privilegeCount || 0);
          roleMap.set(lower, {
            roleCode: code,
            roleName: it.roleName || code,
            directCount: 0,
            indirectCount: privCount,
            totalCount: privCount,
          });
        }
      }
    }

    // 2. Ensure any roles in persistentCounts (e.g. AAA_AP_ACCOUNTS_PAYABLE_INVOICE_Copy) are merged/updated
    for (const [lower, cached] of Object.entries(persistentCounts)) {
      if (!roleMap.has(lower)) {
        roleMap.set(lower, {
          roleCode: cached.roleCode || lower,
          roleName: cached.roleName || cached.roleCode || lower,
          directCount: cached.directCount ?? 0,
          indirectCount: cached.indirectCount ?? 0,
          totalCount: cached.totalCount ?? 0,
        });
      } else {
        const item = roleMap.get(lower)!;
        item.directCount = cached.directCount ?? item.directCount;
        item.indirectCount = cached.indirectCount ?? item.indirectCount;
        item.totalCount = cached.totalCount ?? item.totalCount;
        if (cached.roleName) item.roleName = cached.roleName;
      }
    }

    const items = Array.from(roleMap.values());
    // Sort with primary customized roles first (e.g. AAA_*), then alphabetically
    items.sort((a, b) => {
      const aIsCustom = a.roleCode.startsWith('AAA_');
      const bIsCustom = b.roleCode.startsWith('AAA_');
      if (aIsCustom && !bIsCustom) return -1;
      if (!aIsCustom && bIsCustom) return 1;
      return a.roleName.localeCompare(b.roleName);
    });

    return {
      success: true,
      dataSource: 'Oracle Fusion (BIP)',
      items,
      totalCount: items.length,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  private async hasDbRecords(): Promise<boolean> {
    try {
      const res = await query('SELECT 1 FROM oracle_raw_role_hierarchy LIMIT 1');
      return (res.rowCount || 0) > 0;
    } catch {
      return false;
    }
  }

  public async seedDatabaseIfEmpty(items: RoleHierarchyItem[]): Promise<void> {
    try {
      const hasRecords = await this.hasDbRecords();
      if (hasRecords || !items || items.length === 0) return;

      const host = this.getHost();
      console.log(`[RoleHierarchyService] Database table oracle_raw_role_hierarchy is empty. Auto-seeding ${items.length} records...`);

      // Ensure table exists
      await query(`
        CREATE TABLE IF NOT EXISTS oracle_raw_role_hierarchy (
          id SERIAL PRIMARY KEY,
          environment_host VARCHAR(255) NOT NULL,
          parent_role_name VARCHAR(500) NOT NULL,
          parent_role_type VARCHAR(100),
          child_role_name VARCHAR(500) NOT NULL,
          child_role_type VARCHAR(100),
          role_code VARCHAR(255),
          category VARCHAR(100),
          relationship_type VARCHAR(255),
          raw_record JSONB,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
          last_synced_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
          CONSTRAINT uq_raw_hierarchy_env_parent_child UNIQUE (environment_host, parent_role_name, child_role_name)
        );
      `);

      const batchSize = 100;
      for (let i = 0; i < items.length; i += batchSize) {
        const batch = items.slice(i, i + batchSize);
        const valueClauses: string[] = [];
        const values: any[] = [];
        let pIndex = 1;

        for (const item of batch) {
          const write = await encryptRawField(
            'oracle_raw_role_hierarchy',
            { parent_role_name: item.parentRole, child_role_name: item.childRole },
            item,
            host
          );
          valueClauses.push(
            `($${pIndex}, $${pIndex + 1}, $${pIndex + 2}, $${pIndex + 3}, $${pIndex + 4}, $${pIndex + 5}, $${pIndex + 6}, $${pIndex + 7}::jsonb, $${pIndex + 8}, $${pIndex + 9}, $${pIndex + 10}, $${pIndex + 11})`
          );
          values.push(
            host,
            item.parentRole,
            item.parentRoleType,
            item.childRole,
            item.childRoleType,
            item.roleCode,
            item.category,
            typeof write.rawValue === 'string' ? write.rawValue : JSON.stringify(write.rawValue),
            ...trackingColumns(write)
          );
          pIndex += 12;
        }

        const sql = `
          INSERT INTO oracle_raw_role_hierarchy 
            (environment_host, parent_role_name, parent_role_type, child_role_name, child_role_type, role_code, category, raw_record, is_encrypted, encryption_format_version, encryption_key_id, encrypted_at)
          VALUES ${valueClauses.join(', ')}
          ON CONFLICT (environment_host, parent_role_name, child_role_name) DO NOTHING;
        `;
        await query(sql, values);
      }
      console.log(`[RoleHierarchyService] Successfully auto-seeded ${items.length} records into oracle_raw_role_hierarchy.`);
    } catch (err) {
      console.warn('[RoleHierarchyService] Auto-seed DB failed (continuing with in-memory seed):', (err as Error).message);
    }
  }
}

export const roleHierarchyService = new RoleHierarchyService();
