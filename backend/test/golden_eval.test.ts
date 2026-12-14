/**
 * Ask VEYRA Golden Questions & Expected Outcomes Evaluation Runner
 * Story Reference: VEYRA-102
 *
 * Repeatable, offline, deterministic evaluation harness that:
 *  1. Loads the fixed baseline dataset (backend/test/fixtures/golden/baseline_dataset.json)
 *     and computes authoritative expected structured values via independent SQL-equivalent
 *     logic (backend/test/golden/sqlVerifier.ts) — never reusing hardcoded example counts
 *     (907, 105, 2054, 3066).
 *  2. Loads version-controlled golden cases (backend/test/fixtures/golden/golden_questions.json).
 *  3. Verifies every golden case maps to a real supported tool/intent in TOOLS_REGISTRY / orchestrator.
 *  4. Executes primary wording + every paraphrase through processUserMessage() / Express POST /api/chat
 *     with deterministic dataset-backed service stubs (zero external Oracle or paid LLM calls).
 *  5. Compares structured fields (intent, tool, parameters, counts, entity arrays, status flags,
 *     HTTP codes) rather than relying only on LLM prose, and enforces paraphrase routing parity.
 *  6. Reports per-case PASS / FAIL / KNOWN_BASELINE_GAP cleanly for Phase 1 / Phase 4 tracking.
 */

import fs from 'fs';
import path from 'path';
import http from 'http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'url';
import express, { Request, Response } from 'express';
import axios from 'axios';

import { config } from '../src/config.js';
import { pool } from '../src/db.js';
import { processUserMessage, AIResponse } from '../src/ai/orchestrator.js';
import { TOOLS_REGISTRY } from '../src/tools/index.js';
import { authService } from '../src/services/authService.js';
import { requireAuth, requireAskVeyra } from '../src/routes/api.js';
import { oracleService } from '../src/services/oracleService.js';
import { userRoleRawDbService } from '../src/services/userRoleRawDbService.js';
import { controlRawDbService } from '../src/services/controlRawDbService.js';
import { auditRawDbService } from '../src/services/auditRawDbService.js';
import { privilegeRoleCatalogService } from '../src/services/privilegeRoleCatalogService.js';
import { entitlementService } from '../src/services/entitlementService.js';
import { certificateHybridRagService } from '../src/services/certificateHybridRagService.js';
import {
  BaselineDataset,
  ComputedBaselineTruth,
  SQL_VERIFICATION_QUERIES,
  computeExpectedFromDataset,
  loadBaselineDataset,
} from './golden/sqlVerifier.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface GoldenCase {
  id: string;
  category: string;
  wording: string;
  paraphrases: string[];
  userRole: string;
  permissions: string[];
  expectedIntent: string | null;
  expectedTool: string | null;
  expectedParameters: Record<string, any>;
  sourceTables: string[];
  sqlVerificationRef: string;
  dataAsOf: string;
  simulateCondition?: 'STALE_SNAPSHOT' | 'DB_OUTAGE' | 'ORACLE_UNCONFIGURED' | 'LLM_PROVIDER_OUTAGE' | 'UNAUTHENTICATED' | 'SUPERVISOR_DENIED' | 'MISSING_ASK_VEYRA_PERMISSION';
  expectedResponseClass: string;
  expectedHttpStatus?: number;
  expectedStructuredAssertions: Record<string, any>;
  knownBaselineGap?: string;
}

interface GoldenFixtureFile {
  version: string;
  story: string;
  datasetId: string;
  dataAsOf: string;
  cases: GoldenCase[];
}

interface EvalRowResult {
  caseId: string;
  promptType: 'PRIMARY' | 'PARAPHRASE';
  prompt: string;
  expectedIntent: string | null;
  actualIntent: string | null;
  expectedClass: string;
  status: 'PASS' | 'FAIL' | 'KNOWN_GAP';
  details: string;
}

// Runtime simulation state controlled per test case
let activeCondition: GoldenCase['simulateCondition'] | null = null;
let serverOrchestratorCallCount = 0;

function getByPath(obj: any, dotPath: string): any {
  const parts = dotPath.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

function installDatasetStubs(ds: BaselineDataset, truth: ComputedBaselineTruth) {
  // Ensure offline deterministic mode without calling external Together/Groq unless testing LLM outage
  (config as any).togetherApiKey = '';
  (config as any).groqApiKey = '';

  // 1. User & Role Raw DB Service
  (userRoleRawDbService as any).getSecurityStatistics = async () => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    return {
      totalUsers: truth.totalUsers,
      multipleRoleUsers: truth.multipleRoleUsersCount,
      usersWithoutRoles: truth.usersWithoutRolesCount,
      singleRoleUsers: truth.singleRoleUsersCount,
      totalRoles: truth.totalRoles,
      dutyRoles: truth.dutyRolesCount,
      jobRoles: truth.jobRolesCount,
      abstractRoles: truth.abstractRolesCount,
      dataRoles: truth.dataRolesCount,
      grcRoles: truth.grcRolesCount,
      totalAuditEvents: truth.totalAuditEvents,
    };
  };

  (userRoleRawDbService as any).getRawUsers = async (opts: any = {}) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    let list = [...ds.users];
    if (opts.filterText) {
      const q = String(opts.filterText).toLowerCase();
      list = list.filter((u) =>
        u.userName.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q)
      );
    }
    const ft = String(opts.filterType || '').toUpperCase();
    if (ft === 'MULTIPLE_ROLES' || ft === 'MULTIPLE_ROLE_USERS') {
      list = list.filter((u) => (u.assignedRoles || []).length > 1);
    } else if (ft === 'NO_ROLES' || ft === 'USERS_WITHOUT_ROLES' || ft === 'WITHOUT_ROLES') {
      list = list.filter((u) => (u.assignedRoles || []).length === 0);
    } else if (ft === 'SINGLE_ROLE' || ft === 'SINGLE_ROLE_USERS') {
      list = list.filter((u) => (u.assignedRoles || []).length === 1);
    } else if (ft === 'ADMIN_ROLES' || ft === 'SECURITY_ADMINS') {
      list = list.filter((u) =>
        (u.assignedRoles || []).some((r: any) =>
          r.roleName.toLowerCase().includes('security manager') || r.roleName.toLowerCase().includes('security administrator')
        )
      );
    }
    const offset = opts.offset || 0;
    const limit = opts.limit || 25;
    return {
      users: list.slice(offset, offset + limit),
      totalCount: list.length,
    };
  };

  (userRoleRawDbService as any).getRawUser = async (search: string) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    const q = String(search || '').trim().toLowerCase();
    return ds.users.find(
      (u) => u.userName.toLowerCase() === q || u.displayName.toLowerCase() === q || u.email.toLowerCase() === q
    ) || null;
  };

  (userRoleRawDbService as any).getRawRoles = async (opts: any = {}) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    let list = [...ds.roles];
    if (opts.filterText) {
      const q = String(opts.filterText).toLowerCase();
      list = list.filter((r) =>
        r.displayName.toLowerCase().includes(q) || r.roleCode.toLowerCase().includes(q)
      );
    }
    if (opts.category) {
      const cat = String(opts.category).toLowerCase();
      list = list.filter((r) => r.category.toLowerCase() === cat);
    }
    const offset = opts.offset || 0;
    const limit = opts.limit || 100;
    return {
      roles: list.slice(offset, offset + limit),
      totalCount: list.length,
    };
  };

  (userRoleRawDbService as any).getRawRole = async (q: string) => {
    const clean = String(q || '').trim().toLowerCase();
    return ds.roles.find((r) => r.roleCode.toLowerCase() === clean || r.displayName.toLowerCase() === clean) || null;
  };

  (userRoleRawDbService as any).getRawUsersByRole = async (roleName: string) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    const q = String(roleName || '').trim().toLowerCase();
    return ds.users.filter((u) =>
      (u.assignedRoles || []).some((r: any) =>
        r.roleName.toLowerCase() === q || r.roleCode.toLowerCase() === q
      )
    );
  };

  // Role resolution + exact-role membership (used by getUsersByRole) over the same dataset
  const datasetRoleNames = (): Array<{ roleName: string; roleCode: string; category: string | null }> => {
    const seen = new Map<string, { roleName: string; roleCode: string; category: string | null }>();
    for (const r of ds.roles) seen.set(r.roleCode, { roleName: r.displayName, roleCode: r.roleCode, category: r.category || null });
    for (const u of ds.users) for (const r of (u.assignedRoles || []) as any[]) {
      if (!seen.has(r.roleCode)) seen.set(r.roleCode, { roleName: r.roleName, roleCode: r.roleCode, category: null });
    }
    return [...seen.values()];
  };
  (userRoleRawDbService as any).resolveRoleReference = async (input: string) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    const q = String(input || '').trim().toLowerCase();
    const all = datasetRoleNames();
    const exact = all.filter((r) => r.roleName.toLowerCase() === q || r.roleCode.toLowerCase() === q);
    if (exact.length === 1) return { exact: exact[0], candidates: [] };
    const words = q.split(/\s+/).filter((w) => w.length > 1 && !['the', 'role', 'roles', 'a', 'an'].includes(w));
    const fuzzy = all.filter((r) => words.length > 0 && words.every((w) => r.roleName.toLowerCase().includes(w) || r.roleCode.toLowerCase().includes(w)));
    if (fuzzy.length === 1) return { exact: fuzzy[0], candidates: [] };
    return { exact: null, candidates: fuzzy.slice(0, 8) };
  };
  (userRoleRawDbService as any).getRawUsersByExactRoles = async (roleNames: string[], mode: 'AND' | 'OR' = 'AND') => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    const wanted = (roleNames || []).map((n) => String(n).trim().toLowerCase());
    const has = (u: any, n: string) => (u.assignedRoles || []).some((r: any) => r.roleName.toLowerCase() === n || r.roleCode.toLowerCase() === n);
    const users = ds.users.filter((u) => (mode === 'AND' ? wanted.every((n) => has(u, n)) : wanted.some((n) => has(u, n))));
    return { users, totalCount: users.length };
  };
  (userRoleRawDbService as any).getRawUsersByExactRole = async (roleName: string) =>
    (userRoleRawDbService as any).getRawUsersByExactRoles([roleName], 'AND');

  // Inheritance data (role privilege summary, inheritance edges, role info) over the same dataset.
  const fixtureChildren = (code: string): any[] => {
    const h = Object.values(ds.roleHierarchies as Record<string, any>).find((x: any) => x.roleCode === code);
    return h ? h.children || [] : [];
  };
  (userRoleRawDbService as any).getInheritedRoleRelations = async (roleCode: string, direction: 'DOWN' | 'UP') => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    if (direction === 'DOWN') return fixtureChildren(roleCode).map((c: any) => ({ roleCode: c.roleCode, isDirect: true }));
    return Object.values(ds.roleHierarchies as Record<string, any>)
      .filter((h: any) => (h.children || []).some((c: any) => c.roleCode === roleCode))
      .map((h: any) => ({ roleCode: h.roleCode, isDirect: true }));
  };
  (userRoleRawDbService as any).getRoleInfoByCodes = async (codes: string[]) => {
    const all = new Map<string, any>();
    for (const r of datasetRoleNames()) all.set(r.roleCode, { roleCode: r.roleCode, roleName: r.roleName, category: r.category, module: null });
    for (const h of Object.values(ds.roleHierarchies as Record<string, any>)) for (const c of (h.children || [])) {
      if (!all.has(c.roleCode)) all.set(c.roleCode, { roleCode: c.roleCode, roleName: c.roleName, category: c.category || null, module: null });
    }
    return (codes || []).map((c) => all.get(c)).filter(Boolean);
  };
  (userRoleRawDbService as any).findPrivilegeRoles = async () => null;
  (userRoleRawDbService as any).getRolePrivilegeDetails = async (codes: string[]) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    return (codes || []).map((code) => {
      const childCodes = fixtureChildren(code).map((c: any) => c.roleCode);
      const details: any[] = [];
      for (const p of ds.privileges as any[]) {
        const roleCodes = (p.roles || []).map((r: any) => r.roleCode);
        if (roleCodes.includes(code)) details.push({ type: 'DIRECT', privilegeCode: p.privilegeCode, privilegeName: p.privilegeName, sourceRoles: code });
        else {
          const via = childCodes.filter((c: string) => roleCodes.includes(c));
          if (via.length) details.push({ type: 'INDIRECT', privilegeCode: p.privilegeCode, privilegeName: p.privilegeName, sourceRoles: via.join(', ') });
        }
      }
      return { roleCode: code, details };
    }).filter((r) => r.details.length > 0);
  };

  // 2. Control & Incident DB Service + Control Catalog Service
  (controlRawDbService as any).getAllControlIncidentsSummary = async () => {
    return ds.controls.map((c) => ({
      control_id: c.id,
      total_incidents: c.incidentCount,
      assigned_incidents: c.assignedCount,
      accepted_incidents: c.acceptedCount,
      remediate_incidents: c.remediateCount,
      resolved_incidents: c.resolvedCount,
    }));
  };

  (controlRawDbService as any).getAllRawControls = async () => {
    return ds.controls.map((c) => ({
      Id: c.id,
      id: c.id,
      Name: c.name,
      Type: c.type,
      Status: c.status,
      State: c.state,
    }));
  };

  (controlRawDbService as any).getAllRawIncidentsAcrossControls = async (opts: any = {}) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    let list = [...ds.incidents];
    if (Array.isArray(opts.controlIds) && opts.controlIds.length > 0) {
      const set = new Set(opts.controlIds.map(String));
      list = list.filter((i) => set.has(String(i.controlId)));
    }
    if (opts.status) {
      const st = String(opts.status).toUpperCase();
      list = list.filter((i) => String(i.status).toUpperCase() === st);
    }
    if (opts.state) {
      const s = String(opts.state).toUpperCase();
      list = list.filter((i) => String(i.state).toUpperCase() === s);
    }
    if (Array.isArray(opts.searchTerms) && opts.searchTerms.length > 0) {
      for (const term of opts.searchTerms) {
        const q = String(term).toLowerCase();
        list = list.filter((i) =>
          String(i.globalUserName || '').toLowerCase().includes(q) ||
          String(i.role || '').toLowerCase().includes(q) ||
          String(i.accessPointName || '').toLowerCase().includes(q)
        );
      }
    }
    const offset = opts.offset || 0;
    const limit = opts.limit || 25;
    return {
      rows: list.slice(offset, offset + limit).map((i) => ({
        control_id: i.controlId,
        control_name: i.controlName,
        raw: i,
      })),
      filteredTotal: list.length,
    };
  };

  (controlRawDbService as any).getIncidentById = async (incidentId: string) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    const hit = ds.incidents.find((i) => i.id === incidentId);
    if (!hit) return null;
    return { controlId: hit.controlId, controlName: hit.controlName, raw: hit };
  };

  const mockCatalogService = {
    getAllControls: async () => ({
      items: ds.controls,
      totalCount: ds.controls.length,
    }),
    resolveControl: (q: string) => {
      const clean = String(q || '').trim().toLowerCase();
      return ds.controls.find(
        (c) => c.id === clean || c.name.toLowerCase().includes(clean)
      ) || null;
    },
    getControlDetail: async (id: string) => {
      const hit = ds.controls.find((c) => c.id === id) || null;
      if (!hit) return { control: null, message: `Control "${id}" was not found.` };
      return { control: hit, incidentCount: hit.incidentCount };
    },
    normalizeIncident: (raw: any, controlId: string, controlName?: string) => ({
      id: raw.id,
      controlId: controlId || raw.controlId,
      controlName: controlName || raw.controlName,
      priority: raw.priority,
      globalUserName: raw.globalUserName,
      role: raw.role,
      accessPointName: raw.accessPointName,
      conflictingRoles: raw.conflictingRoles,
      status: raw.status,
      state: raw.state,
      creationDate: raw.creationDate,
    }),
  };

  // 3. Audit Raw DB Service
  (auditRawDbService as any).getRawAuditRecords = async (opts: any = {}) => {
    if (activeCondition === 'DB_OUTAGE') throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    let list = [...ds.auditRecords];
    if (opts.product) {
      const p = String(opts.product).toLowerCase();
      list = list.filter((a) => a.product.toLowerCase() === p || a.product.toLowerCase().includes(p));
    }
    if (opts.businessObjectType) {
      const bo = String(opts.businessObjectType).toLowerCase();
      list = list.filter((a) => a.business_object.toLowerCase().includes(bo));
    }
    if (opts.username) {
      const u = String(opts.username).toLowerCase();
      list = list.filter((a) => a.username.toLowerCase() === u);
    }
    if (opts.action) {
      const ac = String(opts.action).toUpperCase();
      list = list.filter((a) => a.event_type.toUpperCase() === ac);
    }
    return {
      rawItems: list,
      totalCount: list.length,
    };
  };

  // 4. Privilege & Entitlement Services
  (privilegeRoleCatalogService as any).getRolesByPrivilege = (privQuery: string) => {
    const q = String(privQuery || '').trim().toLowerCase();
    const exact = ds.privileges.find(
      (p) => p.privilegeName.toLowerCase() === q || p.privilegeCode.toLowerCase() === q
    );
    if (exact) {
      return {
        success: true,
        privilegeName: exact.privilegeName,
        privilegeCode: exact.privilegeCode,
        count: exact.roles.length,
        roles: exact.roles,
        matchType: 'EXACT',
      };
    }
    const partials = ds.privileges.filter((p) => p.privilegeName.toLowerCase().includes(q));
    if (partials.length > 1) {
      return {
        success: true,
        privilegeName: privQuery,
        matchType: 'AMBIGUOUS',
        possibleMatches: partials.map((p) => ({
          privilegeName: p.privilegeName,
          privilegeCode: p.privilegeCode,
          roleCount: p.roles.length,
        })),
      };
    }
    if (partials.length === 1) {
      const p = partials[0];
      return {
        success: true,
        privilegeName: p.privilegeName,
        privilegeCode: p.privilegeCode,
        count: p.roles.length,
        roles: p.roles,
        matchType: 'PARTIAL',
      };
    }
    return { success: true, privilegeName: privQuery, count: 0, roles: [], message: 'No matching privilege found.' };
  };

  (entitlementService as any).getUsersByPrivilege = async (priv: string) => {
    const q = String(priv || '').trim().toLowerCase();
    const p = ds.privileges.find(
      (x) => x.privilegeName.toLowerCase() === q || x.privilegeCode.toLowerCase() === q || x.privilegeName.toLowerCase().includes(q)
    );
    const matchingUsernames = p ? p.users : [];
    const users = ds.users
      .filter((u) => matchingUsernames.includes(u.userName))
      .map((u) => ({ userName: u.userName, displayName: u.displayName, email: u.email, active: u.active }));
    return {
      success: true,
      privilege: p?.privilegeName || priv,
      users,
      total: users.length,
    };
  };

  (entitlementService as any).getPrivilegesByUser = async (username: string) => {
    const q = String(username || '').trim().toUpperCase();
    const user = ds.users.find((u) => u.userName.toUpperCase() === q) || null;
    const privs = ds.privileges
      .filter((p) => p.users.includes(q))
      .map((p) => ({ privilegeName: p.privilegeName, privilegeCode: p.privilegeCode }));
    return {
      success: true,
      username: q,
      displayName: user?.displayName || '',
      privileges: privs,
      total: privs.length,
    };
  };

  // 5. Certification Hybrid RAG Service
  (certificateHybridRagService as any).getCertificateStructured = async (ref: string, targetField?: string) => {
    const q = String(ref || '').trim().toLowerCase();
    const exactId = ds.certifications.find((c) => String(c.certificationId) === q);
    const exactName = ds.certifications.find((c) => c.certificationName.toLowerCase() === q);
    const match = exactId || exactName;
    if (match) {
      return {
        found: true,
        ambiguous: false,
        record: match,
        source: 'PostgreSQL Authoritative Table',
        fieldValue: targetField ? match[targetField] : undefined,
        isFieldNull: false,
      };
    }
    const partials = ds.certifications.filter((c) => c.certificationName.toLowerCase().includes(q));
    if (partials.length > 1) {
      return {
        found: false,
        ambiguous: true,
        matches: partials.map((c) => ({ certificationId: c.certificationId, certificationName: c.certificationName })),
        explanation: `Multiple certifications matched "${ref}". Please clarify which certification you want to inspect.`,
      };
    }
    return { found: false, ambiguous: false };
  };
  (certificateHybridRagService as any).buildGroundedEvidence = (s: any) => JSON.stringify(s.record);
  (certificateHybridRagService as any).logTrace = () => {};

  // 6. Oracle Service facade methods used by tools
  (oracleService as any).getModeInfo = () => ({
    mode: activeCondition === 'ORACLE_UNCONFIGURED' ? 'UNCONFIGURED' : 'POSTGRES_GOLDEN',
    dataSource:
      activeCondition === 'ORACLE_UNCONFIGURED'
        ? 'Oracle Fusion (Integration Needed)'
        : `PostgreSQL Golden Baseline (${ds.datasetId} | asOf: ${activeCondition === 'STALE_SNAPSHOT' ? ds.staleDataAsOf : ds.dataAsOf})`,
  });

  (oracleService as any).getCachedCounts = () => ({
    totalUsers: truth.totalUsers,
    activeUsers: truth.activeUsers,
    inactiveUsers: truth.inactiveUsers,
    multipleRoleUsersCount: truth.multipleRoleUsersCount,
    usersWithoutRolesCount: truth.usersWithoutRolesCount,
    singleRoleUsersCount: truth.singleRoleUsersCount,
    totalRoles: truth.totalRoles,
    jobRolesCount: truth.jobRolesCount,
    dutyRolesCount: truth.dutyRolesCount,
    dataRolesCount: truth.dataRolesCount,
    abstractRolesCount: truth.abstractRolesCount,
    grcRolesCount: truth.grcRolesCount,
  });

  (oracleService as any).getRecordedAuditTrend = () => [];
  (oracleService as any).getControlCatalogService = () => mockCatalogService;
  (oracleService as any).getControlSummaryReport = async () => ({
    controls: ds.controls.map((c) => ({
      controlTypeName: Number(c.type) === 173 ? 'Access Control' : 'Transaction Control',
      status: c.status,
      totalIncidentCount: c.incidentCount,
    })),
    totalControls: ds.controls.length,
    dataSource: 'PostgreSQL Authoritative Repository',
  });
  (oracleService as any).getUser = async (id: string) => (userRoleRawDbService as any).getRawUser(id);
  (oracleService as any).getUsersByRole = async (r: string) => (userRoleRawDbService as any).getRawUsersByRole(r);
  (oracleService as any).getRoleHierarchy = async (roleName: string) => {
    const key = Object.keys(ds.roleHierarchies).find((k) => k.toLowerCase() === roleName.toLowerCase());
    if (!key) return { success: false, message: `Role "${roleName}" hierarchy not found.` };
    return {
      success: true,
      roleName: ds.roleHierarchies[key].roleName,
      roleCode: ds.roleHierarchies[key].roleCode,
      hierarchy: { children: ds.roleHierarchies[key].children },
    };
  };
  (oracleService as any).getAuditHistory = async () => ({ logs: [], totalRecords: 0, dataSource: 'PostgreSQL' });
  (oracleService as any).mapRawAuditItemToRows = (a: any) => [{
    timestamp: a.event_timestamp,
    username: a.username,
    event: a.event_type,
    businessObject: a.business_object,
    identifier: a.identifier,
    details: a.details,
    attributeDetails: a.attributeDetails || [],
  }];
  (oracleService as any).getAccessCertifications = async () => ({
    success: true,
    data: ds.certifications,
  });
  (oracleService as any).getAccessCertificationDetails = async (certId: string) => {
    const rows = ds.certifierWorksheets.filter((w) => String(w.certificationId) === String(certId));
    return {
      success: true,
      data: rows.map((r) => ({
        certificationName: r.certificate,
        userName: r.user,
        jobRoleName: r.role,
        roleCode: r.roleCode,
        userManagerName: r.manager,
        userBusinessUnit: r.unit,
        userLocation: r.location,
        action: r.action,
      })),
    };
  };
  (oracleService as any).getAdvancedAccessRequests = async () => {
    if (activeCondition === 'ORACLE_UNCONFIGURED') {
      return {
        success: false,
        integrationRequired: true,
        message: 'Oracle Fusion integration has not been configured yet.',
      };
    }
    return { success: true, data: [] };
  };

  // 7. Mock axios for LLM provider outage simulation
  const origAxiosPost = axios.post.bind(axios);
  (axios as any).post = async (url: string, ...args: any[]) => {
    if (activeCondition === 'LLM_PROVIDER_OUTAGE' && String(url).includes('together')) {
      const err: any = new Error('timeout of 25000ms exceeded');
      err.code = 'ECONNABORTED';
      throw err;
    }
    return origAxiosPost(url, ...args);
  };
}

function setupAuthTestServer() {
  (authService as any).validateSession = async (token: string) => {
    if (!token || token.trim() === '') {
      return { valid: false, code: 'INVALID_TOKEN', message: 'Authentication required. Missing or malformed token.' };
    }
    if (token === 'token_audit_supervisor_all') {
      return {
        valid: true,
        session: {
          userId: 'u-sup',
          email: 'sup@golden.example',
          displayName: 'Audit Supervisor',
          role: 'AUDIT_SUPERVISOR',
          permissions: ['ALL', 'ASK_VEYRA'],
          isAdmin: false,
        },
      };
    }
    if (token === 'token_no_ask_veyra') {
      return {
        valid: true,
        session: {
          userId: 'u-noveyra',
          email: 'readonly@golden.example',
          displayName: 'Read Only User',
          role: 'AUDIT_USER',
          permissions: ['USERS_VIEW'],
          isAdmin: false,
        },
      };
    }
    return { valid: false, code: 'SESSION_NOT_FOUND', message: 'Session expired or invalid. Please sign in again.' };
  };

  const app = express();
  app.use(express.json());
  app.post('/api/chat', requireAuth, requireAskVeyra, async (req: Request, res: Response) => {
    serverOrchestratorCallCount++;
    const { message, context } = req.body || {};
    if (!message) return res.status(400).json({ error: 'Message is required' });
    const out = await processUserMessage(message, context);
    return res.json(out);
  });

  return app;
}

function assertIntentMatches(expected: string | null, actual: string): void {
  if (expected === 'GET_USER_OR_ROLES_BY_USER') {
    assert.ok(
      actual === 'GET_USER' || actual === 'ROLES_BY_USER',
      `Expected intent GET_USER or ROLES_BY_USER, got ${actual}`
    );
    return;
  }
  assert.equal(actual, expected, `Expected intent ${expected}, got ${actual}`);
}

function evaluateCaseAssertions(
  c: GoldenCase,
  resp: AIResponse,
  truth: ComputedBaselineTruth
): { ok: boolean; knownGapHit: boolean; reason: string } {
  assertIntentMatches(c.expectedIntent, resp.intent);

  if (c.expectedTool && resp.toolResult) {
    assert.equal(
      resp.toolResult.tool,
      c.expectedTool,
      `Expected tool "${c.expectedTool}", got "${resp.toolResult.tool}"`
    );
  }

  for (const [pk, pv] of Object.entries(c.expectedParameters || {})) {
    const actualParam = resp.parameters?.[pk];
    if (typeof pv === 'string' && typeof actualParam === 'string') {
      assert.equal(
        actualParam.toLowerCase(),
        pv.toLowerCase(),
        `Parameter "${pk}" mismatch (case-insensitive): expected ${JSON.stringify(pv)}, got ${JSON.stringify(actualParam)}`
      );
    } else {
      assert.equal(
        actualParam,
        pv,
        `Parameter "${pk}" mismatch: expected ${JSON.stringify(pv)}, got ${JSON.stringify(actualParam)}`
      );
    }
  }

  const assertions = c.expectedStructuredAssertions || {};

  // Numeric truth check against SQL-computed baseline dataset
  if (assertions.truthKey && assertions.path) {
    const expectedNum = (truth as any)[assertions.truthKey];
    const actualNum = getByPath(resp, assertions.path);
    if (actualNum !== expectedNum) {
      if (c.knownBaselineGap) {
        return {
          ok: true,
          knownGapHit: true,
          reason: `KNOWN_GAP (${c.knownBaselineGap}): expected=${expectedNum}, actual=${actualNum}`,
        };
      }
      assert.equal(actualNum, expectedNum, `Structured value at ${assertions.path}: expected ${expectedNum}, got ${actualNum}`);
    }
    if (assertions.summaryMustContainTruth) {
      const summaryText = String(resp.structuredData?.summary || resp.message || '');
      const wordMatch = new RegExp(`\\b${expectedNum}\\b`).test(summaryText);
      if (!wordMatch) {
        if (c.knownBaselineGap) {
          return {
            ok: true,
            knownGapHit: true,
            reason: `KNOWN_GAP (${c.knownBaselineGap}): toolResult=${actualNum} accurate, but summary prose omitted expected=${expectedNum}.`,
          };
        }
        assert.ok(wordMatch, `Expected summary prose to contain exact count ${expectedNum}`);
      }
    }
  }

  if (assertions.exactPathValues) {
    for (const [dotPath, expectedVal] of Object.entries(assertions.exactPathValues)) {
      const actualVal = getByPath(resp, dotPath);
      if (expectedVal === null) {
        assert.ok(actualVal === undefined || actualVal === null, `Expected ${dotPath} to be null/undefined, got ${JSON.stringify(actualVal)}`);
      } else {
        assert.equal(actualVal, expectedVal, `Field ${dotPath} mismatch: expected ${JSON.stringify(expectedVal)}, got ${JSON.stringify(actualVal)}`);
      }
    }
  }

  if (assertions.arrayMinLength) {
    const arr = getByPath(resp, assertions.arrayMinLength.path);
    assert.ok(Array.isArray(arr), `Expected array at ${assertions.arrayMinLength.path}`);
    assert.equal(
      arr.length,
      assertions.arrayMinLength.exactLength,
      `Array length at ${assertions.arrayMinLength.path}: expected ${assertions.arrayMinLength.exactLength}, got ${arr.length}`
    );
  }

  if (assertions.expectedUsernamesSubset) {
    const users = resp.toolResult?.data?.users || [];
    const actualSet = new Set(users.map((u: any) => u.userName || u.username));
    for (const expectedU of assertions.expectedUsernamesSubset) {
      assert.ok(actualSet.has(expectedU), `Expected user ${expectedU} in returned list ${JSON.stringify([...actualSet])}`);
    }
  }

  if (assertions.expectedUsernamesExact) {
    const users = resp.toolResult?.data?.users || [];
    const actualSorted = users.map((u: any) => u.userName || u.username).sort();
    const expectedSorted = [...assertions.expectedUsernamesExact].sort();
    assert.deepEqual(actualSorted, expectedSorted, `Expected exact user list ${JSON.stringify(expectedSorted)}, got ${JSON.stringify(actualSorted)}`);
  }

  if (assertions.messageContains) {
    assert.ok(
      resp.message.toLowerCase().includes(String(assertions.messageContains).toLowerCase()),
      `Expected message to contain "${assertions.messageContains}", got "${resp.message}"`
    );
  }

  if (assertions.errorContains) {
    const errText = String(resp.toolResult?.error || resp.message || '');
    assert.ok(
      errText.toLowerCase().includes(String(assertions.errorContains).toLowerCase()),
      `Expected error to contain "${assertions.errorContains}", got "${errText}"`
    );
  }

  // Staleness check for STALE_SNAPSHOT simulation
  if (c.simulateCondition === 'STALE_SNAPSHOT') {
    const hasStaleSignal = Boolean(
      (resp.toolResult?.data as any)?.isStale ||
      (resp.structuredData?.metadata as any)?.isStale
    );
    if (!hasStaleSignal && c.knownBaselineGap) {
      return {
        ok: true,
        knownGapHit: true,
        reason: `KNOWN_GAP (${c.knownBaselineGap}): snapshot older than 24h returned success without stale flag.`,
      };
    }
    assert.ok(hasStaleSignal, 'Expected stale snapshot indicator in response');
  }

  return { ok: true, knownGapHit: false, reason: 'Structured assertions verified against fixed dataset' };
}

async function runGoldenSuite() {
  console.log('\n============================================================================');
  console.log('  VEYRA-102: Ask VEYRA Golden Questions & Structured Evaluation Runner');
  console.log('============================================================================\n');

  const dataset = loadBaselineDataset();
  const truth = computeExpectedFromDataset(dataset);
  const goldenPath = path.resolve(__dirname, 'fixtures/golden/golden_questions.json');
  const fixtureFile = JSON.parse(fs.readFileSync(goldenPath, 'utf8')) as GoldenFixtureFile;

  console.log(`Dataset:   ${dataset.datasetId} (dataAsOf: ${truth.dataAsOf})`);
  console.log(`Computed:  totalUsers=${truth.totalUsers}, multiRole=${truth.multipleRoleUsersCount}, singleRole=${truth.singleRoleUsersCount}, noRoles=${truth.usersWithoutRolesCount}, dutyRoles=${truth.dutyRolesCount}, controls=${truth.totalControls}, incidents=${truth.totalIncidents}, certs=${truth.totalCertifications}`);
  console.log(`Cases:     ${fixtureFile.cases.length} canonical golden cases\n`);

  // Step 0: Verify dataset independence (zero reuse of hardcoded example sample figures)
  assert.notEqual(truth.multipleRoleUsersCount, 907, 'Baseline dataset must not reuse example sample count 907');
  assert.notEqual(truth.singleRoleUsersCount, 105, 'Baseline dataset must not reuse example sample count 105');
  assert.notEqual(truth.usersWithoutRolesCount, 2054, 'Baseline dataset must not reuse example sample count 2054');
  assert.notEqual(truth.totalUsers, 3066, 'Baseline dataset must not reuse example sample count 3066');

  // Step 1: Verify every case references supported source intents/tools & SQL verification entries
  const supportedIntents = new Set([...Object.keys(TOOLS_REGISTRY), 'GET_USER_OR_ROLES_BY_USER']);
  for (const c of fixtureFile.cases) {
    if (c.expectedIntent) {
      assert.ok(
        supportedIntents.has(c.expectedIntent),
        `Golden case ${c.id} references unsupported intent: ${c.expectedIntent}`
      );
    }
    if (c.sqlVerificationRef && c.sqlVerificationRef !== 'NONE') {
      assert.ok(
        Boolean(SQL_VERIFICATION_QUERIES[c.sqlVerificationRef]),
        `Golden case ${c.id} references missing SQL verification entry: ${c.sqlVerificationRef}`
      );
    }
  }

  installDatasetStubs(dataset, truth);

  // Start ephemeral Express server for auth/permission negative cases
  const app = setupAuthTestServer();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const results: EvalRowResult[] = [];
  let passedCount = 0;
  let failedCount = 0;
  let knownGapCount = 0;

  try {
    for (const c of fixtureFile.cases) {
      activeCondition = c.simulateCondition || null;

      // Negative Auth HTTP cases go directly through POST /api/chat middleware pipeline
      if (c.category === 'negative_auth') {
        serverOrchestratorCallCount = 0;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (c.simulateCondition === 'SUPERVISOR_DENIED') {
          headers.Authorization = 'Bearer token_audit_supervisor_all';
        } else if (c.simulateCondition === 'MISSING_ASK_VEYRA_PERMISSION') {
          headers.Authorization = 'Bearer token_no_ask_veyra';
        }
        const httpRes = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ message: c.wording }),
        });

        try {
          assert.equal(httpRes.status, c.expectedHttpStatus);
          assert.equal(serverOrchestratorCallCount, 0, 'Denied request must never invoke processUserMessage()');
          passedCount++;
          results.push({
            caseId: c.id,
            promptType: 'PRIMARY',
            prompt: c.wording,
            expectedIntent: null,
            actualIntent: `HTTP_${httpRes.status}`,
            expectedClass: c.expectedResponseClass,
            status: 'PASS',
            details: `HTTP ${httpRes.status} enforced cleanly; orchestrator calls=0`,
          });
        } catch (err: any) {
          failedCount++;
          results.push({
            caseId: c.id,
            promptType: 'PRIMARY',
            prompt: c.wording,
            expectedIntent: null,
            actualIntent: `HTTP_${httpRes.status}`,
            expectedClass: c.expectedResponseClass,
            status: 'FAIL',
            details: err.message,
          });
        }
        continue;
      }

      // Provider outage test temporarily configures a key so callGroqCompletions executes and fails on mocked axios
      if (c.simulateCondition === 'LLM_PROVIDER_OUTAGE') {
        (config as any).togetherApiKey = 'golden-test-key';
      } else {
        (config as any).togetherApiKey = '';
        (config as any).groqApiKey = '';
      }

      const promptsToRun: Array<{ type: 'PRIMARY' | 'PARAPHRASE'; text: string }> = [
        { type: 'PRIMARY', text: c.wording },
        ...c.paraphrases.map((p) => ({ type: 'PARAPHRASE' as const, text: p })),
      ];

      let primaryIntent: string | null = null;

      for (const item of promptsToRun) {
        let resp: AIResponse | null = null;
        try {
          resp = await processUserMessage(item.text);
          if (item.type === 'PRIMARY') {
            primaryIntent = resp.intent;
          } else if (c.expectedIntent !== 'GET_USER_OR_ROLES_BY_USER') {
            assert.equal(
              resp.intent,
              primaryIntent,
              `Paraphrase "${item.text}" routed to ${resp.intent} instead of ${primaryIntent}`
            );
          }

          const evalRes = evaluateCaseAssertions(c, resp, truth);
          if (evalRes.knownGapHit) {
            knownGapCount++;
            results.push({
              caseId: c.id,
              promptType: item.type,
              prompt: item.text,
              expectedIntent: c.expectedIntent,
              actualIntent: resp.intent,
              expectedClass: c.expectedResponseClass,
              status: 'KNOWN_GAP',
              details: evalRes.reason,
            });
          } else {
            passedCount++;
            results.push({
              caseId: c.id,
              promptType: item.type,
              prompt: item.text,
              expectedIntent: c.expectedIntent,
              actualIntent: resp.intent,
              expectedClass: c.expectedResponseClass,
              status: 'PASS',
              details: evalRes.reason,
            });
          }
        } catch (err: any) {
          failedCount++;
          results.push({
            caseId: c.id,
            promptType: item.type,
            prompt: item.text,
            expectedIntent: c.expectedIntent,
            actualIntent: resp?.intent || 'ERROR',
            expectedClass: c.expectedResponseClass,
            status: 'FAIL',
            details: err.message,
          });
        }
      }
    }
  } finally {
    activeCondition = null;
    (config as any).togetherApiKey = '';
    (config as any).groqApiKey = '';
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end().catch(() => {});
  }

  // Print clean per-case summary
  for (const r of results) {
    const tag = r.status === 'PASS' ? '[PASS]' : r.status === 'KNOWN_GAP' ? '[GAP ]' : '[FAIL]';
    console.log(`  ${tag} ${r.caseId.padEnd(11)} (${r.promptType.padEnd(10)}) ${r.prompt}`);
    if (r.status !== 'PASS') {
      console.log(`         -> ${r.details}`);
    }
  }

  console.log('\n----------------------------------------------------------------------------');
  console.log(`  Total Prompts Evaluated : ${results.length}`);
  console.log(`  Passed Strictly         : ${passedCount}`);
  console.log(`  Known VEYRA-501/404 Gaps: ${knownGapCount} (documented baseline gaps tracked for Phase 1/4)`);
  console.log(`  Failed                  : ${failedCount}`);
  console.log('----------------------------------------------------------------------------\n');

  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

runGoldenSuite().catch((err) => {
  console.error('Fatal error in VEYRA-102 Golden Evaluation Runner:', err);
  process.exit(1);
});
