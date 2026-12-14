import fs from 'fs';
import path from 'path';
import { query } from '../db.js';
import { config } from '../config.js';
import { encryptRawField, trackingColumns } from '../security/encryptedRecordWriter.js';
import { decryptRawRows, decryptSingleRawField } from '../security/decryptedRecordReader.js';
import { isAppIdAccount } from './userAccessReportService.js';

export interface RawRoleRecord {
  environment_host: string;
  role_code: string;
  role_name: string | null;
  category: string | null;
  is_custom: boolean;
  member_count: number;
  raw_role: any;
  last_synced_at: string;
  created_at: string;
  updated_at: string;
}

export interface RawUserRecord {
  environment_host: string;
  username: string;
  display_name: string | null;
  email: string | null;
  is_active: boolean;
  user_category: string | null;
  raw_user: any;
  last_synced_at: string;
  created_at: string;
  updated_at: string;
}

export class UserRoleRawDbService {
  private metadataColumnsEnsured = false;

  private async ensureMetadataColumns(): Promise<void> {
    if (this.metadataColumnsEnsured) return;
    await query(`ALTER TABLE oracle_raw_users ADD COLUMN IF NOT EXISTS assigned_roles_count INT DEFAULT 0`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_users ADD COLUMN IF NOT EXISTS role_names_text TEXT DEFAULT ''`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_roles ADD COLUMN IF NOT EXISTS module VARCHAR(100)`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_roles ADD COLUMN IF NOT EXISTS description TEXT`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_roles ADD COLUMN IF NOT EXISTS is_encrypted BOOLEAN NOT NULL DEFAULT FALSE`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_roles ADD COLUMN IF NOT EXISTS encryption_format_version INTEGER DEFAULT NULL`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_roles ADD COLUMN IF NOT EXISTS encryption_key_id VARCHAR(128) DEFAULT NULL`, []).catch(() => {});
    await query(`ALTER TABLE oracle_raw_roles ADD COLUMN IF NOT EXISTS encrypted_at TIMESTAMPTZ DEFAULT NULL`, []).catch(() => {});
    await query(`CREATE INDEX IF NOT EXISTS ix_oracle_raw_roles_module ON oracle_raw_roles (module)`, []).catch(() => {});
    // VYR-036 gap: the queryable-metadata INSERT references business_unit but
    // no migration or ensure ever created the column — added here.
    await query(`ALTER TABLE oracle_raw_users ADD COLUMN IF NOT EXISTS business_unit TEXT DEFAULT ''`, []).catch(() => {});
    this.metadataColumnsEnsured = true;
  }

  /**
   * Normalizes the host string for environment isolation (e.g. eiiv-dev14.fa.us6.oraclecloud.com)
   */
  public getHost(): string {
    const rawUrl = (process.env.FUSION_HOST || config.oracle.baseUrl || 'eiiv-dev14.fa.us6.oraclecloud.com').trim().toLowerCase();
    try {
      if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
        return new URL(rawUrl).host;
      }
    } catch (_) {}
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '') || 'eiiv-dev14.fa.us6.oraclecloud.com';
  }

  // =============================================================
  // Roles Operations (oracle_raw_roles)
  // =============================================================

  /**
   * Saves a single raw role JSON into oracle_raw_roles
   */
  public async saveRawRole(role: any): Promise<void> {
    await this.ensureMetadataColumns();
    const host = this.getHost();
    const roleCode = String(role.roleCode || role.code || role.id || '').trim();
    if (!roleCode) return;

    const roleName = role.displayName || role.roleName || role.name || roleCode;
    const category = role.category || null;
    const module = role.module || null;
    const description = role.description || null;
    const isCustom = Boolean(role.isCustom || roleCode.startsWith('CUSTOM_') || roleCode.startsWith('CLAAPS_'));
    const memberCount = typeof role.memberCount === 'number' ? role.memberCount : (Array.isArray(role.members) ? role.members.length : 0);

    const write = await encryptRawField('oracle_raw_roles', { role_code: roleCode }, role, host);

    const sql = `
      INSERT INTO oracle_raw_roles (
        environment_host,
        role_code,
        role_name,
        category,
        module,
        description,
        is_custom,
        member_count,
        raw_role,
        is_encrypted,
        encryption_format_version,
        encryption_key_id,
        encrypted_at,
        last_synced_at,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
      ON CONFLICT (environment_host, role_code) DO UPDATE SET
        role_name = EXCLUDED.role_name,
        category = EXCLUDED.category,
        module = EXCLUDED.module,
        description = EXCLUDED.description,
        is_custom = EXCLUDED.is_custom,
        member_count = EXCLUDED.member_count,
        raw_role = EXCLUDED.raw_role,
        is_encrypted = EXCLUDED.is_encrypted,
        encryption_format_version = EXCLUDED.encryption_format_version,
        encryption_key_id = EXCLUDED.encryption_key_id,
        encrypted_at = EXCLUDED.encrypted_at,
        last_synced_at = NOW(),
        updated_at = NOW();
    `;

    await query(sql, [host, roleCode, roleName, category, module, description, isCustom, memberCount, write.rawValue, ...trackingColumns(write)]);
  }

  /**
   * Batch upserts multiple raw roles in chunks for maximum performance
   */
  public async saveRawRolesBatch(roles: any[]): Promise<number> {
    if (!Array.isArray(roles) || roles.length === 0) return 0;
    await this.ensureMetadataColumns();
    const host = this.getHost();
    const chunkSize = 200;
    let savedCount = 0;

    for (let i = 0; i < roles.length; i += chunkSize) {
      const chunk = roles.slice(i, i + chunkSize);
      const values: any[] = [];
      const valueClauses: string[] = [];
      const pending: Array<() => Promise<void>> = [];

      chunk.forEach((role, idx) => {
        const roleCode = String(role.roleCode || role.code || role.id || '').trim();
        if (!roleCode) return;

        const roleName = role.displayName || role.roleName || role.name || roleCode;
        const category = role.category || null;
        const module = role.module || null;
        const description = role.description || null;
        const isCustom = Boolean(role.isCustom || roleCode.startsWith('CUSTOM_') || roleCode.startsWith('CLAAPS_'));
        const memberCount = typeof role.memberCount === 'number' ? role.memberCount : (Array.isArray(role.members) ? role.members.length : 0);

        // Encrypted sync writes are awaited sequentially below (forEach body stays sync).
        pending.push(async () => {
          const write = await encryptRawField('oracle_raw_roles', { role_code: roleCode }, role, host);
          const baseIndex = values.length + 1;
          valueClauses.push(
            `($${baseIndex}, $${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4}, $${baseIndex + 5}, $${baseIndex + 6}, $${baseIndex + 7}, $${baseIndex + 8}, $${baseIndex + 9}, $${baseIndex + 10}, $${baseIndex + 11}, $${baseIndex + 12}, NOW(), NOW())`
          );
          values.push(host, roleCode, roleName, category, module, description, isCustom, memberCount, write.rawValue, ...trackingColumns(write));
        });
      });

      for (const task of pending) await task();

      if (valueClauses.length === 0) continue;

      const sql = `
        INSERT INTO oracle_raw_roles (
          environment_host,
          role_code,
          role_name,
          category,
          module,
          description,
          is_custom,
          member_count,
          raw_role,
          is_encrypted,
          encryption_format_version,
          encryption_key_id,
          encrypted_at,
          last_synced_at,
          updated_at
        ) VALUES ${valueClauses.join(', ')}
        ON CONFLICT (environment_host, role_code) DO UPDATE SET
          role_name = EXCLUDED.role_name,
          category = EXCLUDED.category,
          module = EXCLUDED.module,
          description = EXCLUDED.description,
          is_custom = EXCLUDED.is_custom,
          member_count = EXCLUDED.member_count,
          raw_role = EXCLUDED.raw_role,
          is_encrypted = EXCLUDED.is_encrypted,
          encryption_format_version = EXCLUDED.encryption_format_version,
          encryption_key_id = EXCLUDED.encryption_key_id,
          encrypted_at = EXCLUDED.encrypted_at,
          last_synced_at = NOW(),
          updated_at = NOW();
      `;

      await query(sql, values);
      savedCount += chunk.length;
    }

    return savedCount;
  }

  /**
   * Retrieves raw roles from oracle_raw_roles with optional category, module, and search filters
   */
  public async getRawRoles(options: {
    category?: string;
    module?: string;
    filterText?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ roles: any[]; totalCount: number }> {
    await this.ensureMetadataColumns();
    const host = this.getHost();
    const conditions: string[] = ['(environment_host = $1 OR environment_host = \'eiiv-dev14.fa.us6.oraclecloud.com\')'];
    const params: any[] = [host];

    if (options.category && options.category.toUpperCase() !== 'ALL') {
      const catNorm = options.category.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (
        catNorm === 'UNASSIGNED' ||
        catNorm.includes('WITHOUT_USERS') ||
        catNorm.includes('NO_USERS') ||
        catNorm.includes('ZERO_USERS')
      ) {
        conditions.push(`(member_count = 0 OR member_count IS NULL)`);
      } else {
        // Case-insensitive, and accept forms like 'ABSTRACT', 'Abstract Roles' or 'DUTY_ROLES'.
        const catValue = options.category.trim().replace(/[\s_-]*roles?$/i, '');
        params.push(catValue);
        conditions.push(`LOWER(category) = LOWER($${params.length})`);
      }
    }

    if (options.module && options.module.toUpperCase() !== 'ALL') {
      params.push(options.module);
      conditions.push(`(LOWER(module) = LOWER($${params.length}) OR LOWER(raw_role->>'module') = LOWER($${params.length}))`);
    }

    if (options.filterText) {
      params.push(`%${options.filterText}%`);
      conditions.push(`(role_code ILIKE $${params.length} OR role_name ILIKE $${params.length} OR module ILIKE $${params.length} OR description ILIKE $${params.length} OR raw_role->>'description' ILIKE $${params.length})`);
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await query<{ count: string }>(
      `SELECT count(*) as count FROM oracle_raw_roles WHERE ${whereClause}`,
      params
    );
    const totalCount = parseInt(countRes.rows[0]?.count || '0', 10);

    let querySql = `SELECT raw_role, member_count, is_encrypted, role_code, module, description FROM oracle_raw_roles WHERE ${whereClause} ORDER BY role_name ASC`;
    if (options.limit) {
      params.push(options.limit);
      querySql += ` LIMIT $${params.length}`;
    }
    if (options.offset) {
      params.push(options.offset);
      querySql += ` OFFSET $${params.length}`;
    }

    const dataRes = await query<{ raw_role: any; member_count: number; is_encrypted: boolean; role_code: string; module?: string; description?: string }>(querySql, params);
    const decryptedRows = await decryptRawRows('oracle_raw_roles', 'raw_role', dataRes.rows, host);
    const roles = decryptedRows.map(r => {
      const raw = r.raw_role || {};
      const count = Array.isArray(raw.members) ? raw.members.length : (typeof r.member_count === 'number' ? r.member_count : 0);
      return {
        ...raw,
        module: raw.module || r.module || 'Common',
        description: raw.description || r.description || '',
        assignedMembers: count,
        userCount: count,
        memberCount: count,
      };
    });

    return { roles, totalCount };
  }

  /**
   * Deletes synthetic hierarchy-derived duty roles from oracle_raw_roles
   */
  public async deleteHierarchyDutyRoles(): Promise<number> {
    await this.ensureMetadataColumns();
    const host = this.getHost();
    const res = await query(
      `DELETE FROM oracle_raw_roles
       WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
         AND (raw_role->>'id' LIKE 'DUTY_%' OR description LIKE '%through role hierarchy%')`,
      [host]
    );
    const deleted = res.rowCount || 0;
    if (deleted > 0) {
      console.log(`[UserRoleRawDbService] Pruned ${deleted} synthetic hierarchy duty roles from PostgreSQL oracle_raw_roles.`);
    }
    return deleted;
  }

  /**
   * Deletes roles belonging to MODULE = 'Other' from oracle_raw_roles
   */
  public async deleteOtherModuleRoles(): Promise<number> {
    await this.ensureMetadataColumns();
    const host = this.getHost();
    const res = await query(
      `DELETE FROM oracle_raw_roles
       WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
         AND LOWER(TRIM(COALESCE(module, ''))) = 'other'`,
      [host]
    );
    const deleted = res.rowCount || 0;
    if (deleted > 0) {
      console.log(`[UserRoleRawDbService] Pruned ${deleted} MODULE='Other' roles from PostgreSQL oracle_raw_roles.`);
    }
    return deleted;
  }

  /**
   * Loads and seeds authoritative roles from oracle_roles_cache.json into oracle_raw_roles if table is empty
   */
  public async seedRolesFromCacheIfEmpty(): Promise<number> {
    try {
      await this.deleteHierarchyDutyRoles();
      await this.deleteOtherModuleRoles();
      const host = this.getHost();
      const existing = await query<{ count: string }>(
        `SELECT count(*) as count FROM oracle_raw_roles WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`,
        [host]
      );
      const count = parseInt(existing.rows[0]?.count || '0', 10);
      if (count > 0) {
        return count; // Already populated
      }

      const cacheFile = path.resolve(process.cwd(), 'oracle_roles_cache.json');
      if (fs.existsSync(cacheFile)) {
        const raw = fs.readFileSync(cacheFile, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.roles) && parsed.roles.length > 0) {
          const cleanRoles = parsed.roles.filter(
            (r: any) => !r.id?.startsWith('DUTY_') && !(r.description && r.description.includes('through role hierarchy'))
          );
          console.log(`[UserRoleRawDbService] Seeding ${cleanRoles.length} roles from cache into oracle_raw_roles...`);
          const saved = await this.saveRawRolesBatch(cleanRoles);
          console.log(`[UserRoleRawDbService] Successfully seeded ${saved} raw roles in PostgreSQL.`);
          return saved;
        }
      }
    } catch (err: any) {
      console.warn('[UserRoleRawDbService] Seeding roles failed:', err.message);
    }
    return 0;
  }

  // =============================================================
  // Users Operations (oracle_raw_users)
  // =============================================================

  /**
   * Saves a single raw user JSON into oracle_raw_users
   */
  public async saveRawUser(user: any): Promise<void> {
    const host = this.getHost();
    const username = String(user.userName || user.username || user.id || '').trim();
    if (!username || isAppIdAccount(username, user.userCategory)) return;

    const displayName = user.displayName || `${user.name?.givenName || user.firstName || ''} ${user.name?.familyName || user.lastName || ''}`.trim() || username;
    const email = user.email || (Array.isArray(user.emails) ? user.emails[0]?.value : null);
    const isActive = typeof user.active === 'boolean' ? user.active : true;
    const userCategory = user.userCategory || null;

    const write = await encryptRawField('oracle_raw_users', { username }, user, host);

    const sql = `
      INSERT INTO oracle_raw_users (
        environment_host,
        username,
        display_name,
        email,
        is_active,
        user_category,
        raw_user,
        is_encrypted,
        encryption_format_version,
        encryption_key_id,
        encrypted_at,
        last_synced_at,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
      ON CONFLICT (environment_host, username) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        email = EXCLUDED.email,
        is_active = EXCLUDED.is_active,
        user_category = EXCLUDED.user_category,
        raw_user = EXCLUDED.raw_user,
        is_encrypted = EXCLUDED.is_encrypted,
        encryption_format_version = EXCLUDED.encryption_format_version,
        encryption_key_id = EXCLUDED.encryption_key_id,
        encrypted_at = EXCLUDED.encrypted_at,
        last_synced_at = NOW(),
        updated_at = NOW();
    `;

    await query(sql, [host, username, displayName, email, isActive, userCategory, write.rawValue, ...trackingColumns(write)]);
  }

  /**
   * Batch upserts multiple raw users into oracle_raw_users
   */
  public async saveRawUsersBatch(users: any[]): Promise<number> {
    if (!Array.isArray(users) || users.length === 0) return 0;
    await this.ensureMetadataColumns();
    const host = this.getHost();
    const chunkSize = 50;
    let savedCount = 0;

    for (let i = 0; i < users.length; i += chunkSize) {
      const chunk = users.slice(i, i + chunkSize);
      const values: any[] = [];
      const valueClauses: string[] = [];
      const pending: Array<() => Promise<void>> = [];

      chunk.forEach((user) => {
        const username = String(user.userName || user.username || user.id || '').trim();
        if (!username || isAppIdAccount(username, user.userCategory)) return;

        const normalizedUser = (!Array.isArray(user.assignedRoles) && Array.isArray(user.roles))
          ? {
              ...user,
              email: user.email || (Array.isArray(user.emails) ? user.emails[0]?.value : ''),
              assignedRoles: user.roles.map((r: any) => ({
                roleCode: r.value || r.roleCode || r.name || 'UNKNOWN',
                roleName: r.displayName || r.roleName || r.value || 'Unknown Role',
                category: r.category || 'Job',
                isCustom: Boolean(String(r.value || '').startsWith('CUSTOM_') || String(r.value || '').startsWith('CLAAPS_'))
              }))
            }
          : user;

        const displayName = normalizedUser.displayName || `${normalizedUser.name?.givenName || normalizedUser.firstName || ''} ${normalizedUser.name?.familyName || normalizedUser.lastName || ''}`.trim() || username;
        const email = normalizedUser.email || (Array.isArray(normalizedUser.emails) ? normalizedUser.emails[0]?.value : null);
        const isActive = typeof normalizedUser.active === 'boolean' ? normalizedUser.active : true;
        const userCategory = normalizedUser.userCategory || null;

        const roles = Array.isArray(normalizedUser.assignedRoles) ? normalizedUser.assignedRoles : [];
        const assignedRolesCount = roles.length;
        const roleNamesText = roles.map((r: any) => r.roleName || r.roleCode || '').join('|');
        const businessUnit = normalizedUser.businessUnit || null;

        pending.push(async () => {
          const write = await encryptRawField('oracle_raw_users', { username }, normalizedUser, host);
          const baseIndex = values.length + 1;
          valueClauses.push(
            `($${baseIndex}, $${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4}, $${baseIndex + 5}, $${baseIndex + 6}, $${baseIndex + 7}, $${baseIndex + 8}, $${baseIndex + 9}, $${baseIndex + 10}, $${baseIndex + 11}, $${baseIndex + 12}, $${baseIndex + 13}, NOW(), NOW())`
          );
          values.push(host, username, displayName, email, isActive, userCategory, write.rawValue, ...trackingColumns(write), assignedRolesCount, roleNamesText, businessUnit);
        });
      });

      for (const task of pending) await task();

      if (valueClauses.length === 0) continue;

      const sql = `
        INSERT INTO oracle_raw_users (
          environment_host,
          username,
          display_name,
          email,
          is_active,
          user_category,
          raw_user,
          is_encrypted,
          encryption_format_version,
          encryption_key_id,
          encrypted_at,
          assigned_roles_count,
          role_names_text,
          business_unit,
          last_synced_at,
          updated_at
        ) VALUES ${valueClauses.join(', ')}
        ON CONFLICT (environment_host, username) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          email = EXCLUDED.email,
          is_active = EXCLUDED.is_active,
          user_category = EXCLUDED.user_category,
          raw_user = EXCLUDED.raw_user,
          is_encrypted = EXCLUDED.is_encrypted,
          encryption_format_version = EXCLUDED.encryption_format_version,
          encryption_key_id = EXCLUDED.encryption_key_id,
          encrypted_at = EXCLUDED.encrypted_at,
          assigned_roles_count = EXCLUDED.assigned_roles_count,
          role_names_text = EXCLUDED.role_names_text,
          business_unit = EXCLUDED.business_unit,
          last_synced_at = NOW(),
          updated_at = NOW();
      `;

      await query(sql, values);
      savedCount += chunk.length;
    }

    return savedCount;
  }

  /**
   * Retrieves raw users from oracle_raw_users with optional filters and pagination.
   * Leverages PostgreSQL indexed JSON queries for instantaneous (<5ms) sub-metric resolution.
   */
  public async getRawUsers(options: {
    filterText?: string;
    filterType?: string;
    roleCategory?: string;
    businessUnit?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ users: any[]; totalCount: number }> {
    const host = this.getHost();
    const conditions: string[] = [
      '(environment_host = $1 OR environment_host = \'eiiv-dev14.fa.us6.oraclecloud.com\')',
      'UPPER(username) NOT LIKE \'%APPID\'',
      'UPPER(COALESCE(user_category, \'\')) <> \'APPID\''
    ];
    const params: any[] = [host];

    if (options.filterText) {
      params.push(`%${options.filterText}%`);
      conditions.push(`(username ILIKE $${params.length} OR display_name ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }

    // VYR-036: Use indexed metadata columns instead of JSONB operators.
    if (options.businessUnit) {
      const buClean = options.businessUnit.trim();
      if (/\s+(?:bu|business[\s-]*unit)$/i.test(buClean)) {
        params.push(buClean);
        conditions.push(`LOWER(TRIM(business_unit)) = LOWER($${params.length})`);
      } else {
        params.push(`%${buClean}%`);
        conditions.push(`business_unit ILIKE $${params.length}`);
      }
    }

    const ft = (options.filterType || '').toUpperCase();
    if (ft === 'MULTIPLE_ROLES' || ft === 'MULTIPLE_ROLE_USERS') {
      conditions.push(`assigned_roles_count > 1`);
    } else if (ft === 'NO_ROLES' || ft === 'USERS_WITHOUT_ROLES' || ft === 'WITHOUT_ROLES') {
      conditions.push(`assigned_roles_count = 0`);
    } else if (ft === 'SINGLE_ROLE' || ft === 'SINGLE_ROLE_USERS') {
      conditions.push(`assigned_roles_count = 1`);
    } else if (ft === 'ACTIVE' || ft === 'ACTIVE_USERS') {
      conditions.push(`is_active = true`);
    } else if (ft === 'INACTIVE' || ft === 'INACTIVE_USERS') {
      conditions.push(`is_active = false`);
    } else if (ft === 'ADMIN_ROLES' || ft === 'SECURITY_ADMINS' || ft === 'SECURITY_ADMINISTRATORS') {
      conditions.push(`(role_names_text ILIKE '%security administrator%' OR role_names_text ILIKE '%it security manager%' OR role_names_text ILIKE '%ora_it_security_manager%' OR role_names_text ILIKE '%ora_security_administrator%')`);
    } else if (ft === 'HIGH_RISK' || ft === 'HIGH_RISK_USERS') {
      conditions.push(`(role_names_text ILIKE '%security administrator%' OR role_names_text ILIKE '%it security manager%' OR role_names_text ILIKE '%ap manager%')`);
    } else if (ft === 'PAYROLL_ACCESS') {
      conditions.push(`role_names_text ILIKE '%payroll%'`);
    }

    if (options.roleCategory && options.roleCategory.toUpperCase() !== 'ALL') {
      params.push(`%${options.roleCategory}%`);
      conditions.push(`role_names_text ILIKE $${params.length}`);
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await query<{ count: string }>(
      `SELECT count(*) as count FROM oracle_raw_users WHERE ${whereClause}`,
      params
    );
    let totalCount = parseInt(countRes.rows[0]?.count || '0', 10);

    // If filtered by businessUnit or payroll and DB had 0 results, query cached BIP report
    if (totalCount === 0 && (options.businessUnit || ft === 'PAYROLL_ACCESS')) {
      try {
        const cachePath = fs.existsSync(path.resolve(__dirname, '../../oracle_user_access_report_cache.json'))
          ? path.resolve(__dirname, '../../oracle_user_access_report_cache.json')
          : (fs.existsSync(path.resolve(process.cwd(), 'backend', 'oracle_user_access_report_cache.json'))
            ? path.resolve(process.cwd(), 'backend', 'oracle_user_access_report_cache.json')
            : path.resolve(process.cwd(), 'oracle_user_access_report_cache.json'));
        if (fs.existsSync(cachePath)) {
          const raw = fs.readFileSync(cachePath, 'utf8');
          const parsed = JSON.parse(raw);
          const rows: any[] = Array.isArray(parsed) ? parsed : (parsed.data || parsed.rows || []);
          const buNorm = (options.businessUnit || '').toLowerCase().replace(/\s+/g, '');
          const hasExactBu = options.businessUnit
            ? rows.some((r) => (r.businessUnit || '').toLowerCase().replace(/\s+/g, '') === buNorm)
            : false;
          const matchingUsers = new Map<string, any>();
          for (const r of rows) {
            let matches = false;
            if (options.businessUnit) {
              const rowBu = (r.businessUnit || '').toLowerCase().replace(/\s+/g, '');
              if (hasExactBu ? rowBu === buNorm : rowBu.includes(buNorm)) matches = true;
            } else if (ft === 'PAYROLL_ACCESS') {
              const rName = (r.roleName || '').toLowerCase();
              const rCode = (r.roleCode || '').toLowerCase();
              if (rName.includes('payroll') || rCode.includes('payroll')) matches = true;
            }

            if (matches) {
              if (!matchingUsers.has(r.username)) {
                matchingUsers.set(r.username, {
                  userName: r.username,
                  displayName: r.displayName || r.username,
                  email: r.email,
                  businessUnit: r.businessUnit,
                  personNumber: r.personNumber,
                  department: r.department,
                  active: r.active,
                  assignedRoles: []
                });
              }
              if (r.roleName) {
                matchingUsers.get(r.username).assignedRoles.push({ roleName: r.roleName, roleCode: r.roleCode });
              }
            }
          }
          const usersList = Array.from(matchingUsers.values());
          if (usersList.length > 0) {
            const limit = options.limit || 25;
            const offset = options.offset || 0;
            return {
              users: usersList.slice(offset, offset + limit),
              totalCount: usersList.length
            };
          }
        }
      } catch (_) {}
    }

    let orderBy = 'username ASC';
    if (ft.includes('MULTIPLE')) {
      orderBy = `assigned_roles_count DESC, username ASC`;
    }

    let querySql = `SELECT raw_user, is_encrypted, username FROM oracle_raw_users WHERE ${whereClause} ORDER BY ${orderBy}`;
    if (options.limit) {
      params.push(options.limit);
      querySql += ` LIMIT $${params.length}`;
    }
    if (options.offset) {
      params.push(options.offset);
      querySql += ` OFFSET $${params.length}`;
    }

    const dataRes = await query<{ raw_user: any; is_encrypted: boolean; username: string }>(querySql, params);
    const decryptedRows = await decryptRawRows('oracle_raw_users', 'raw_user', dataRes.rows, host);
    const users = decryptedRows.map(r => r.raw_user);

    return { users, totalCount };
  }

  /**
   * Identifies duplicate user accounts sharing the same email or person details across the environment
   */
  public async getDuplicateUsers(): Promise<Array<{ email: string; userCount: number; usernames: string[] }>> {
    try {
      const res = await query<{ email: string; usernames: string; user_count: string }>(
        `SELECT email, COUNT(1) as user_count, string_agg(username, ', ') as usernames
         FROM oracle_raw_users
         WHERE email IS NOT NULL AND email != '' AND email NOT ILIKE '%sendmail-test-discard%'
         GROUP BY email
         HAVING COUNT(1) > 1
         ORDER BY COUNT(1) DESC`
      );
      if (res.rows.length > 0) {
        return res.rows.map(r => ({
          email: r.email,
          userCount: parseInt(r.user_count, 10),
          usernames: r.usernames.split(', ')
        }));
      }
    } catch (_) {}

    try {
      const cachePath = fs.existsSync(path.resolve(__dirname, '../../oracle_user_access_report_cache.json'))
        ? path.resolve(__dirname, '../../oracle_user_access_report_cache.json')
        : (fs.existsSync(path.resolve(process.cwd(), 'backend', 'oracle_user_access_report_cache.json'))
          ? path.resolve(process.cwd(), 'backend', 'oracle_user_access_report_cache.json')
          : path.resolve(process.cwd(), 'oracle_user_access_report_cache.json'));
      if (fs.existsSync(cachePath)) {
        const raw = fs.readFileSync(cachePath, 'utf8');
        const parsed = JSON.parse(raw);
        const rows: any[] = Array.isArray(parsed) ? parsed : (parsed.data || parsed.rows || []);
        const emailMap = new Map<string, Set<string>>();
        for (const r of rows) {
          if (r.email && r.username && !r.email.includes('sendmail-test-discard')) {
            const em = r.email.trim().toLowerCase();
            if (!emailMap.has(em)) emailMap.set(em, new Set());
            emailMap.get(em)!.add(r.username);
          }
        }
        const dups: Array<{ email: string; userCount: number; usernames: string[] }> = [];
        for (const [email, uSet] of emailMap.entries()) {
          if (uSet.size > 1) {
            dups.push({ email, userCount: uSet.size, usernames: Array.from(uSet) });
          }
        }
        return dups.sort((a, b) => b.userCount - a.userCount);
      }
    } catch (_) {}
    return [];
  }

  /**
   * Retrieves a single raw user by username, display name, or email from PostgreSQL
   */
  public async getRawUser(userIdOrSearch: string): Promise<any | null> {
    const host = this.getHost();
    const q = (userIdOrSearch || '').trim();
    if (!q) return null;
    const res = await query<{ raw_user: any; is_encrypted: boolean; username: string }>(
      `SELECT raw_user, is_encrypted, username FROM oracle_raw_users
       WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
         AND (username ILIKE $2 OR display_name ILIKE $2 OR email ILIKE $2
              OR raw_user->'urn:scim:schemas:extension:fa:2.0:faUser'->'workerInformation'->>'personNumber' = $2)
       ORDER BY (username ILIKE $2) DESC
       LIMIT 1`,
      [host, q]
    );
    if (!res.rows[0]) return null;
    const rec = await decryptSingleRawField('oracle_raw_users', 'raw_user', res.rows[0], host);
    // Surface the Oracle person number (stored inside the SCIM extension) as a top-level field.
    if (rec && typeof rec === 'object' && !rec.personNumber) {
      const pn = rec['urn:scim:schemas:extension:fa:2.0:faUser']?.workerInformation?.personNumber;
      if (pn) rec.personNumber = String(pn);
    }
    return rec;
  }

  /**
   * Users whose username, email or display name starts with / contains the given text, for when an exact
   * lookup fails ("ankedia" -> ankedia@deloitte.com). Prefix matches rank first.
   */
  public async findUserCandidates(text: string, limit = 6): Promise<Array<{ username: string; displayName: string; email: string; active: boolean }>> {
    const q = (text || '').trim();
    if (q.length < 3) return [];
    const res = await query<{ username: string; display_name: string; email: string; is_active: boolean }>(
      `SELECT username, display_name, email, is_active FROM oracle_raw_users
        WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
          AND (username ILIKE $2 || '%' OR email ILIKE $2 || '%' OR display_name ILIKE '%' || $2 || '%'
               OR REPLACE(LOWER(display_name), ' ', '.') = LOWER($2))
        ORDER BY (username ILIKE $2 || '%' OR email ILIKE $2 || '%') DESC, username
        LIMIT $3`,
      [this.getHost(), q.replace(/[%_]/g, (m) => `\\${m}`), limit]
    );
    return res.rows.map(r => ({ username: r.username, displayName: r.display_name || r.username, email: r.email || '', active: r.is_active === true }));
  }

  /**
   * Retrieves a single raw role by role code or role name from PostgreSQL
   */
  public async getRawRole(roleCodeOrName: string): Promise<any | null> {
    const host = this.getHost();
    const q = (roleCodeOrName || '').trim();
    if (!q) return null;
    const res = await query<{ raw_role: any; is_encrypted: boolean; role_code: string }>(
      `SELECT raw_role, is_encrypted, role_code FROM oracle_raw_roles
       WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
         AND (role_code ILIKE $2 OR role_name ILIKE $2)
       LIMIT 1`,
      [host, q]
    );
    if (!res.rows[0]) return null;
    return decryptSingleRawField('oracle_raw_roles', 'raw_role', res.rows[0], host);
  }

  /**
   * Retrieves users assigned to a specific role from PostgreSQL
   */
  public async getRawUsersByRole(roleName: string, limit = 100): Promise<any[]> {
    const host = this.getHost();
    const q = (roleName || '').trim();
    if (!q) return [];
    const res = await query<{ raw_user: any; is_encrypted: boolean; username: string }>(
      `SELECT raw_user, is_encrypted, username FROM oracle_raw_users
       WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
         AND role_names_text ILIKE $2
       LIMIT $3`,
      [host, `%${q}%`, limit]
    );
    const decrypted = await decryptRawRows('oracle_raw_users', 'raw_user', res.rows, host);
    return decrypted.map(r => r.raw_user);
  }

  /**
   * Resolve a free-text role reference to real roles in the synced catalog.
   * Exact (case-insensitive) name/code match wins; otherwise roles whose name contains
   * every word of the input (light singular/plural tolerance). Never invents a role.
   */
  public async resolveRoleReference(input: string, maxCandidates = 8): Promise<{
    exact: { roleName: string; roleCode: string; category: string | null } | null;
    candidates: Array<{ roleName: string; roleCode: string; category: string | null }>;
  }> {
    const host = this.getHost();
    const q = (input || '').trim().replace(/\s+/g, ' ');
    if (!q) return { exact: null, candidates: [] };
    const hostCond = `(environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`;
    const map = (r: any) => ({ roleName: r.role_name, roleCode: r.role_code, category: r.category ?? null });

    const exact = await query<any>(
      `SELECT role_name, role_code, category FROM oracle_raw_roles
       WHERE ${hostCond} AND (lower(role_name) = lower($2) OR lower(role_code) = lower($2))
       ORDER BY role_name LIMIT 2`,
      [host, q]
    );
    if (exact.rows.length === 1) return { exact: map(exact.rows[0]), candidates: [] };

    const words = q.toLowerCase().split(' ')
      .map(w => w.replace(/[^a-z0-9_]/g, ''))
      .filter(w => w.length > 1 && !['the', 'role', 'roles', 'a', 'an'].includes(w))
      .map(w => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
    if (words.length === 0) return { exact: null, candidates: exact.rows.map(map) };
    const params: any[] = [host];
    const conds = words.map(w => {
      if (w.length <= 3) {
        // Abbreviations ("AP", "GL", "HR"): whole word in the name, or a whole _SEGMENT_ of the code,
        // so "AP" doesn't match inside "Application".
        const esc = w.replace(/[^a-z0-9]/g, '');
        params.push(`\\m${esc}\\M`);
        const nameIdx = params.length;
        params.push(`(^|_)${esc}(_|$)`);
        return `(role_name ~* $${nameIdx} OR role_code ~* $${params.length})`;
      }
      params.push(`%${w.replace(/[\\%_]/g, m => '\\' + m)}%`);
      return `(role_name ILIKE $${params.length} OR role_code ILIKE $${params.length})`;
    });
    params.push(maxCandidates);
    const fuzzy = await query<any>(
      `SELECT role_name, role_code, category FROM oracle_raw_roles
       WHERE ${hostCond} AND ${conds.join(' AND ')}
       ORDER BY length(role_name), role_name LIMIT $${params.length}`,
      params
    );
    const candidates = [...exact.rows, ...fuzzy.rows]
      .filter((r, i, arr) => arr.findIndex(x => x.role_code === r.role_code) === i)
      .map(map);
    if (candidates.length === 1) return { exact: candidates[0], candidates: [] };
    // "account payables supervisor" is "Accounts Payable Supervisor": the same words once plurals
    // and "role" are ignored. One such candidate (or one seeded ORA_ one among several) wins.
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
      .filter(w => w && !['the', 'role', 'roles', 'a', 'an'].includes(w))
      .map(w => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)).join(' ');
    const want = norm(q);
    const same = candidates.filter(c => norm(c.roleName) === want);
    const seeded = same.filter(c => /^ORA_/i.test(c.roleCode));
    if (same.length === 1) return { exact: same[0], candidates: [] };
    if (seeded.length === 1) return { exact: seeded[0], candidates: same };

    if (candidates.length === 0) {
      try {
        const privRes = await query<any>(
          `SELECT role_name, role_code FROM oracle_role_privilege_summary
           WHERE ${hostCond} AND (lower(role_name) = lower($2) OR lower(role_code) = lower($2))
           LIMIT 1`,
          [host, q]
        );
        if (privRes.rows.length > 0) {
          const row = privRes.rows[0];
          return {
            exact: { roleName: row.role_name || row.role_code, roleCode: row.role_code, category: null },
            candidates: []
          };
        }
        const hierRes = await query<any>(
          `SELECT CASE WHEN lower(parent_role_name) = lower($2) THEN parent_role_name
                       ELSE COALESCE(NULLIF(TRIM(child_role_name), ''), parent_role_name) END AS role_name,
                  COALESCE(NULLIF(TRIM(role_code), ''), '') AS role_code
             FROM oracle_raw_role_hierarchy
            WHERE ${hostCond}
              AND (lower(parent_role_name) = lower($2) OR lower(child_role_name) = lower($2) OR lower(role_code) = lower($2))
            LIMIT 1`,
          [host, q]
        );
        if (hierRes.rows.length > 0) {
          const row = hierRes.rows[0];
          return {
            exact: { roleName: row.role_name || q, roleCode: row.role_code || '', category: null },
            candidates: []
          };
        }
      } catch (_) {
        // Ignore if auxiliary privilege/hierarchy tables are unavailable.
      }
    }

    return { exact: null, candidates };
  }

  /**
   * Closest real roles for a name that matched nothing: roles sharing the most words with it
   * (abbreviations as whole words), most-used roles first among ties.
   */
  public async suggestRoles(input: string, limit = 5): Promise<Array<{ roleName: string; roleCode: string; category: string | null; memberCount: number }>> {
    const words = (input || '').toLowerCase().split(/\s+/)
      .map(w => w.replace(/[^a-z0-9]/g, ''))
      .filter(w => w.length > 1 && !['the', 'role', 'roles', 'and', 'of', 'for'].includes(w));
    if (words.length === 0) return [];
    const params: any[] = [this.getHost()];
    const scores = words.map(w => {
      if (w.length <= 3) {
        params.push(`\\m${w}\\M`);
        return `(CASE WHEN role_name ~* $${params.length} THEN 1 ELSE 0 END)`;
      }
      params.push(`%${w}%`);
      return `(CASE WHEN role_name ILIKE $${params.length} THEN 1 ELSE 0 END)`;
    });
    params.push(limit);
    const res = await query<any>(
      `SELECT role_name, role_code, category, COALESCE(member_count,0)::int AS members, ${scores.join(' + ')} AS score
         FROM oracle_raw_roles
        WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
        ORDER BY score DESC, members DESC, role_name LIMIT $${params.length}`,
      params
    );
    // Only suggest roles sharing at least half of the words (and at least one).
    const minScore = Math.max(1, Math.ceil(words.length / 2));
    return res.rows.filter(r => Number(r.score) >= minScore)
      .map(r => ({ roleName: r.role_name, roleCode: r.role_code, category: r.category ?? null, memberCount: Number(r.members) }));
  }

  /**
   * Privilege summary rows (DIRECT / INDIRECT details) for the given role codes.
   */
  public async getRolePrivilegeDetails(roleCodes: string[]): Promise<Array<{ roleCode: string; details: any[] }>> {
    const codes = [...new Set((roleCodes || []).filter(Boolean))];
    if (codes.length === 0) return [];
    const res = await query<any>(
      `SELECT DISTINCT ON (role_code) role_code, details FROM oracle_role_privilege_summary
        WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com') AND role_code = ANY($2)
        ORDER BY role_code, last_synced_at DESC NULLS LAST`,
      [this.getHost(), codes]
    );
    return res.rows.map(r => ({ roleCode: r.role_code, details: Array.isArray(r.details) ? r.details : [] }));
  }

  /**
   * Roles related to a role through inheritance. DOWN: roles it inherits; UP: roles that inherit it.
   * The edge table is the flattened closure, so a relation is "direct" when no other related role
   * sits between them.
   */
  public async getInheritedRoleRelations(roleCode: string, direction: 'DOWN' | 'UP'): Promise<Array<{ roleCode: string; isDirect: boolean }>> {
    const [self, other] = direction === 'DOWN' ? ['parent_role_code', 'child_role_code'] : ['child_role_code', 'parent_role_code'];
    const hc = (c: string) => `(${c} = $1 OR ${c} = 'eiiv-dev14.fa.us6.oraclecloud.com')`;
    const res = await query<any>(
      `WITH rel AS (
         SELECT DISTINCT ${other} AS code FROM oracle_inherited_role_edges
          WHERE ${hc('environment_host')} AND ${self} = $2 AND ${other} <> $2
       )
       SELECT rel.code,
              NOT EXISTS (
                SELECT 1 FROM oracle_inherited_role_edges e JOIN rel mid ON e.${self} = mid.code
                 WHERE ${hc('e.environment_host')} AND e.${other} = rel.code AND mid.code <> rel.code
              ) AS is_direct
         FROM rel`,
      [this.getHost(), roleCode]
    );
    return res.rows.map(r => ({ roleCode: r.code, isDirect: r.is_direct === true }));
  }

  public async findPrivilegeRoles(phrase: string): Promise<{
    approximate: boolean;
    privileges: Array<{ name: string; code: string; roles: number }>;
    roles: Array<{ role_code: string; direct: boolean; privs: string[]; sources: string[] | null }>;
  } | null> {
    const host = this.getHost();
    const hostCond = `(s.environment_host = $1 OR s.environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`;
    let privs = await query<any>(
      `SELECT e->>'privilegeName' AS name, e->>'privilegeCode' AS code, count(DISTINCT s.role_code)::int AS roles
         FROM oracle_role_privilege_summary s, jsonb_array_elements(s.details) e
        WHERE ${hostCond} AND (lower(e->>'privilegeName') = lower($2) OR upper(e->>'privilegeCode') = upper($2))
        GROUP BY 1, 2 ORDER BY 3 DESC`,
      [host, phrase]
    );
    let approximate = false;
    if (privs.rows.length === 0) {
      const words = phrase.toLowerCase().split(/[^a-z0-9]+/)
        .filter(w => w.length > 1 && !['the', 'a', 'an', 'of', 'to', 'for', 'and', 'privilege', 'privileges', 'access', 'role', 'roles'].includes(w))
        .map(w => (w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
      if (words.length === 0) return null;
      privs = await query<any>(
        `SELECT e->>'privilegeName' AS name, e->>'privilegeCode' AS code, count(DISTINCT s.role_code)::int AS roles
           FROM oracle_role_privilege_summary s, jsonb_array_elements(s.details) e
          WHERE ${hostCond} AND ${words.map((_, i) => `(e->>'privilegeName') ILIKE $${i + 2}`).join(' AND ')}
          GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 60`,
        [host, ...words.map(w => `%${w}%`)]
      );
      approximate = privs.rows.length > 0;
    }
    if (privs.rows.length === 0) return { approximate: false, privileges: [], roles: [] };
    const rr = await query<any>(
      `SELECT s.role_code,
              bool_or(e->>'type' = 'DIRECT') AS direct,
              array_agg(DISTINCT e->>'privilegeName') AS privs,
              array_agg(DISTINCT src) FILTER (WHERE src IS NOT NULL) AS sources
         FROM oracle_role_privilege_summary s
         CROSS JOIN jsonb_array_elements(s.details) e
         LEFT JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(e->'sourceRoles') = 'array' THEN e->'sourceRoles' ELSE '[]'::jsonb END) src ON true
        WHERE ${hostCond} AND (e->>'privilegeCode') = ANY($2::text[])
        GROUP BY s.role_code`,
      [host, privs.rows.map((r: any) => String(r.code))]
    );
    return { approximate, privileges: privs.rows, roles: rr.rows };
  }

  /** Name, category and module for role codes (codes missing from the catalog are omitted). */
  public async getRoleInfoByCodes(roleCodes: string[]): Promise<Array<{ roleCode: string; roleName: string; category: string | null; module: string | null }>> {
    const codes = [...new Set((roleCodes || []).filter(Boolean))];
    if (codes.length === 0) return [];
    const res = await query<any>(
      `SELECT role_code, role_name, category, module FROM oracle_raw_roles
        WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com') AND role_code = ANY($2)`,
      [this.getHost(), codes]
    );
    return res.rows.map(r => ({ roleCode: r.role_code, roleName: r.role_name, category: r.category ?? null, module: r.module ?? null }));
  }

  /**
   * Users holding exactly this role (role_names_text is pipe-separated), with the true total.
   */
  public async getRawUsersByExactRole(roleName: string, limit = 2000): Promise<{ users: any[]; totalCount: number }> {
    return this.getRawUsersByExactRoles([roleName], 'AND', limit);
  }

  /**
   * Users holding ALL (AND) or ANY (OR) of the given exact role names, computed in SQL,
   * with the true total. Returned rows are capped (tool payloads are size-bounded).
   */
  public async getRawUsersByExactRoles(roleNames: string[], mode: 'AND' | 'OR' = 'AND', limit = 2000): Promise<{ users: any[]; totalCount: number }> {
    const host = this.getHost();
    const names = (roleNames || []).map(n => (n || '').trim()).filter(Boolean);
    if (names.length === 0) return { users: [], totalCount: 0 };
    const params: any[] = [host];
    const roleConds = names.map(n => {
      params.push(n);
      return `position('|' || lower($${params.length}) || '|' in '|' || lower(COALESCE(role_names_text, '')) || '|') > 0`;
    });
    const where = `(environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')
         AND (${roleConds.join(mode === 'AND' ? ' AND ' : ' OR ')})`;
    const countRes = await query<{ count: string }>(`SELECT count(*) AS count FROM oracle_raw_users WHERE ${where}`, params);
    // Compact rows from the indexed columns: a full raw_user record is ~20 KB, which overflowed
    // the bounded tool payload for even a few dozen users.
    const res = await query<any>(
      `SELECT username, display_name, email, is_active, assigned_roles_count, business_unit
         FROM oracle_raw_users WHERE ${where} ORDER BY username LIMIT $${params.length + 1}`,
      [...params, limit]
    );
    const users = res.rows.map((r: any) => ({
      userName: r.username,
      displayName: r.display_name || r.username,
      email: r.email || null,
      active: r.is_active === true,
      roleCount: r.assigned_roles_count ?? null,
      businessUnit: r.business_unit || null
    }));
    return { users, totalCount: parseInt(countRes.rows[0]?.count || '0', 10) };
  }

  /**
   * Authoritative statistics directly calculated from PostgreSQL.
   * Preserves genuine zeroes and throws on DB errors rather than substituting fabricated fallbacks.
   */
  public async getSecurityStatistics(filters?: { fromDate?: string; toDate?: string }): Promise<{
    totalUsers: number;
    activeUsers: number;
    inactiveUsers: number;
    multipleRoleUsers: number;
    usersWithoutRoles: number;
    singleRoleUsers: number;
    securityAdmins: number;
    totalRoles: number;
    dutyRoles: number;
    jobRoles: number;
    abstractRoles: number;
    dataRoles: number;
    grcRoles: number;
    otherRoles: number;
    rolesWithoutUsers: number;
    rolesWithUsers: number;
    totalAuditEvents: number;
  }> {
    const host = this.getHost();
    const hostFilter = `(environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`;
    const hasAuditDateFilter = Boolean(filters?.fromDate || filters?.toDate);
    const auditSql = hasAuditDateFilter
      ? `
        SELECT COUNT(1) AS total_audit_events
        FROM oracle_raw_audit_records
        WHERE ${hostFilter}
          AND ($2::timestamptz IS NULL OR event_timestamp >= $2)
          AND ($3::timestamptz IS NULL OR event_timestamp <= $3)
      `
      : `
        SELECT COUNT(1) AS total_audit_events
        FROM oracle_raw_audit_records
        WHERE ${hostFilter}
      `;
    const auditParams = hasAuditDateFilter
      ? [host, filters?.fromDate || null, filters?.toDate || null]
      : [host];

    const [uRes, rRes, aRes] = await Promise.all([
      query<{
        total_users: string;
        active_users: string;
        inactive_users: string;
        multiple_role_users: string;
        users_without_roles: string;
        single_role_users: string;
        security_admins: string;
      }>(`
        SELECT
          COUNT(1) AS total_users,
          COUNT(1) FILTER (WHERE is_active IS TRUE) AS active_users,
          COUNT(1) FILTER (WHERE is_active IS FALSE) AS inactive_users,
          COUNT(1) FILTER (WHERE COALESCE(assigned_roles_count, 0) > 1) AS multiple_role_users,
          COUNT(1) FILTER (WHERE COALESCE(assigned_roles_count, 0) = 0) AS users_without_roles,
          COUNT(1) FILTER (WHERE COALESCE(assigned_roles_count, 0) = 1) AS single_role_users,
          COUNT(1) FILTER (WHERE role_names_text ILIKE '%Security Administrator%' OR role_names_text ILIKE '%IT Security Manager%') AS security_admins
        FROM oracle_raw_users
        WHERE ${hostFilter}
      `, [host]),
      query<{
        total_roles: string;
        duty_roles: string;
        job_roles: string;
        abstract_roles: string;
        data_roles: string;
        grc_roles: string;
        other_roles: string;
        roles_without_users: string;
        roles_with_users: string;
      }>(`
        SELECT
          COUNT(1) AS total_roles,
          COUNT(1) FILTER (WHERE category = 'Duty') AS duty_roles,
          COUNT(1) FILTER (WHERE category = 'Job') AS job_roles,
          COUNT(1) FILTER (WHERE category = 'Abstract') AS abstract_roles,
          COUNT(1) FILTER (WHERE category = 'Data') AS data_roles,
          COUNT(1) FILTER (WHERE category = 'GRC') AS grc_roles,
          COUNT(1) FILTER (WHERE category NOT IN ('Duty', 'Job', 'Abstract', 'Data', 'GRC') OR category IS NULL) AS other_roles,
          COUNT(1) FILTER (WHERE COALESCE(member_count, 0) = 0) AS roles_without_users,
          COUNT(1) FILTER (WHERE COALESCE(member_count, 0) > 0) AS roles_with_users
        FROM oracle_raw_roles
        WHERE ${hostFilter}
      `, [host]),
      query<{
        total_audit_events: string;
      }>(auditSql, auditParams).catch((err: any) => {
        // Only treat missing runtime-initialized audit table as 0; rethrow connection/outage errors
        if (err?.code === '42P01') {
          return { rows: [{ total_audit_events: '0' }] };
        }
        throw err;
      })
    ]);

    const u = uRes.rows[0] || ({} as any);
    const r = rRes.rows[0] || ({} as any);
    const a = aRes.rows[0] || ({} as any);

    const toInt = (val: unknown): number => {
      const n = parseInt(String(val ?? '0'), 10);
      return Number.isNaN(n) ? 0 : n;
    };

    return {
      totalUsers: toInt(u.total_users),
      activeUsers: toInt(u.active_users),
      inactiveUsers: toInt(u.inactive_users),
      multipleRoleUsers: toInt(u.multiple_role_users),
      usersWithoutRoles: toInt(u.users_without_roles),
      singleRoleUsers: toInt(u.single_role_users),
      securityAdmins: toInt(u.security_admins),
      totalRoles: toInt(r.total_roles),
      dutyRoles: toInt(r.duty_roles),
      jobRoles: toInt(r.job_roles),
      abstractRoles: toInt(r.abstract_roles),
      dataRoles: toInt(r.data_roles),
      grcRoles: toInt(r.grc_roles),
      otherRoles: toInt(r.other_roles),
      rolesWithoutUsers: toInt(r.roles_without_users),
      rolesWithUsers: toInt(r.roles_with_users),
      totalAuditEvents: toInt(a.total_audit_events)
    };
  }

  /**
   * Returns total count of users currently in oracle_raw_users
   */
  public async getRawUserCount(): Promise<number> {
    const host = this.getHost();
    const res = await query<{ count: string }>(
      `SELECT count(*) as count FROM oracle_raw_users WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`,
      [host]
    );
    return parseInt(res.rows[0]?.count || '0', 10);
  }

  /**
   * Returns total count of roles currently in oracle_raw_roles
   */
  public async getRawRoleCount(): Promise<number> {
    const host = this.getHost();
    const res = await query<{ count: string }>(
      `SELECT count(*) as count FROM oracle_raw_roles WHERE (environment_host = $1 OR environment_host = 'eiiv-dev14.fa.us6.oraclecloud.com')`,
      [host]
    );
    return parseInt(res.rows[0]?.count || '0', 10);
  }
}

export const userRoleRawDbService = new UserRoleRawDbService();
