import { schemaDiscoveryService, DatabaseSchema, TableInfo, ColumnInfo } from './schemaDiscoveryService.js';

export interface VerifiedRelationship {
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  relationshipType: 'ONE_TO_ONE' | 'ONE_TO_MANY' | 'MANY_TO_ONE' | 'MANY_TO_MANY';
  description: string;
}

export interface BusinessEntityDefinition {
  entityName: string;
  primaryTable: string;
  synonyms: string[];
  description: string;
  defaultColumns: string[];
  columnSemantics?: Record<string, string>;
  authoritativeSource: 'ORACLE_LIVE' | 'POSTGRESQL_DB' | 'HYBRID';
  commonFilters?: Record<string, string>;
}

export interface ValueProbeTarget {
  tableName: string;
  columnName: string;
  label: string;
}

export interface SensitiveColumnRule {
  tableName?: string;
  columnName: string;
  action: 'DENY' | 'REDACT';
  reason: string;
}

export class MetadataCatalogService {
  // Verified business join relationships across tables
  private verifiedRelationships: VerifiedRelationship[] = [
    {
      sourceTable: 'oracle_raw_access_certifications',
      sourceColumn: 'certification_id',
      targetTable: 'oracle_raw_certifier_worksheets',
      targetColumn: 'certification_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Access certification campaign links to individual user/role worksheet line items'
    },
    {
      sourceTable: 'oracle_raw_controls',
      sourceColumn: 'control_id',
      targetTable: 'oracle_control_incidents',
      targetColumn: 'control_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Advanced Access / Transaction Control links to per-control incident summary counts'
    },
    {
      sourceTable: 'oracle_raw_controls',
      sourceColumn: 'control_id',
      targetTable: 'oracle_incident_rows',
      targetColumn: 'control_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Advanced Access / Transaction Control links to individual incident rows in the Incidents Detailed report'
    },
    {
      sourceTable: 'oracle_raw_roles',
      sourceColumn: 'role_code',
      targetTable: 'oracle_raw_role_hierarchy',
      targetColumn: 'role_code',
      relationshipType: 'ONE_TO_MANY',
      description: 'Role catalog links to parent/child role hierarchy nodes'
    },
    {
      sourceTable: 'veyra_user',
      sourceColumn: 'id',
      targetTable: 'veyra_user_role',
      targetColumn: 'user_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Veyra user links to assigned roles junction table'
    },
    {
      sourceTable: 'veyra_role',
      sourceColumn: 'id',
      targetTable: 'veyra_user_role',
      targetColumn: 'role_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Veyra role links to assigned users junction table'
    },
    {
      sourceTable: 'veyra_role',
      sourceColumn: 'id',
      targetTable: 'veyra_role_privilege',
      targetColumn: 'role_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Veyra role links to role privileges junction table'
    },
    {
      sourceTable: 'veyra_privilege',
      sourceColumn: 'id',
      targetTable: 'veyra_role_privilege',
      targetColumn: 'privilege_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Veyra privilege links to roles that grant it'
    },
    {
      sourceTable: 'veyra_application',
      sourceColumn: 'id',
      targetTable: 'veyra_user_application_scope',
      targetColumn: 'application_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'Application links to scoped users'
    },
    {
      sourceTable: 'veyra_user',
      sourceColumn: 'id',
      targetTable: 'veyra_user_application_scope',
      targetColumn: 'user_id',
      relationshipType: 'ONE_TO_MANY',
      description: 'User links to application scopes'
    }
  ];

  // Business entities and synonym mappings
  private businessEntities: Record<string, BusinessEntityDefinition> = {
    roles: {
      entityName: 'roles',
      primaryTable: 'oracle_raw_roles',
      synonyms: ['role', 'roles', 'duty role', 'job role', 'abstract role', 'data role', 'grc role', 'security role', 'catalog', 'role catalog'],
      description: 'Oracle Fusion Security Role Catalog containing Job, Duty, Abstract, Data, and GRC roles.',
      defaultColumns: ['role_code', 'role_name', 'category', 'is_custom', 'member_count'],
      columnSemantics: {
        role_code: 'Unique Oracle role identifier code',
        role_name: 'Display name of the role in the role catalog',
        category: 'Role category (Job, Duty, Abstract, Data, GRC)',
        member_count: 'Number of users assigned to this role'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    },
    users: {
      entityName: 'users',
      primaryTable: 'oracle_raw_users',
      synonyms: ['user', 'users', 'employee', 'employees', 'identities', 'person', 'account', 'worker'],
      description: 'Oracle enterprise users, identities, and active personnel.',
      defaultColumns: ['username', 'display_name', 'email', 'is_active', 'user_category'],
      columnSemantics: {
        username: 'Account holder / identity username in the Users & Roles master directory',
        display_name: 'Full name of the user account holder',
        email: 'Corporate email address of the user',
        is_active: 'Whether the Oracle user account is active or disabled',
        user_category: 'User category / type in Oracle Fusion'
      },
      authoritativeSource: 'HYBRID'
    },
    certifications: {
      entityName: 'certifications',
      primaryTable: 'oracle_raw_access_certifications',
      synonyms: ['certification', 'certifications', 'certificate', 'certificates', 'campaign', 'campaigns', 'access review'],
      description: 'Oracle Access Certification review campaigns, statuses, managers, and owners.',
      defaultColumns: ['certification_id', 'certification_name', 'status', 'owner_name', 'manager_name', 'percent_complete', 'due_date'],
      columnSemantics: {
        certification_name: 'Name of the access certification campaign',
        status: 'Status of the certification campaign (NOT incident or user status)',
        owner_name: 'Campaign owner managing the access review',
        manager_name: 'Manager assigned to oversee the certification campaign'
      },
      authoritativeSource: 'HYBRID'
    },
    worksheets: {
      entityName: 'worksheets',
      primaryTable: 'oracle_raw_certifier_worksheets',
      synonyms: ['worksheet', 'worksheets', 'line item', 'line items', 'certifier lines'],
      description: 'Individual line-items of access certification worksheets detailing users, roles, direct managers, and certifier actions.',
      defaultColumns: ['certification_id', 'user_name', 'role_name', 'direct_manager', 'action', 'business_unit'],
      columnSemantics: {
        user_name: 'User whose role access is being reviewed inside the certification worksheet',
        role_name: 'Role being reviewed for certification or revocation',
        direct_manager: 'Direct manager / certifier responsible for reviewing the user access',
        action: 'Certifier decision action (e.g. Certified, Revoked, Pending)'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    },
    controls: {
      entityName: 'controls',
      primaryTable: 'oracle_raw_controls',
      synonyms: ['control', 'controls', 'advanced controls', 'access control', 'transaction control', 'sod control', 'rule', 'rules'],
      description: 'Oracle Advanced Controls (AAC/TC) monitoring Segregation of Duties and high-risk transactional patterns.',
      defaultColumns: ['control_id', 'name', 'status', 'state'],
      columnSemantics: {
        control_id: 'Unique ID of the Advanced Access / Transaction Control',
        name: 'Name of the control rule',
        status: 'Control execution/definition status (NOT incident or certification status)',
        state: 'Control lifecycle state'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    },
    incidents: {
      entityName: 'incidents',
      primaryTable: 'oracle_control_incidents',
      synonyms: ['incident summary', 'incident count', 'incident counts', 'violations summary'],
      description: 'Per-control incident totals and lifecycle status counts (assigned, accepted, remediate, resolved).',
      defaultColumns: ['control_id', 'control_name', 'total_incidents', 'assigned_incidents', 'accepted_incidents', 'remediate_incidents', 'resolved_incidents'],
      columnSemantics: {
        control_name: 'Name of the control these summary counts belong to',
        total_incidents: 'Total incident count for the control'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    },
    incident_details: {
      entityName: 'incident_details',
      primaryTable: 'oracle_incident_rows',
      synonyms: [
        'incident', 'incidents', 'violation', 'violations', 'sod conflict', 'conflicts', 'policy breach',
        'incident detail', 'incidents detailed', 'incident details', 'incident detail report', 'incidents detailed report',
        'result id', 'investigator', 'incident information', 'access point', 'access entitlement',
        'group name', 'grouping value', 'lifecycle', 'conflicting roles'
      ],
      description: 'Individual operational incident rows powering the Incidents Detailed report (result_id, control, user, role, access point, entitlement, group, investigator, status, state, priority).',
      defaultColumns: [
        'result_id', 'control_id', 'control_name', 'status', 'lifecycle', 'state', 'priority',
        'global_user', 'role_name', 'access_entitlement', 'access_point_name', 'access_point_type',
        'group_name', 'grouping_value', 'incident_information', 'investigator', 'created_by'
      ],
      columnSemantics: {
        global_user: 'User flagged in this Advanced Control incident / SoD violation (NOT general account directory lookup)',
        investigator: 'Analyst / investigator assigned to review this incident (NOT the violating user)',
        created_by: 'System or user who created the incident record (NOT the violating user)',
        role_name: 'Role associated with the control violation / conflicting access',
        access_point_name: 'Specific Oracle access point name triggering the control (e.g. "Create Position")',
        access_point_type: 'Type/category of the access point (e.g. Privilege, Duty Role) — NOT the access point name itself',
        access_entitlement: 'Access entitlement grouping that triggered the control',
        status: 'Incident resolution status (e.g. Assigned, Accepted, Remediate, Resolved)'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    },
    audits: {
      entityName: 'audits',
      primaryTable: 'oracle_raw_audit_records',
      synonyms: ['audit', 'audits', 'audit trail', 'audit history', 'audit log', 'security changes', 'modifications', 'events'],
      description: 'FSCM/HCM immutable audit trail recording configuration updates, role assignments, and attribute revisions.',
      defaultColumns: ['audit_timestamp', 'user_name', 'product_name', 'business_object_type', 'operation_type', 'attribute_name', 'old_value', 'new_value'],
      columnSemantics: {
        user_name: 'Actor who performed the audited change (NOT general user account lookup)',
        audit_timestamp: 'When the audited change occurred',
        product_name: 'Oracle Fusion product/module where the change occurred',
        business_object_type: 'Type of Oracle business object modified',
        operation_type: 'Operation performed (Create, Update, Delete)',
        attribute_name: 'Specific attribute/field that was changed',
        old_value: 'Previous value before the change',
        new_value: 'New value after the change'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    },
    platform_users: {
      entityName: 'platform_users',
      primaryTable: 'veyra_user',
      synonyms: ['platform user', 'administrator', 'system user', 'analyst', 'audit manager', 'supervisor'],
      description: 'Internal Veyra platform administrative and security user accounts.',
      defaultColumns: ['id', 'username', 'email', 'first_name', 'last_name', 'is_active'],
      columnSemantics: {
        username: 'Internal Veyra platform login username (NOT Oracle Fusion business user)'
      },
      authoritativeSource: 'POSTGRESQL_DB'
    }
  };

  // Sensitive columns strictly blocked or redacted from user visibility
  private sensitiveColumns: SensitiveColumnRule[] = [
    { columnName: 'password_hash', action: 'DENY', reason: 'Cryptographic credential hash protection' },
    { columnName: 'password', action: 'DENY', reason: 'Plaintext or credential field protection' },
    { columnName: 'token', action: 'DENY', reason: 'Session / API token security' },
    { columnName: 'secret', action: 'DENY', reason: 'Cryptographic secret protection' },
    { columnName: 'session_secret', action: 'DENY', reason: 'Session security' },
    { columnName: 'encryption_key', action: 'DENY', reason: 'Encryption key secrecy' }
  ];

  /**
   * Returns all verified relationships, merged with foreign keys discovered in the database.
   */
  public async getAllRelationships(): Promise<VerifiedRelationship[]> {
    const schema = await schemaDiscoveryService.discoverSchema();
    const result: VerifiedRelationship[] = [...this.verifiedRelationships];
    const seen = new Set<string>(
      result.map(r => `${r.sourceTable}:${r.sourceColumn}->${r.targetTable}:${r.targetColumn}`)
    );

    // Merge in declared foreign keys from information_schema
    for (const [tableName, tInfo] of Object.entries(schema.tables)) {
      for (const fk of tInfo.foreignKeys) {
        const key = `${tableName}:${fk.columnName}->${fk.foreignTable}:${fk.foreignColumn}`;
        if (!seen.has(key)) {
          seen.add(key);
          result.push({
            sourceTable: tableName,
            sourceColumn: fk.columnName,
            targetTable: fk.foreignTable,
            targetColumn: fk.foreignColumn,
            relationshipType: 'MANY_TO_ONE',
            description: `Declared foreign key from ${tableName}.${fk.columnName} to ${fk.foreignTable}.${fk.foreignColumn}`
          });
        }
      }
    }

    return result;
  }

  /**
   * Finds valid relationships between two tables (either direct or reverse).
   */
  public async findRelationship(tableA: string, tableB: string): Promise<VerifiedRelationship | null> {
    const relationships = await this.getAllRelationships();
    for (const r of relationships) {
      if (
        (r.sourceTable === tableA && r.targetTable === tableB) ||
        (r.sourceTable === tableB && r.targetTable === tableA)
      ) {
        return r;
      }
    }
    return null;
  }

  /**
   * Returns the list of business entity definitions.
   */
  public getBusinessEntities(): Record<string, BusinessEntityDefinition> {
    return this.businessEntities;
  }

  /**
   * Returns the semantic description for a specific table + column if known.
   */
  public getColumnSemantic(tableName: string, columnName: string): string | undefined {
    const entity = Object.values(this.businessEntities).find(e => e.primaryTable === tableName);
    if (!entity || !entity.columnSemantics) return undefined;
    return entity.columnSemantics[columnName];
  }

  /**
   * Columns that appear across multiple domains and should carry low routing weight on their own.
   */
  public isGenericSharedColumn(columnName: string): boolean {
    const normalized = columnName.toLowerCase().replace(/_/g, ' ');
    return /^(?:id|name|user|users|username|user name|global user|role|role name|status|state|action|type|date|created by|updated by|created at|updated at|email|description|category|control id|control name)$/.test(normalized);
  }

  /**
   * Safe text columns to probe when a user supplies a value without naming its column
   * (e.g. "How many users have Create Position?").
   */
  public getValueProbeTargets(): ValueProbeTarget[] {
    return [
      { tableName: 'oracle_incident_rows', columnName: 'access_point_name', label: 'Advanced Controls Access Point' },
      { tableName: 'oracle_incident_rows', columnName: 'access_entitlement', label: 'Advanced Controls Entitlement' },
      { tableName: 'oracle_incident_rows', columnName: 'role_name', label: 'Advanced Controls Role' },
      { tableName: 'oracle_incident_rows', columnName: 'control_name', label: 'Advanced Control Name' },
      { tableName: 'oracle_raw_roles', columnName: 'role_name', label: 'Role Catalog' },
      { tableName: 'oracle_raw_access_certifications', columnName: 'certification_name', label: 'Access Certification Campaign' },
      { tableName: 'oracle_raw_audit_records', columnName: 'business_object_type', label: 'Audit Trail Object Type' }
    ];
  }

  /**
   * Checks if a column is sensitive and must be blocked from query selection.
   */
  public isSensitiveColumn(columnName: string, tableName?: string): SensitiveColumnRule | null {
    const colLower = columnName.toLowerCase();
    for (const rule of this.sensitiveColumns) {
      if (tableName && rule.tableName && rule.tableName.toLowerCase() !== tableName.toLowerCase()) {
        continue;
      }
      if (colLower === rule.columnName || colLower.includes('password') || colLower.includes('token') || colLower.includes('secret')) {
        return rule;
      }
    }
    return null;
  }
}

export const metadataCatalogService = new MetadataCatalogService();
