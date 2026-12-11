/**
 * VEYRA-502: Centralized Metric Catalogue & Deterministic Resolver
 *
 * Single source of truth for all Ask VEYRA security/governance metrics:
 *   1. Canonical metric definitions (business meaning, inclusion/exclusion rules,
 *      source tables & fields, joins, default scope/filters, freshness SLA, owner).
 *   2. Deterministic alias & paraphrase normalization + ambiguous query clarification.
 *   3. Strict parameterized date-boundary & filter normalization (prevents SQL injection
 *      and calendar boundary bugs).
 *   4. Snapshot provenance & denominator reconciliation metadata.
 */

export type CanonicalMetricId =
  | 'TOTAL_USERS'
  | 'ACTIVE_USERS'
  | 'INACTIVE_USERS'
  | 'MULTIPLE_ROLE_USERS'
  | 'SINGLE_ROLE_USERS'
  | 'USERS_WITHOUT_ROLES'
  | 'SECURITY_ADMINS'
  | 'TOTAL_ROLES'
  | 'DUTY_ROLES'
  | 'JOB_ROLES'
  | 'ABSTRACT_ROLES'
  | 'DATA_ROLES'
  | 'GRC_ROLES'
  | 'ROLES_WITHOUT_USERS'
  | 'ROLES_WITHOUT_PRIVILEGES'
  | 'ROLES_WITH_USERS'
  | 'ROLE_CATEGORIES'
  | 'TOTAL_CONTROLS'
  | 'CONTROLS_WITHOUT_INCIDENTS'
  | 'CONTROLS_WITH_INCIDENTS'
  | 'ACCESS_CONTROLS'
  | 'TRANSACTION_CONTROLS'
  | 'TOTAL_INCIDENTS'
  | 'ACCESS_INCIDENTS'
  | 'TRANSACTION_INCIDENTS'
  | 'ASSIGNED_INCIDENTS'
  | 'TOTAL_AUDIT_EVENTS'
  | 'OVERVIEW';

export interface MetricDefinition {
  id: CanonicalMetricId;
  category: 'USERS' | 'ROLES' | 'CONTROLS' | 'INCIDENTS' | 'AUDIT' | 'OVERVIEW';
  displayName: string;
  businessMeaning: string;
  inclusionRules: string;
  exclusionRules: string;
  sourceTables: string[];
  sourceFields: string[];
  joins: string[];
  defaultFilters: string[];
  scope: string;
  freshnessExpectation: string;
  owner: string;
  valueKey: string;
  denominatorKey?: string;
  aliases: string[];
}

export interface NormalizedDateBoundaryResult {
  valid: boolean;
  reason?: string;
  fromDate?: string;
  toDate?: string;
  fromDateIso?: string;
  toDateIso?: string;
  parameterizedBindings: Array<string | null>;
}

export interface MetricQueryResolution {
  matched: boolean;
  ambiguous?: boolean;
  targetMetric?: CanonicalMetricId;
  category?: string;
  clarificationPrompt?: string;
  candidateMetrics?: string[];
  explanation?: string;
}

const DEFAULT_SCOPE = "environment_host = $1 (plus synced legacy fallback host when active)";
const DEFAULT_FRESHNESS = 'Oracle Fusion sync snapshot (target SLA <= 24h)';

export const METRIC_CATALOG: Record<CanonicalMetricId, MetricDefinition> = {
  TOTAL_USERS: {
    id: 'TOTAL_USERS',
    category: 'USERS',
    displayName: 'Total Identity Users',
    businessMeaning: 'Total synchronized Oracle Fusion identity user accounts in the active tenant scope.',
    inclusionRules: 'All user rows in oracle_raw_users matching active environment_host (regardless of active flag or role assignment).',
    exclusionRules: 'Users belonging to other unconnected Oracle Fusion environment hosts.',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ['COUNT(1) AS total_users'],
    joins: [],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'IAM Governance Team',
    valueKey: 'totalUsers',
    aliases: ['USERS', 'USER_COUNT', 'ALL_USERS', 'HEADCOUNT']
  },
  ACTIVE_USERS: {
    id: 'ACTIVE_USERS',
    category: 'USERS',
    displayName: 'Active Users',
    businessMeaning: 'Oracle Fusion identity accounts currently marked active/enabled.',
    inclusionRules: 'oracle_raw_users rows where is_active IS TRUE.',
    exclusionRules: 'Inactive/disabled accounts (is_active IS FALSE or NULL).',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ['COUNT(1) FILTER (WHERE is_active IS TRUE) AS active_users'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'is_active IS TRUE'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'IAM Governance Team',
    valueKey: 'activeUsers',
    denominatorKey: 'totalUsers',
    aliases: ['ENABLED_USERS']
  },
  INACTIVE_USERS: {
    id: 'INACTIVE_USERS',
    category: 'USERS',
    displayName: 'Inactive / Dormant Users',
    businessMeaning: 'Oracle Fusion identity accounts marked inactive/disabled.',
    inclusionRules: 'oracle_raw_users rows where is_active IS FALSE.',
    exclusionRules: 'Active user accounts (is_active IS TRUE).',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ['COUNT(1) FILTER (WHERE is_active IS FALSE) AS inactive_users'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'is_active IS FALSE'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'IAM Governance Team',
    valueKey: 'inactiveUsers',
    denominatorKey: 'totalUsers',
    aliases: ['DORMANT_USERS', 'DISABLED_USERS']
  },
  MULTIPLE_ROLE_USERS: {
    id: 'MULTIPLE_ROLE_USERS',
    category: 'USERS',
    displayName: 'Users with Multiple Roles',
    businessMeaning: 'Users holding more than one distinct assigned Oracle Fusion security role.',
    inclusionRules: 'oracle_raw_users rows where assigned_roles_count > 1 (deduplicated assigned role memberships >= 2).',
    exclusionRules: 'Users with 0 roles or exactly 1 role.',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ['COUNT(1) FILTER (WHERE assigned_roles_count > 1) AS multiple_role_users'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'assigned_roles_count > 1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'SoD & Risk Compliance Team',
    valueKey: 'multipleRoleUsersCount',
    denominatorKey: 'totalUsers',
    aliases: ['MULTI_ROLE_USERS', 'USERS_WITH_MULTIPLE_ROLES']
  },
  SINGLE_ROLE_USERS: {
    id: 'SINGLE_ROLE_USERS',
    category: 'USERS',
    displayName: 'Single-Role Users',
    businessMeaning: 'Users holding exactly one assigned Oracle Fusion security role.',
    inclusionRules: 'oracle_raw_users rows where assigned_roles_count = 1.',
    exclusionRules: 'Users with 0 roles or 2+ roles.',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ['COUNT(1) FILTER (WHERE assigned_roles_count = 1) AS single_role_users'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'assigned_roles_count = 1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'IAM Governance Team',
    valueKey: 'singleRoleUsersCount',
    denominatorKey: 'totalUsers',
    aliases: ['ONE_ROLE_USERS']
  },
  USERS_WITHOUT_ROLES: {
    id: 'USERS_WITHOUT_ROLES',
    category: 'USERS',
    displayName: 'Users Without Assigned Roles',
    businessMeaning: 'Identity accounts that currently have zero assigned security roles.',
    inclusionRules: 'oracle_raw_users rows where assigned_roles_count = 0.',
    exclusionRules: 'Users holding 1 or more security roles.',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ['COUNT(1) FILTER (WHERE assigned_roles_count = 0) AS users_without_roles'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'assigned_roles_count = 0'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'IAM Governance Team',
    valueKey: 'usersWithoutRolesCount',
    denominatorKey: 'totalUsers',
    aliases: ['NO_ROLES', 'WITHOUT_ROLES', 'NO_ROLE_USERS', 'UNASSIGNED_USERS']
  },
  SECURITY_ADMINS: {
    id: 'SECURITY_ADMINS',
    category: 'USERS',
    displayName: 'Security Administrators',
    businessMeaning: 'Privileged identities holding Security Administrator or IT Security Manager access.',
    inclusionRules: "oracle_raw_users rows where role_names_text matches '%Security Administrator%' OR '%IT Security Manager%'.",
    exclusionRules: 'Standard non-security-administrative functional users.',
    sourceTables: ['oracle_raw_users'],
    sourceFields: ["COUNT(1) FILTER (WHERE role_names_text ILIKE '%Security Administrator%' OR role_names_text ILIKE '%IT Security Manager%') AS security_admins"],
    joins: [],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Privileged Access Governance',
    valueKey: 'securityAdminsCount',
    denominatorKey: 'totalUsers',
    aliases: ['ADMINS', 'ADMIN_USERS', 'SECURITY_ADMINISTRATORS']
  },
  TOTAL_ROLES: {
    id: 'TOTAL_ROLES',
    category: 'ROLES',
    displayName: 'Total Security Roles',
    businessMeaning: 'Total synchronized Oracle Fusion security roles across all categories.',
    inclusionRules: 'All role rows in oracle_raw_roles matching active environment_host (Duty, Job, Abstract, Data, GRC, Other).',
    exclusionRules: 'Roles belonging to unconnected Oracle environments.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ['COUNT(1) AS total_roles'],
    joins: [],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'totalRoles',
    aliases: ['ROLES', 'ROLE_COUNT', 'ALL_ROLES']
  },
  DUTY_ROLES: {
    id: 'DUTY_ROLES',
    category: 'ROLES',
    displayName: 'Duty Roles',
    businessMeaning: 'Modular functional privilege bundles inherited by Job/Abstract roles.',
    inclusionRules: "oracle_raw_roles rows where category = 'Duty'.",
    exclusionRules: 'Job, Abstract, Data, GRC, and uncategorized roles.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ["COUNT(1) FILTER (WHERE category = 'Duty') AS duty_roles"],
    joins: [],
    defaultFilters: ['environment_host = $1', "category = 'Duty'"],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'dutyRolesCount',
    denominatorKey: 'totalRoles',
    aliases: ['DUTY']
  },
  JOB_ROLES: {
    id: 'JOB_ROLES',
    category: 'ROLES',
    displayName: 'Job Roles',
    businessMeaning: 'Business personae roles directly assignable to users.',
    inclusionRules: "oracle_raw_roles rows where category = 'Job'.",
    exclusionRules: 'Duty, Abstract, Data, GRC, and uncategorized roles.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ["COUNT(1) FILTER (WHERE category = 'Job') AS job_roles"],
    joins: [],
    defaultFilters: ['environment_host = $1', "category = 'Job'"],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'jobRolesCount',
    denominatorKey: 'totalRoles',
    aliases: ['JOB']
  },
  ABSTRACT_ROLES: {
    id: 'ABSTRACT_ROLES',
    category: 'ROLES',
    displayName: 'Abstract Roles',
    businessMeaning: 'Baseline enterprise worker personae (e.g., Employee, Line Manager).',
    inclusionRules: "oracle_raw_roles rows where category = 'Abstract'.",
    exclusionRules: 'Duty, Job, Data, GRC, and uncategorized roles.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ["COUNT(1) FILTER (WHERE category = 'Abstract') AS abstract_roles"],
    joins: [],
    defaultFilters: ['environment_host = $1', "category = 'Abstract'"],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'abstractRolesCount',
    denominatorKey: 'totalRoles',
    aliases: ['ABSTRACT']
  },
  DATA_ROLES: {
    id: 'DATA_ROLES',
    category: 'ROLES',
    displayName: 'Data Roles',
    businessMeaning: 'Job roles scoped by specific business units, ledgers, or security dimensions.',
    inclusionRules: "oracle_raw_roles rows where category = 'Data'.",
    exclusionRules: 'Duty, Job, Abstract, GRC, and uncategorized roles.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ["COUNT(1) FILTER (WHERE category = 'Data') AS data_roles"],
    joins: [],
    defaultFilters: ['environment_host = $1', "category = 'Data'"],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'dataRolesCount',
    denominatorKey: 'totalRoles',
    aliases: ['DATA']
  },
  GRC_ROLES: {
    id: 'GRC_ROLES',
    category: 'ROLES',
    displayName: 'GRC / High-Risk Administrative Roles',
    businessMeaning: 'Governance, Risk & Compliance administrative/auditor roles.',
    inclusionRules: "oracle_raw_roles rows where category = 'GRC'.",
    exclusionRules: 'Duty, Job, Abstract, Data, and uncategorized roles.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ["COUNT(1) FILTER (WHERE category = 'GRC') AS grc_roles"],
    joins: [],
    defaultFilters: ['environment_host = $1', "category = 'GRC'"],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Compliance Governance',
    valueKey: 'grcRolesCount',
    denominatorKey: 'totalRoles',
    aliases: ['GRC']
  },
  ROLES_WITHOUT_USERS: {
    id: 'ROLES_WITHOUT_USERS',
    category: 'ROLES',
    displayName: 'Unassigned / Unused Roles',
    businessMeaning: 'Security roles configured in the catalog with zero assigned member users.',
    inclusionRules: 'oracle_raw_roles rows where COALESCE(member_count, 0) = 0.',
    exclusionRules: 'Roles assigned to 1 or more users.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ['COUNT(1) FILTER (WHERE COALESCE(member_count, 0) = 0) AS roles_without_users'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'COALESCE(member_count, 0) = 0'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'rolesWithoutUsersCount',
    denominatorKey: 'totalRoles',
    aliases: ['UNUSED_ROLES', 'UNASSIGNED_ROLES']
  },
  ROLES_WITHOUT_PRIVILEGES: {
    id: 'ROLES_WITHOUT_PRIVILEGES',
    category: 'ROLES',
    displayName: 'Roles Without Privileges',
    businessMeaning: 'Security roles that have no functional privileges assigned (directly or inherited).',
    inclusionRules: 'Roles catalog entries (oracleService.getRoles) whose role code has no oracle_role_privilege_summary row with total_count > 0. Same calculation as the dashboard card (oracleService.countRolesWithoutPrivileges).',
    exclusionRules: 'Roles that have at least one privilege.',
    sourceTables: ['roles catalog', 'oracle_role_privilege_summary'],
    sourceFields: ['case-insensitive role_code match where total_count > 0'],
    joins: ['anti-join on LOWER(TRIM(role_code))'],
    defaultFilters: [],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'rolesWithoutPrivilegesCount',
    denominatorKey: 'totalRoles',
    aliases: []
  },
  ROLES_WITH_USERS: {
    id: 'ROLES_WITH_USERS',
    category: 'ROLES',
    displayName: 'Assigned Roles',
    businessMeaning: 'Security roles currently assigned to at least one user.',
    inclusionRules: 'oracle_raw_roles rows where COALESCE(member_count, 0) > 0.',
    exclusionRules: 'Orphan/unused roles with member_count = 0.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ['COUNT(1) FILTER (WHERE COALESCE(member_count, 0) > 0) AS roles_with_users'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'COALESCE(member_count, 0) > 0'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'rolesWithUsersCount',
    denominatorKey: 'totalRoles',
    aliases: ['ASSIGNED_ROLES']
  },
  ROLE_CATEGORIES: {
    id: 'ROLE_CATEGORIES',
    category: 'ROLES',
    displayName: 'Role Category Distribution',
    businessMeaning: 'Breakdown of all security roles across Duty, Job, Abstract, Data, and GRC categories.',
    inclusionRules: 'All rows in oracle_raw_roles partitioned by category column.',
    exclusionRules: 'None within tenant scope.',
    sourceTables: ['oracle_raw_roles'],
    sourceFields: ['category', 'COUNT(1)'],
    joins: [],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'RBAC Architecture Team',
    valueKey: 'totalRoles',
    aliases: ['ROLE_DISTRIBUTION', 'TYPES_OF_ROLES']
  },
  TOTAL_CONTROLS: {
    id: 'TOTAL_CONTROLS',
    category: 'CONTROLS',
    displayName: 'Total Advanced Controls',
    businessMeaning: 'Total configured Oracle Risk Management Advanced Controls (Access + Transaction).',
    inclusionRules: 'Distinct controls synchronized in oracle_raw_controls / oracle_control_incidents.',
    exclusionRules: 'Deleted or unsynchronized external controls.',
    sourceTables: ['oracle_raw_controls', 'oracle_control_incidents'],
    sourceFields: ['COUNT(DISTINCT control_id)', 'Type', 'Status'],
    joins: ['LEFT JOIN oracle_control_incidents ON control_id'],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'totalControls',
    aliases: ['CONTROLS', 'ALL_CONTROLS']
  },
  CONTROLS_WITHOUT_INCIDENTS: {
    id: 'CONTROLS_WITHOUT_INCIDENTS',
    category: 'CONTROLS',
    displayName: 'Controls With Zero Incidents',
    businessMeaning: 'Advanced Controls that have not produced any incidents.',
    inclusionRules: 'Synced controls whose oracle_control_incidents.total_incidents is 0 or that have no incident row.',
    exclusionRules: 'Controls with at least one incident.',
    sourceTables: ['oracle_raw_controls', 'oracle_control_incidents'],
    sourceFields: ['totalControls - COUNT(*) FILTER (WHERE total_incidents > 0)'],
    joins: ['LEFT JOIN oracle_control_incidents ON control_id'],
    defaultFilters: [],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'controlsWithoutIncidents',
    denominatorKey: 'totalControls',
    aliases: ['CONTROLS_WITH_ZERO_INCIDENTS', 'CONTROLS_WITH_NO_INCIDENTS']
  },
  CONTROLS_WITH_INCIDENTS: {
    id: 'CONTROLS_WITH_INCIDENTS',
    category: 'CONTROLS',
    displayName: 'Controls With Incidents',
    businessMeaning: 'Advanced Controls that have produced at least one incident.',
    inclusionRules: 'oracle_control_incidents rows with total_incidents > 0.',
    exclusionRules: 'Controls with zero incidents.',
    sourceTables: ['oracle_control_incidents'],
    sourceFields: ['COUNT(*) FILTER (WHERE total_incidents > 0)'],
    joins: [],
    defaultFilters: [],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'controlsWithIncidents',
    denominatorKey: 'totalControls',
    aliases: []
  },
  ACCESS_CONTROLS: {
    id: 'ACCESS_CONTROLS',
    category: 'CONTROLS',
    displayName: 'Access Controls',
    businessMeaning: 'Configured Segregation of Duties / Access Controls (Type = 173).',
    inclusionRules: "Controls whose Type / ControlType equals 173 ('Access Control').",
    exclusionRules: 'Transaction Controls (Type = 174).',
    sourceTables: ['oracle_raw_controls', 'oracle_control_incidents'],
    sourceFields: ['Type', 'Status'],
    joins: ['LEFT JOIN oracle_control_incidents ON control_id'],
    defaultFilters: ['environment_host = $1', 'type = 173'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'accessControls',
    denominatorKey: 'totalControls',
    aliases: []
  },
  TRANSACTION_CONTROLS: {
    id: 'TRANSACTION_CONTROLS',
    category: 'CONTROLS',
    displayName: 'Transaction Controls',
    businessMeaning: 'Configured Transaction / Payables / Ledger controls (Type = 174).',
    inclusionRules: "Controls whose Type / ControlType equals 174 ('Transaction Control').",
    exclusionRules: 'Access Controls (Type = 173).',
    sourceTables: ['oracle_raw_controls', 'oracle_control_incidents'],
    sourceFields: ['Type', 'Status'],
    joins: ['LEFT JOIN oracle_control_incidents ON control_id'],
    defaultFilters: ['environment_host = $1', 'type = 174'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'transactionControls',
    denominatorKey: 'totalControls',
    aliases: ['TX_CONTROLS']
  },
  TOTAL_INCIDENTS: {
    id: 'TOTAL_INCIDENTS',
    category: 'INCIDENTS',
    displayName: 'Total Risk Incidents',
    businessMeaning: 'Cumulative incident violations detected across all synchronized Advanced Controls.',
    inclusionRules: 'SUM(total_incidents) across all controls in oracle_control_incidents for tenant host.',
    exclusionRules: 'Duplicate summary rows from alternate hosts.',
    sourceTables: ['oracle_control_incidents', 'oracle_raw_controls'],
    sourceFields: ['total_incidents', 'assigned_incidents', 'accepted_incidents', 'remediate_incidents', 'resolved_incidents'],
    joins: ['control_id -> oracle_raw_controls.id'],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'totalIncidents',
    aliases: ['INCIDENTS', 'ALL_INCIDENTS']
  },
  ACCESS_INCIDENTS: {
    id: 'ACCESS_INCIDENTS',
    category: 'INCIDENTS',
    displayName: 'Access Control Incidents',
    businessMeaning: 'Risk incidents originating from Access Controls (Type = 173).',
    inclusionRules: 'SUM(total_incidents) where matched control Type = 173.',
    exclusionRules: 'Transaction Control incidents (Type = 174).',
    sourceTables: ['oracle_control_incidents', 'oracle_raw_controls'],
    sourceFields: ['total_incidents', 'Type'],
    joins: ['control_id -> oracle_raw_controls.id'],
    defaultFilters: ['environment_host = $1', 'type = 173'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'accessIncidents',
    denominatorKey: 'totalIncidents',
    aliases: []
  },
  TRANSACTION_INCIDENTS: {
    id: 'TRANSACTION_INCIDENTS',
    category: 'INCIDENTS',
    displayName: 'Transaction Control Incidents',
    businessMeaning: 'Risk incidents originating from Transaction Controls (Type = 174).',
    inclusionRules: 'SUM(total_incidents) where matched control Type = 174.',
    exclusionRules: 'Access Control incidents (Type = 173).',
    sourceTables: ['oracle_control_incidents', 'oracle_raw_controls'],
    sourceFields: ['total_incidents', 'Type'],
    joins: ['control_id -> oracle_raw_controls.id'],
    defaultFilters: ['environment_host = $1', 'type = 174'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'transactionIncidents',
    denominatorKey: 'totalIncidents',
    aliases: ['TX_INCIDENTS']
  },
  ASSIGNED_INCIDENTS: {
    id: 'ASSIGNED_INCIDENTS',
    category: 'INCIDENTS',
    displayName: 'Assigned / Open Incidents',
    businessMeaning: 'Control incidents currently in Assigned status awaiting remediation or disposition.',
    inclusionRules: 'SUM(assigned_incidents), falling back to GREATEST(0, total - accepted - remediate - resolved) when column is zeroed.',
    exclusionRules: 'Accepted, In Remediation, and Resolved incidents.',
    sourceTables: ['oracle_control_incidents'],
    sourceFields: ['assigned_incidents', 'total_incidents', 'accepted_incidents', 'remediate_incidents', 'resolved_incidents'],
    joins: [],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Risk & Controls Team',
    valueKey: 'assignedIncidents',
    denominatorKey: 'totalIncidents',
    aliases: ['OPEN_INCIDENTS']
  },
  TOTAL_AUDIT_EVENTS: {
    id: 'TOTAL_AUDIT_EVENTS',
    category: 'AUDIT',
    displayName: 'Total Recorded Audit Events',
    businessMeaning: 'Count of Oracle Fusion configuration/audit trail events stored in PostgreSQL.',
    inclusionRules: 'Rows in oracle_raw_audit_records within optional normalized [fromDate, toDate] UTC boundary.',
    exclusionRules: 'Events outside requested UTC date bounds or alternate hosts.',
    sourceTables: ['oracle_raw_audit_records'],
    sourceFields: ['COUNT(1) AS total_audit_events', 'event_timestamp'],
    joins: [],
    defaultFilters: ['environment_host = $1', 'optional event_timestamp BETWEEN $fromDate AND $toDate'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: 'Continuous / on-demand audit vault sync',
    owner: 'Audit Compliance Team',
    valueKey: 'auditEventsCount',
    aliases: ['AUDIT_EVENTS', 'AUDIT_EVENT_COUNT']
  },
  OVERVIEW: {
    id: 'OVERVIEW',
    category: 'OVERVIEW',
    displayName: 'Security Posture Overview',
    businessMeaning: 'Comprehensive summary across users, role hierarchy distribution, controls, incidents, and audit events.',
    inclusionRules: 'Combined authoritative counts across identity, role, control, incident, and audit repositories.',
    exclusionRules: 'None within tenant scope.',
    sourceTables: ['oracle_raw_users', 'oracle_raw_roles', 'oracle_control_incidents', 'oracle_raw_controls', 'oracle_raw_audit_records'],
    sourceFields: ['totalUsers', 'totalRoles', 'totalControls', 'totalIncidents', 'auditEventsCount'],
    joins: [],
    defaultFilters: ['environment_host = $1'],
    scope: DEFAULT_SCOPE,
    freshnessExpectation: DEFAULT_FRESHNESS,
    owner: 'Security Governance Team',
    valueKey: 'totalUsers',
    aliases: ['SECURITY_OVERVIEW', 'SUMMARY', 'POSTURE']
  }
};

// Reverse alias index built once from METRIC_CATALOG
const ALIAS_TO_CANONICAL: Record<string, CanonicalMetricId> = {};
for (const def of Object.values(METRIC_CATALOG)) {
  ALIAS_TO_CANONICAL[def.id] = def.id;
  for (const alias of def.aliases) {
    ALIAS_TO_CANONICAL[alias.toUpperCase()] = def.id;
  }
}

export const VALID_TARGET_METRICS = new Set<string>(Object.keys(ALIAS_TO_CANONICAL));

export function resolveCanonicalMetricId(rawMetric?: string | null): CanonicalMetricId | undefined {
  if (!rawMetric) return undefined;
  const key = String(rawMetric).trim().toUpperCase().replace(/[\s-]+/g, '_');
  return ALIAS_TO_CANONICAL[key];
}

export function getMetricDefinition(metricId?: string | null): MetricDefinition | undefined {
  const canonical = resolveCanonicalMetricId(metricId);
  return canonical ? METRIC_CATALOG[canonical] : undefined;
}

/**
 * Validates and normalizes date boundary filters (`YYYY-MM-DD` or ISO-8601)
 * to strict inclusive UTC timestamps `[00:00:00.000Z, 23:59:59.999Z]`.
 */
export function normalizeDateBoundaryFilter(input?: {
  fromDate?: unknown;
  toDate?: unknown;
  startDate?: unknown;
  endDate?: unknown;
}): NormalizedDateBoundaryResult {
  const rawFrom = input?.fromDate ?? input?.startDate;
  const rawTo = input?.toDate ?? input?.endDate;

  const parseBound = (raw: unknown, isEndOfDay: boolean): { ok: boolean; dateStr?: string; iso?: string; reason?: string } => {
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return { ok: true };
    }
    const text = String(raw).trim();
    const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (ymdMatch) {
      const year = Number(ymdMatch[1]);
      const month = Number(ymdMatch[2]);
      const day = Number(ymdMatch[3]);
      const dt = new Date(Date.UTC(year, month - 1, day, isEndOfDay ? 23 : 0, isEndOfDay ? 59 : 0, isEndOfDay ? 59 : 0, isEndOfDay ? 999 : 0));
      if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        return { ok: false, reason: `Invalid calendar date "${text}".` };
      }
      return { ok: true, dateStr: text, iso: dt.toISOString() };
    }

    // Strict ISO timestamp check (no arbitrary SQL tokens allowed)
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
      return { ok: false, reason: `Malformed date boundary "${text}". Use YYYY-MM-DD or ISO-8601.` };
    }
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, reason: `Unparseable date boundary "${text}".` };
    }
    return { ok: true, dateStr: parsed.toISOString().slice(0, 10), iso: parsed.toISOString() };
  };

  const fromParsed = parseBound(rawFrom, false);
  if (!fromParsed.ok) {
    return { valid: false, reason: fromParsed.reason, parameterizedBindings: [null, null] };
  }

  const toParsed = parseBound(rawTo, true);
  if (!toParsed.ok) {
    return { valid: false, reason: toParsed.reason, parameterizedBindings: [null, null] };
  }

  if (fromParsed.iso && toParsed.iso && fromParsed.iso > toParsed.iso) {
    return {
      valid: false,
      reason: `Invalid date range: fromDate (${fromParsed.dateStr}) cannot be after toDate (${toParsed.dateStr}).`,
      parameterizedBindings: [null, null]
    };
  }

  return {
    valid: true,
    fromDate: fromParsed.dateStr,
    toDate: toParsed.dateStr,
    fromDateIso: fromParsed.iso,
    toDateIso: toParsed.iso,
    parameterizedBindings: [fromParsed.iso || null, toParsed.iso || null]
  };
}

/**
 * Deterministically maps natural-language metric questions & paraphrases
 * to canonical metrics, returning an explicit clarification request if
 * ambiguous (instead of guessing or sending known metrics to LLM SQL).
 */
export function resolveMetricFromQuery(message: string): MetricQueryResolution {
  const cleanLower = String(message || '').trim().toLowerCase();
  if (!cleanLower) return { matched: false };

  // Never hijack audit trail scoped filtering, hierarchy traversal, person numbers, or specific control/incident details
  const isAuditScopedQuery =
    cleanLower.includes('payables') ||
    cleanLower.includes('general ledger') ||
    cleanLower.includes('last week') ||
    cleanLower.includes('one week') ||
    cleanLower.includes('01-09-26') ||
    cleanLower.includes('audit policies') ||
    cleanLower.includes('audit trail') ||
    cleanLower.includes('inserts and deletions');

  if (isAuditScopedQuery || cleanLower.includes('person number') || cleanLower.includes('hierarchy')) {
    return { matched: false };
  }

  const hasCountIntent =
    /\b(?:count|counts|how\s+many|number\s+of|total\s+number|total\s+count|total|distribution|breakdown|percentage|share|volume|summary\s+of)\b/i.test(cleanLower) ||
    cleanLower.includes('statistics') ||
    (cleanLower.includes('dashboard') && !cleanLower.includes('risk')) ||
    cleanLower.includes('role distribution') ||
    cleanLower.includes('user distribution');

  if (!hasCountIntent) {
    return { matched: false };
  }

  const mentionsDuty = cleanLower.includes('duty');
  const mentionsJob = cleanLower.includes('job');
  const mentionsData = cleanLower.includes('data role') || cleanLower.includes('data roles') || (cleanLower.includes('data') && cleanLower.includes('role'));
  const mentionsAbstract = cleanLower.includes('abstract');
  const mentionsGrc = cleanLower.includes('grc');
  const mentionsUsers = /\busers?\b|\bidentit(?:y|ies)\b|\baccounts?\b/i.test(cleanLower);
  const mentionsRoles = /\broles?\b/i.test(cleanLower);
  const mentionsAudit =
    cleanLower.includes('audit event') ||
    cleanLower.includes('audit events') ||
    cleanLower.includes('audit record') ||
    cleanLower.includes('audit records') ||
    cleanLower.includes('audit log') ||
    cleanLower.includes('audit logs') ||
    cleanLower.includes('audit volume') ||
    (cleanLower.includes('audit') && (cleanLower.includes('event') || cleanLower.includes('record') || cleanLower.includes('log') || cleanLower.includes('total') || cleanLower.includes('count')));
  const mentionsIncidents = /\bincidents?\b|\bviolations?\b/i.test(cleanLower);
  const mentionsControls = /\bcontrols?\b/i.test(cleanLower);
  const mentionsCerts = /\bcertifications?\b/i.test(cleanLower);
  const mentionsAccess = cleanLower.includes('access');
  const mentionsTx = cleanLower.includes('transaction') || /\btx\b/.test(cleanLower);

  // Ambiguous phrasing guards (only when user omitted the subject entity!)
  if (
    (/\bunassigned\b/.test(cleanLower) && !mentionsUsers && !mentionsRoles) ||
    (/\bwithout\s+assignments?\b/.test(cleanLower) && !mentionsUsers && !mentionsRoles)
  ) {
    return {
      matched: true,
      ambiguous: true,
      candidateMetrics: ['USERS_WITHOUT_ROLES', 'ROLES_WITHOUT_USERS'],
      clarificationPrompt:
        'Your request asks for "unassigned" counts without specifying the entity. Did you mean **Users Without Assigned Roles** (`USERS_WITHOUT_ROLES`) or **Roles Without Assigned Users** (`ROLES_WITHOUT_USERS`)?'
    };
  }

  if (
    /\bactive\b/.test(cleanLower) &&
    !mentionsUsers &&
    !mentionsRoles &&
    !mentionsControls &&
    !mentionsCerts
  ) {
    return {
      matched: true,
      ambiguous: true,
      candidateMetrics: ['ACTIVE_USERS', 'TOTAL_CONTROLS'],
      clarificationPrompt:
        'Please clarify which **active** count you want: **Active Users**, **Active Controls**, or **Active Certifications**.'
    };
  }

  if (mentionsControls && mentionsIncidents) {
    if (/\bcontrols?\b.*\b(?:with\s+(?:zero|no|0)|without(?:\s+any)?|having\s+(?:zero|no|0)|that\s+(?:have|has)\s+(?:zero|no|0)|that\s+(?:do\s*n[o']?t|don'?t|does\s*n[o']?t)\s+have(?:\s+any)?|(?:zero|no|0))\s+incidents?\b|\bincident[\s-]*free\s+controls?\b/.test(cleanLower)) {
      return { matched: true, targetMetric: 'CONTROLS_WITHOUT_INCIDENTS', explanation: 'Resolved canonical metric CONTROLS_WITHOUT_INCIDENTS.' };
    }
    if (/\bcontrols?\s+(?:with|having|that\s+(?:have|has|raised|produced|generated))\s+(?:at\s+least\s+one\s+|any\s+|some\s+)?incidents?\b/.test(cleanLower) && !/\b(?:most|top|highest|count\s+of\s+incidents|how\s+many\s+incidents)\b/.test(cleanLower)) {
      return { matched: true, targetMetric: 'CONTROLS_WITH_INCIDENTS', explanation: 'Resolved canonical metric CONTROLS_WITH_INCIDENTS.' };
    }
  }
  if (cleanLower.includes('assigned incident') || (cleanLower.includes('assigned') && mentionsIncidents)) {
    return { matched: true, targetMetric: 'ASSIGNED_INCIDENTS', explanation: 'Resolved canonical metric ASSIGNED_INCIDENTS.' };
  }
  if (cleanLower.includes('transaction control') && mentionsIncidents) {
    return { matched: true, targetMetric: 'TRANSACTION_INCIDENTS', explanation: 'Resolved canonical metric TRANSACTION_INCIDENTS.' };
  }
  if (cleanLower.includes('types of role') || cleanLower.includes('tyoes of role') || ((cleanLower.includes('types') || cleanLower.includes('tyoes')) && mentionsRoles)) {
    return { matched: true, targetMetric: 'ROLE_CATEGORIES', explanation: 'Resolved canonical metric ROLE_CATEGORIES.' };
  }
  if (cleanLower.includes('all controls') || (cleanLower.includes('control') && cleanLower.includes('all'))) {
    return { matched: true, targetMetric: 'TOTAL_CONTROLS', explanation: 'Resolved canonical metric TOTAL_CONTROLS.' };
  }
  if (mentionsAudit) {
    return { matched: true, targetMetric: 'TOTAL_AUDIT_EVENTS', explanation: 'Resolved canonical metric TOTAL_AUDIT_EVENTS.' };
  }
  if (mentionsIncidents) {
    const m: CanonicalMetricId = mentionsAccess ? 'ACCESS_INCIDENTS' : mentionsTx ? 'TRANSACTION_INCIDENTS' : 'TOTAL_INCIDENTS';
    return { matched: true, targetMetric: m, explanation: `Resolved canonical metric ${m}.` };
  }
  if (mentionsControls) {
    const m: CanonicalMetricId = mentionsAccess ? 'ACCESS_CONTROLS' : mentionsTx ? 'TRANSACTION_CONTROLS' : 'TOTAL_CONTROLS';
    return { matched: true, targetMetric: m, explanation: `Resolved canonical metric ${m}.` };
  }
  if (mentionsDuty) {
    return { matched: true, targetMetric: 'DUTY_ROLES', category: 'Duty', explanation: 'Resolved canonical metric DUTY_ROLES.' };
  }
  if (mentionsJob) {
    return { matched: true, targetMetric: 'JOB_ROLES', category: 'Job', explanation: 'Resolved canonical metric JOB_ROLES.' };
  }
  if (mentionsData) {
    return { matched: true, targetMetric: 'DATA_ROLES', category: 'Data', explanation: 'Resolved canonical metric DATA_ROLES.' };
  }
  if (mentionsAbstract) {
    return { matched: true, targetMetric: 'ABSTRACT_ROLES', category: 'Abstract', explanation: 'Resolved canonical metric ABSTRACT_ROLES.' };
  }
  if (mentionsGrc) {
    return { matched: true, targetMetric: 'GRC_ROLES', category: 'GRC', explanation: 'Resolved canonical metric GRC_ROLES.' };
  }
  if (
    cleanLower.includes('multiple role') ||
    cleanLower.includes('multi-role') ||
    cleanLower.includes('multi role') ||
    cleanLower.includes('more than one role') ||
    cleanLower.includes('two or more roles') ||
    cleanLower.includes('2 or more roles') ||
    cleanLower.includes('2+ roles') ||
    cleanLower.includes('at least two roles')
  ) {
    return { matched: true, targetMetric: 'MULTIPLE_ROLE_USERS', explanation: 'Resolved canonical metric MULTIPLE_ROLE_USERS.' };
  }
  if (
    cleanLower.includes('without role') ||
    cleanLower.includes('without roles') ||
    cleanLower.includes('no role') ||
    cleanLower.includes('no roles') ||
    cleanLower.includes('zero role') ||
    cleanLower.includes('zero roles') ||
    cleanLower.includes('lacking role') ||
    cleanLower.includes('lacking any role') ||
    cleanLower.includes('unassigned user') ||
    cleanLower.includes('unassigned users')
  ) {
    return { matched: true, targetMetric: 'USERS_WITHOUT_ROLES', explanation: 'Resolved canonical metric USERS_WITHOUT_ROLES.' };
  }
  if (cleanLower.includes('single role') || cleanLower.includes('single-role') || cleanLower.includes('only one role') || cleanLower.includes('exactly one role') || cleanLower.includes('1 role')) {
    return { matched: true, targetMetric: 'SINGLE_ROLE_USERS', explanation: 'Resolved canonical metric SINGLE_ROLE_USERS.' };
  }
  if (cleanLower.includes('security admin') || cleanLower.includes('security administrator') || cleanLower.includes('admin user') || cleanLower.includes('admin users')) {
    return { matched: true, targetMetric: 'SECURITY_ADMINS', explanation: 'Resolved canonical metric SECURITY_ADMINS.' };
  }
  if (cleanLower.includes('inactive user') || cleanLower.includes('inactive users') || cleanLower.includes('dormant user') || cleanLower.includes('dormant users') || cleanLower.includes('disabled user')) {
    return { matched: true, targetMetric: 'INACTIVE_USERS', explanation: 'Resolved canonical metric INACTIVE_USERS.' };
  }
  if (cleanLower.includes('active user') || cleanLower.includes('active users') || cleanLower.includes('enabled user')) {
    return { matched: true, targetMetric: 'ACTIVE_USERS', explanation: 'Resolved canonical metric ACTIVE_USERS.' };
  }
  if (
    cleanLower.includes('roles without user') ||
    cleanLower.includes('roles without users') ||
    cleanLower.includes('unassigned role') ||
    cleanLower.includes('unassigned roles') ||
    cleanLower.includes('unused role') ||
    cleanLower.includes('unused roles') ||
    cleanLower.includes('orphan role')
  ) {
    return { matched: true, targetMetric: 'ROLES_WITHOUT_USERS', explanation: 'Resolved canonical metric ROLES_WITHOUT_USERS.' };
  }
  if (cleanLower.includes('roles without privilege') || cleanLower.includes('roles without privileges') || cleanLower.includes('roles with no privilege') || cleanLower.includes('roles that do not have') && cleanLower.includes('privilege') || cleanLower.includes('roles that dont have') && cleanLower.includes('privilege') || cleanLower.includes('roles that donot have') && cleanLower.includes('privilege')) {
    return { matched: true, targetMetric: 'ROLES_WITHOUT_PRIVILEGES', explanation: 'Resolved canonical metric ROLES_WITHOUT_PRIVILEGES.' };
  }
  if (cleanLower.includes('roles with user') || cleanLower.includes('roles with users') || cleanLower.includes('assigned role') || cleanLower.includes('assigned roles') || cleanLower.includes('used role')) {
    return { matched: true, targetMetric: 'ROLES_WITH_USERS', explanation: 'Resolved canonical metric ROLES_WITH_USERS.' };
  }
  if (mentionsUsers) {
    return { matched: true, targetMetric: 'TOTAL_USERS', explanation: 'Resolved canonical metric TOTAL_USERS.' };
  }
  if (mentionsRoles) {
    return { matched: true, targetMetric: 'TOTAL_ROLES', explanation: 'Resolved canonical metric TOTAL_ROLES.' };
  }

  // Generic overview stats prompt
  if (cleanLower.includes('statistics') || cleanLower.includes('dashboard') || cleanLower.includes('security posture') || cleanLower.includes('overview')) {
    return { matched: true, targetMetric: 'OVERVIEW', explanation: 'Resolved canonical metric OVERVIEW.' };
  }

  // Completely generic "what is the count?" with no entity
  if (/^\s*(?:what\s+is\s+the\s+count|give\s+me\s+(?:the\s+)?(?:total|count)|how\s+many\??)\s*$/i.test(cleanLower)) {
    return {
      matched: true,
      ambiguous: true,
      candidateMetrics: ['TOTAL_USERS', 'TOTAL_ROLES', 'TOTAL_CONTROLS', 'TOTAL_INCIDENTS', 'TOTAL_AUDIT_EVENTS'],
      clarificationPrompt:
        'Which security metric count would you like? Supported categories include **Users** (e.g., total, multi-role, without roles), **Roles** (Duty, Job, Abstract, Data, GRC), **Controls**, **Incidents**, or **Audit Events**.'
    };
  }

  return { matched: true, targetMetric: 'OVERVIEW', explanation: 'Resolved canonical metric OVERVIEW.' };
}

export function buildMetricProvenanceAndReconciliation(
  stats: Record<string, any>,
  rawMetric?: string,
  meta?: { dataSource?: string; snapshotAsOf?: string; fromDate?: string; toDate?: string }
) {
  const canonicalMetric: CanonicalMetricId = resolveCanonicalMetricId(rawMetric) || 'OVERVIEW';
  const def = METRIC_CATALOG[canonicalMetric];
  const n = (k?: string): number => (k && typeof stats?.[k] === 'number' && !Number.isNaN(stats[k]) ? stats[k] : 0);

  const value = n(def.valueKey);
  const denominator = def.denominatorKey ? n(def.denominatorKey) : undefined;
  const percentage =
    denominator !== undefined && denominator > 0
      ? Number(((value / denominator) * 100).toFixed(2))
      : denominator === 0
        ? 0
        : undefined;

  const userPartitionSum =
    n('singleRoleUsersCount') + n('multipleRoleUsersCount') + n('usersWithoutRolesCount');
  const totalUsers = n('totalUsers');

  const roleCategorySum =
    n('dutyRolesCount') +
    n('jobRolesCount') +
    n('abstractRolesCount') +
    n('dataRolesCount') +
    n('grcRolesCount') +
    n('otherRolesCount');
  const totalRoles = n('totalRoles');

  const roleAssignmentSum = n('rolesWithUsersCount') + n('rolesWithoutUsersCount');
  const controlSum = n('accessControls') + n('transactionControls');
  const totalControls = n('totalControls');

  return {
    canonicalMetric,
    definition: {
      id: def.id,
      displayName: def.displayName,
      category: def.category,
      owner: def.owner,
      businessMeaning: def.businessMeaning,
      inclusionRules: def.inclusionRules,
      exclusionRules: def.exclusionRules,
      sourceTables: def.sourceTables,
      sourceFields: def.sourceFields,
      scope: def.scope,
      freshnessExpectation: def.freshnessExpectation
    },
    value,
    denominator,
    percentage,
    denominatorReconciliation: {
      userRolePartitionsSum: userPartitionSum,
      totalUsers,
      userRolePartitionsMatch: userPartitionSum === totalUsers,
      roleCategorySum,
      totalRoles,
      roleCategoriesMatch: roleCategorySum === totalRoles,
      roleAssignmentSum,
      roleAssignmentsMatch: roleAssignmentSum === totalRoles,
      controlTypesSum: controlSum,
      totalControls,
      controlTypesMatch: controlSum === totalControls
    },
    provenance: {
      dataSource: meta?.dataSource || 'PostgreSQL Authoritative Repository',
      snapshotAsOf: meta?.snapshotAsOf || new Date().toISOString(),
      evaluatedAt: new Date().toISOString(),
      filters: {
        fromDate: meta?.fromDate || null,
        toDate: meta?.toDate || null
      }
    }
  };
}
