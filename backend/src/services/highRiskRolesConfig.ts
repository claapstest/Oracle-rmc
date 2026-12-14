/**
 * Single source of truth for approved High-Risk Roles across Ask VEYRA,
 * the Users page, and Dashboard statistics.
 */

export type HighRiskLevel = 'Critical' | 'High';

export interface ApprovedHighRiskRole {
  roleName: string;
  roleCode: string | null;
  riskLevel: HighRiskLevel;
  reason: string;
}

export const APPROVED_HIGH_RISK_ROLES: ApprovedHighRiskRole[] = [
  {
    roleName: 'IT Security Manager',
    roleCode: 'ORA_FND_IT_SECURITY_MANAGER_JOB',
    riskLevel: 'Critical',
    reason: 'Manages users, roles and access',
  },
  {
    roleName: 'Access Request Security Administrator',
    roleCode: null,
    riskLevel: 'High',
    reason: 'Administers access request security',
  },
  {
    roleName: 'Risk Management Security Administrator',
    roleCode: null,
    riskLevel: 'High',
    reason: 'Administers Risk Management security',
  },
  {
    roleName: 'Application Implementation Consultant',
    roleCode: 'ORA_ASM_APPLICATION_IMPLEMENTATION_CONSULTANT_JOB',
    riskLevel: 'Critical',
    reason: 'Broad setup access',
  },
  {
    roleName: 'Application Implementation Administrator',
    roleCode: 'ORA_ASM_APPLICATION_IMPLEMENTATION_ADMIN_ABSTRACT',
    riskLevel: 'Critical',
    reason: 'Manages implementation setup',
  },
  {
    roleName: 'Application Administrator',
    roleCode: null,
    riskLevel: 'Critical',
    reason: 'Changes application configuration',
  },
  {
    roleName: 'Integration Specialist',
    roleCode: null,
    riskLevel: 'Critical',
    reason: 'Bulk data load and extract',
  },
  {
    roleName: 'BI Administrator',
    roleCode: null,
    riskLevel: 'Critical',
    reason: 'Manages reports and report permissions',
  },
];

const BY_NAME_LOWER = new Map<string, ApprovedHighRiskRole>(
  APPROVED_HIGH_RISK_ROLES.map((r) => [r.roleName.toLowerCase(), r])
);

const BY_CODE_UPPER = new Map<string, ApprovedHighRiskRole>(
  APPROVED_HIGH_RISK_ROLES.filter((r) => r.roleCode).map((r) => [r.roleCode!.toUpperCase(), r])
);

/**
 * Matches a role (by roleName and/or roleCode) against the approved High-Risk Roles list.
 */
export function matchApprovedHighRiskRole(
  roleName?: string | null,
  roleCode?: string | null
): ApprovedHighRiskRole | null {
  const code = String(roleCode || '').trim().toUpperCase();
  if (code && BY_CODE_UPPER.has(code)) {
    return BY_CODE_UPPER.get(code)!;
  }
  const name = String(roleName || '').trim().toLowerCase();
  if (name && BY_NAME_LOWER.has(name)) {
    return BY_NAME_LOWER.get(name)!;
  }
  // Sometimes a single string passed as roleName is actually a roleCode
  const nameAsCode = String(roleName || '').trim().toUpperCase();
  if (nameAsCode && BY_CODE_UPPER.has(nameAsCode)) {
    return BY_CODE_UPPER.get(nameAsCode)!;
  }
  return null;
}

/**
 * Checks whether any role in a user's assignedRoles array matches the approved list.
 */
export function hasApprovedHighRiskRole(assignedRoles?: any[] | null): boolean {
  if (!Array.isArray(assignedRoles) || assignedRoles.length === 0) return false;
  return assignedRoles.some((r) => {
    if (typeof r === 'string') {
      return matchApprovedHighRiskRole(r, r) !== null;
    }
    return matchApprovedHighRiskRole(r?.roleName || r?.displayName, r?.roleCode) !== null;
  });
}

export const APPROVED_HIGH_RISK_NAMES_LOWER = APPROVED_HIGH_RISK_ROLES.map((r) => r.roleName.toLowerCase());
export const APPROVED_HIGH_RISK_CODES_UPPER = APPROVED_HIGH_RISK_ROLES.filter((r) => r.roleCode).map((r) =>
  r.roleCode!.toUpperCase()
);
