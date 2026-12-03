/**
 * VEYRA-102: Independent SQL Verification & Deterministic Dataset Calculator
 *
 * Computes expected structured outcomes directly from `baseline_dataset.json`
 * using the exact aggregation, filtering, and counting logic of PostgreSQL queries.
 * Provides SQL verification queries for DBA / Audit SME sign-off so expected
 * figures are never magic constants or non-reusable sample numbers.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface BaselineDataset {
  datasetId: string;
  description: string;
  environmentHost: string;
  dataAsOf: string;
  staleDataAsOf: string;
  staleThresholdHours: number;
  users: any[];
  roles: any[];
  roleHierarchies: Record<string, any>;
  privileges: Array<{
    privilegeName: string;
    privilegeCode: string;
    roles: Array<{ roleName: string; roleCode: string }>;
    users: string[];
  }>;
  controls: any[];
  incidents: any[];
  auditRecords: any[];
  certifications: any[];
  certifierWorksheets: any[];
}

export interface ComputedBaselineTruth {
  dataAsOf: string;
  totalUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  multipleRoleUsersCount: number;
  singleRoleUsersCount: number;
  usersWithoutRolesCount: number;
  securityAdminsCount: number;
  totalRoles: number;
  dutyRolesCount: number;
  jobRolesCount: number;
  abstractRolesCount: number;
  dataRolesCount: number;
  grcRolesCount: number;
  totalControls: number;
  accessControls: number;
  transactionControls: number;
  activeControls: number;
  inactiveControls: number;
  totalIncidents: number;
  accessIncidents: number;
  transactionIncidents: number;
  assignedIncidents: number;
  acceptedIncidents: number;
  remediateIncidents: number;
  resolvedIncidents: number;
  totalAuditEvents: number;
  totalCertifications: number;
  activeCertifications: number;
  completedCertifications: number;
}

export const SQL_VERIFICATION_QUERIES: Record<string, {
  sourceTables: string[];
  sql: string;
  notes: string;
}> = {
  MULTIPLE_ROLE_USERS: {
    sourceTables: ['oracle_raw_users'],
    sql: `SELECT COUNT(1) FILTER (WHERE assigned_roles_count > 1) AS multiple_role_users,
       COUNT(1) FILTER (WHERE assigned_roles_count = 1) AS single_role_users,
       COUNT(1) FILTER (WHERE assigned_roles_count = 0) AS users_without_roles,
       COUNT(1) AS total_users
FROM oracle_raw_users
WHERE environment_host = $1;`,
    notes: 'assigned_roles_count is synchronized from SCIM user.assignedRoles JSON length.'
  },
  ROLE_CATEGORY_BREAKDOWN: {
    sourceTables: ['oracle_raw_roles'],
    sql: `SELECT COUNT(1) AS total_roles,
       COUNT(1) FILTER (WHERE category = 'Duty') AS duty_roles,
       COUNT(1) FILTER (WHERE category = 'Job') AS job_roles,
       COUNT(1) FILTER (WHERE category = 'Abstract') AS abstract_roles,
       COUNT(1) FILTER (WHERE category = 'Data') AS data_roles,
       COUNT(1) FILTER (WHERE category = 'GRC') AS grc_roles
FROM oracle_raw_roles
WHERE environment_host = $1;`,
    notes: 'Authoritative role catalog count across the 5 Oracle RBAC categories.'
  },
  USERS_BY_ROLE_AND: {
    sourceTables: ['oracle_raw_users'],
    sql: `SELECT username, display_name
FROM oracle_raw_users
WHERE environment_host = $1
  AND role_names_text ILIKE '%IT Security Manager%'
  AND role_names_text ILIKE '%Accounts Payable Manager%'
ORDER BY username ASC;`,
    notes: 'Intersection query (matchMode = AND) across multiple assigned roles.'
  },
  CONTROLS_AND_INCIDENTS: {
    sourceTables: ['oracle_raw_controls', 'oracle_control_incidents', 'oracle_incident_rows'],
    sql: `SELECT COUNT(DISTINCT c.control_id) AS total_controls,
       COUNT(DISTINCT c.control_id) FILTER (WHERE (c.raw_payload->>'Type')::int = 173) AS access_controls,
       COUNT(DISTINCT c.control_id) FILTER (WHERE (c.raw_payload->>'Type')::int = 174) AS transaction_controls,
       COALESCE(SUM(s.total_incidents), 0) AS total_incidents
FROM oracle_raw_controls c
LEFT JOIN oracle_control_incidents s
  ON s.control_id = c.control_id AND s.environment_host = c.environment_host
WHERE c.environment_host = $1;`,
    notes: 'Control type 173 = Access Control, 174 = Transaction Control.'
  },
  INCIDENTS_STATUS_FILTER: {
    sourceTables: ['oracle_incident_rows'],
    sql: `SELECT incident_id, control_id, global_user_name, status, state
FROM oracle_incident_rows
WHERE environment_host = $1
  AND control_id = $2
  AND status = $3
ORDER BY creation_date DESC;`,
    notes: 'Distinguishes genuine zero matches from failed DB queries.'
  },
  AUDIT_RECORDS_FILTER: {
    sourceTables: ['oracle_raw_audit_records'],
    sql: `SELECT COUNT(1) AS total_audit_events,
       COUNT(1) FILTER (WHERE product = 'General Ledger' AND event_type = 'UPDATE') AS gl_updates
FROM oracle_raw_audit_records
WHERE environment_host = $1;`,
    notes: 'Continuous audit trail records persisted by auditRawDbService.'
  },
  CERTIFICATIONS_AND_WORKSHEETS: {
    sourceTables: ['oracle_raw_access_certifications', 'oracle_raw_certifier_worksheets'],
    sql: `SELECT c.certification_id, c.certification_name, c.status,
       COUNT(w.id) FILTER (WHERE UPPER(w.action) = 'REVOKED') AS revoked_rows
FROM oracle_raw_access_certifications c
LEFT JOIN oracle_raw_certifier_worksheets w
  ON w.certification_id = c.certification_id
WHERE c.environment_host = $1
GROUP BY c.certification_id, c.certification_name, c.status;`,
    notes: 'Verifies certification status counts and worksheet actions (REVOKED/APPROVED/PENDING).'
  },
  PRIVILEGE_MAPPINGS: {
    sourceTables: ['veyra_role_privilege_catalog', 'oracle_raw_users'],
    sql: `SELECT privilege_name, privilege_code, role_name, role_code
FROM veyra_role_privilege_catalog
WHERE privilege_name ILIKE $1;`,
    notes: 'Reverse privilege mapping verifying roles & users holding a specific functional privilege.'
  }
};

export function loadBaselineDataset(): BaselineDataset {
  const filePath = path.resolve(__dirname, '../fixtures/golden/baseline_dataset.json');
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as BaselineDataset;
}

export function computeExpectedFromDataset(ds: BaselineDataset): ComputedBaselineTruth {
  const users = ds.users || [];
  const roles = ds.roles || [];
  const controls = ds.controls || [];
  const incidents = ds.incidents || [];
  const auditRecords = ds.auditRecords || [];
  const certifications = ds.certifications || [];

  const totalUsers = users.length;
  const activeUsers = users.filter((u) => u.active === true).length;
  const inactiveUsers = users.filter((u) => u.active === false).length;
  const multipleRoleUsersCount = users.filter((u) => (u.assignedRoles || []).length > 1).length;
  const singleRoleUsersCount = users.filter((u) => (u.assignedRoles || []).length === 1).length;
  const usersWithoutRolesCount = users.filter((u) => (u.assignedRoles || []).length === 0).length;
  const securityAdminsCount = users.filter((u) =>
    (u.assignedRoles || []).some((r: any) => {
      const name = String(r.roleName || r.roleCode || '').toLowerCase();
      return name.includes('security manager') || name.includes('security administrator');
    })
  ).length;

  const totalRoles = roles.length;
  const dutyRolesCount = roles.filter((r) => r.category === 'Duty').length;
  const jobRolesCount = roles.filter((r) => r.category === 'Job').length;
  const abstractRolesCount = roles.filter((r) => r.category === 'Abstract').length;
  const dataRolesCount = roles.filter((r) => r.category === 'Data').length;
  const grcRolesCount = roles.filter((r) => r.category === 'GRC').length;

  const totalControls = controls.length;
  const accessControls = controls.filter((c) => Number(c.type) === 173).length;
  const transactionControls = controls.filter((c) => Number(c.type) === 174).length;
  const activeControls = controls.filter((c) => String(c.status).toUpperCase() === 'ACTIVE').length;
  const inactiveControls = controls.filter((c) => String(c.status).toUpperCase() !== 'ACTIVE').length;

  const controlTypeMap = new Map(controls.map((c) => [String(c.id), Number(c.type)]));
  const totalIncidents = incidents.length;
  const accessIncidents = incidents.filter((i) => controlTypeMap.get(String(i.controlId)) === 173).length;
  const transactionIncidents = incidents.filter((i) => controlTypeMap.get(String(i.controlId)) === 174).length;
  const assignedIncidents = incidents.filter((i) => String(i.status).toUpperCase() === 'ASSIGNED').length;
  const acceptedIncidents = incidents.filter((i) => String(i.status).toUpperCase() === 'ACCEPTED').length;
  const remediateIncidents = incidents.filter((i) => String(i.status).toUpperCase() === 'REMEDIATE').length;
  const resolvedIncidents = incidents.filter((i) => String(i.status).toUpperCase() === 'RESOLVED').length;

  const totalAuditEvents = auditRecords.length;
  const totalCertifications = certifications.length;
  const activeCertifications = certifications.filter((c) => String(c.status).toLowerCase() === 'active').length;
  const completedCertifications = certifications.filter((c) => String(c.status).toLowerCase() === 'completed').length;

  return {
    dataAsOf: ds.dataAsOf,
    totalUsers,
    activeUsers,
    inactiveUsers,
    multipleRoleUsersCount,
    singleRoleUsersCount,
    usersWithoutRolesCount,
    securityAdminsCount,
    totalRoles,
    dutyRolesCount,
    jobRolesCount,
    abstractRolesCount,
    dataRolesCount,
    grcRolesCount,
    totalControls,
    accessControls,
    transactionControls,
    activeControls,
    inactiveControls,
    totalIncidents,
    accessIncidents,
    transactionIncidents,
    assignedIncidents,
    acceptedIncidents,
    remediateIncidents,
    resolvedIncidents,
    totalAuditEvents,
    totalCertifications,
    activeCertifications,
    completedCertifications
  };
}
