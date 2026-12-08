import React, { useEffect, useState, useMemo, useRef } from 'react';
import {
  FileSpreadsheet,
  Shield,
  FileClock,
  ShieldAlert,
  Search,
  Filter,
  RefreshCw,
  Layers,
  Calendar,
  AlertCircle,
  UserCheck,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  GitFork,
  ChevronLeft,
  ChevronRight,
  Database,
  Clock,
  Info,
  Activity,
  ShieldCheck,
  Check,
  Scale,
  FileText,
  Eye,
  X,
  User,
  Sliders,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  FolderTree,
  Key,
  ExternalLink,
  Columns,
  AlignLeft
} from 'lucide-react';
import { api, clearClientApiCache } from '../services/api';
import { EnterpriseExportControl } from '../components/EnterpriseExportControl';
import { TableExportControl } from '../components/TableExportControl';
import { HybridDateInput } from '../components/HybridDateInput';
import {
  MIN_ALLOWED_AUDIT_DATE,
  getTodayIsoDate,
  shiftIsoDate,
  build30DayChunks,
  splitChunkInHalf,
  isAuditTimeoutFailure,
  cleanAuditProductName,
  flattenAuditLogsForExport,
  normalizeManualDate,
  type AuditDateChunk
} from '../utils/auditUtils';
import {
  useRoleHierarchyExportState,
  startRoleHierarchyExport,
  startRoleHierarchyBiCsvExport,
  clearRoleHierarchyExportError
} from '../utils/roleHierarchyExportStore';
import { ReportSelectorDropdown } from '../components/ReportSelectorDropdown';
import ReportsList from '../components/ReportsList';
import { TableLoadingState, ContentLoadingState } from '../components/TableLoadingState';
import { formatControlTypeName, isAccessControl, isTransactionControl } from '../utils/controlTypeMapping';
import { DomainIncidentStatusCard, type LifecycleStatusKey } from '../components/DomainIncidentStatusCard';
import {
  ACCESS_INCIDENT_COLUMNS,
  TRANSACTION_INCIDENT_COLUMNS,
  getIncidentAttr,
  renderSharedIncidentCell,
  renderPersonOrInfo,
  type IncidentColumnDef,
} from '../utils/incidentSchema';

interface ReportsProps {
  environmentMode?: string;
  canGenerate?: boolean;
  isActive?: boolean;
  onInvestigateUser?: (userId: string, displayName: string) => void;
  onInspectRole?: (roleCode: string, displayName: string) => void;
  onBack?: () => void;
  onRegisterBack?: (config: { canGoBack: boolean; onBack: () => void; label?: string } | null) => void;
}

type ReportSectionId = 'RISK' | 'SECURITY' | 'AUDIT';
type ReportId =
  | 'CONTROL_SUMMARY'
  | 'INCIDENTS_DETAILED'
  | 'USER_ROLE_MAPPING'
  | 'ROLE_HIERARCHY'
  | 'AUDIT_HISTORY';

interface ReportMeta {
  id: ReportId;
  section: ReportSectionId;
  title: string;
  subtitle: string;
  badge: string;
  icon: any;
}

const REPORT_DEFINITIONS: ReportMeta[] = [
  {
    id: 'CONTROL_SUMMARY',
    section: 'RISK',
    title: 'Control Summary',
    subtitle: 'Enterprise-wide overview of Oracle Fusion Advanced Controls and incident exposure.',
    badge: 'Risk Management',
    icon: Shield
  },
  {
    id: 'INCIDENTS_DETAILED',
    section: 'RISK',
    title: 'Incidents Detailed',
    subtitle: 'Detailed continuous monitoring incidents across all controls and domains (Access + Transaction).',
    badge: 'Risk Management',
    icon: ShieldAlert
  },
  {
    id: 'USER_ROLE_MAPPING',
    section: 'SECURITY',
    title: 'User Role Mapping',
    subtitle: 'Detailed normalized mappings of corporate users to assigned security roles and duty entitlements.',
    badge: 'Security',
    icon: UserCheck
  },
  {
    id: 'ROLE_HIERARCHY',
    section: 'SECURITY',
    title: 'Role Hierarchy',
    subtitle: 'Authoritative parent-child duty role inheritance trees and grant relationships.',
    badge: 'Security',
    icon: GitFork
  },
  {
    id: 'AUDIT_HISTORY',
    section: 'AUDIT',
    title: 'Audit History',
    subtitle: 'Comprehensive audit trail of security configuration events, privilege assignments, and system modifications.',
    badge: 'Audit',
    icon: FileClock
  }
];

// Domain grouping for the report selector (DOMAIN -> REPORT hierarchy)
const REPORT_DOMAIN_LABELS: Record<ReportSectionId, string> = {
  RISK: 'Risk Management Reports',
  SECURITY: 'Security Reports',
  AUDIT: 'Audit Reports'
};

const REPORT_DOMAIN_ORDER = [
  REPORT_DOMAIN_LABELS.RISK,
  REPORT_DOMAIN_LABELS.SECURITY,
  REPORT_DOMAIN_LABELS.AUDIT
];

function reportParamFromId(id: ReportId): string {
  return id.toLowerCase().replace(/_/g, '-');
}

// Display names used inside the report selector dropdown only.
// The underlying REPORT_DEFINITIONS remain the single source of truth.
const REPORT_SELECTOR_NAMES: Record<ReportId, string> = {
  CONTROL_SUMMARY: 'Control Summary',
  INCIDENTS_DETAILED: 'Incidents Detailed',
  USER_ROLE_MAPPING: 'User Role Mapping Report',
  ROLE_HIERARCHY: 'Role Hierarchy Report',
  AUDIT_HISTORY: 'Audit History Report'
};

function getEventBadgeClass(event?: string): string {
  const e = (event || '').toString().trim().toUpperCase();
  if (e.includes('DELETE') || e.includes('REVOKE')) return 'badge-inactive';
  if (e.includes('INSERT') || e.includes('CREATE') || e.includes('ASSIGN') || e.includes('ADD')) return 'badge-active';
  if (e.includes('UPDATE') || e.includes('MODIFY')) return 'badge-gold';
  return 'badge-secondary';
}

export function getIncidentLifecycleCategory(item: any): 'ASSIGNED' | 'IN_REMEDIATION' | 'ACCEPTED' | 'RESOLVED' {
  if (!item) return 'ASSIGNED';
  const st = String(item.status || '').trim().toUpperCase();
  const se = String(item.state || item.stateCode || '').trim().toUpperCase();
  const hasClosedDate = Boolean(item.closedDate && item.closedDate !== 'Not available');

  if (st.includes('ACCEPT') || se.includes('ACCEPT')) {
    return 'ACCEPTED';
  }
  if (st.includes('REMEDIAT') || se.includes('REMEDIAT')) {
    return 'IN_REMEDIATION';
  }
  if (st.includes('RESOLV') || st.includes('CLOSE') || se.includes('RESOLV') || se.includes('CLOSE') || hasClosedDate) {
    return 'RESOLVED';
  }
  return 'ASSIGNED';
}

export function matchesIncidentLifecycleStatus(item: any, filter: string): boolean {
  if (!filter || filter === 'ALL') return true;
  const cat = getIncidentLifecycleCategory(item);
  const f = filter.trim().toUpperCase();
  if (f === 'ASSIGNED') return cat === 'ASSIGNED';
  if (f === 'IN_REMEDIATION' || f === 'REMEDIATION' || f === 'REMEDIATE') return cat === 'IN_REMEDIATION';
  if (f === 'ACCEPTED') return cat === 'ACCEPTED';
  if (f === 'RESOLVED' || f === 'CLOSED') return cat === 'RESOLVED';
  return cat === f || String(item.status || '').toUpperCase() === f;
}

export function matchesIncidentLifecycleState(item: any, filter: string): boolean {
  if (!filter || filter === 'ALL') return true;
  const se = String(item.state || item.stateCode || '').trim().toUpperCase();
  const f = filter.trim().toUpperCase();
  if (f === 'IN_INVESTIGATION' || f === 'INVESTIGATION') return se.includes('INVESTIGAT') || se === 'IN_INVESTIGATION';
  if (f === 'APPROVED') return se.includes('APPROV') || se === 'APPROVED';
  if (f === 'ACCEPTED') return se.includes('ACCEPT') || se === 'ACCEPTED';
  if (f === 'CLOSED') return se.includes('CLOSE') || se === 'CLOSED';
  return se === f;
}

export default function Reports({
  environmentMode = 'DEMO',
  canGenerate = false,
  isActive = true,
  onInvestigateUser,
  onInspectRole,
  onBack,
  onRegisterBack
}: ReportsProps) {
  // Active Report Selection - intentionally null until the user picks a report
  const [activeReportId, setActiveReportId] = useState<ReportId | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = (params.get('report') || '').toLowerCase().replace(/_/g, '-');
      const match = REPORT_DEFINITIONS.find(r => reportParamFromId(r.id) === raw);
      if (match) return match.id;
    } catch (_) {
      /* ignore invalid URL state */
    }
    return null;
  });

  // Keep topbar Back button synchronized strictly with internal report selection state
  useEffect(() => {
    if (onRegisterBack) {
      if (isActive && activeReportId) {
        onRegisterBack({
          canGoBack: true,
          onBack: () => {
            setActiveReportId(null);
            setCurrentPage(1);
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete('report');
              window.history.pushState({}, '', url.toString());
            } catch (_) { }
          },
          label: 'Reports Catalog'
        });
      } else if (isActive) {
        onRegisterBack(null);
      }
    }
  }, [isActive, activeReportId, onRegisterBack]);

  useEffect(() => {
    return () => {
      if (onRegisterBack) {
        onRegisterBack(null);
      }
    };
  }, [onRegisterBack]);

  // Shared Pagination state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);

  // -------------------------------------------------------------
  // 1. CONTROL SUMMARY REPORT STATE
  // -------------------------------------------------------------
  const [controlsSummaryReport, setControlsSummaryReport] = useState<any | null>(null);
  const [controlsData, setControlsData] = useState<any[]>([]);
  const [controlsLoading, setControlsLoading] = useState<boolean>(false);
  const [controlsError, setControlsError] = useState<string>('');
  const [controlsSearch, setControlsSearch] = useState<string>('');
  const [controlsStatusFilter, setControlsStatusFilter] = useState<string>('ALL');
  const [controlsTypeFilter, setControlsTypeFilter] = useState<'ALL' | 'ACCESS' | 'TRANSACTION'>('ALL');
  const [controlsIncidentFilter, setControlsIncidentFilter] = useState<string>('ALL');
  const controlsPollingRef = useRef<any>(null);

  // -------------------------------------------------------------
  // 2. INCIDENTS DETAILED REPORT STATE
  // -------------------------------------------------------------
  const [incidentsData, setIncidentsData] = useState<any[]>([]);
  const [incidentsLoading, setIncidentsLoading] = useState<boolean>(false);
  const [incidentsError, setIncidentsError] = useState<string>('');
  const [incidentsSearch, setIncidentsSearch] = useState<string>('');
  const [selectedIncidentsControlId, setSelectedIncidentsControlId] = useState<string>('ALL');
  const [availableIncidentControls, setAvailableIncidentControls] = useState<any[]>([]);
  const [incidentsStatusFilter, setIncidentsStatusFilter] = useState<string>('ALL');
  const [incidentsSyncState, setIncidentsSyncState] = useState<{
    cacheStatus?: 'NOT_CACHED' | 'SYNCING' | 'READY' | 'PARTIAL' | 'ERROR';
    fetchedCount?: number;
    totalCount?: number;
    lastSyncedAt?: string;
    message?: string;
  }>({ cacheStatus: 'NOT_CACHED' });
  const [incidentsKpis, setIncidentsKpis] = useState<{
    total?: number;
    assigned?: number;
    inRemediation?: number;
    openOrActive?: number;
    accepted?: number;
    closedOrResolved?: number;
    status?: string;
  }>({});
  // Server-side paging state for the ALL-controls incidents view (60K+ rows
  // stay in Postgres; the UI only ever holds one page).
  const [incidentsServerTotal, setIncidentsServerTotal] = useState<number>(0);
  // Unfiltered domain total, kept separate from the filtered total so the export
  // dialog can show a truthful "All Results" count instead of the loaded page size.
  const [incidentsServerGrandTotal, setIncidentsServerGrandTotal] = useState<number>(0);
  const incidentsPageReloadGuard = useRef(false);
  const incidentsPagingMountedRef = useRef(false);
  const prevIncidentsSearchRef = useRef(incidentsSearch);
  const [selectedIncidentDetail, setSelectedIncidentDetail] = useState<any | null>(null);
  const incidentsPollingRef = useRef<any>(null);
  const [incidentsDomain, setIncidentsDomain] = useState<'ACCESS' | 'TRANSACTION'>('ACCESS');
  const [incidentsDomainKpis, setIncidentsDomainKpis] = useState<{
    access: { total: number; assigned: number; accepted: number; remediate: number; resolved: number };
    transaction: { total: number; assigned: number; accepted: number; remediate: number; resolved: number };
  }>({
    access: { total: 0, assigned: 0, accepted: 0, remediate: 0, resolved: 0 },
    transaction: { total: 0, assigned: 0, accepted: 0, remediate: 0, resolved: 0 },
  });
  const currentIncidentColumns: IncidentColumnDef[] = useMemo(
    () => (incidentsDomain === 'TRANSACTION' ? TRANSACTION_INCIDENT_COLUMNS : ACCESS_INCIDENT_COLUMNS),
    [incidentsDomain]
  );
  const [visibleIncidentKeys, setVisibleIncidentKeys] = useState<Set<string>>(
    () => new Set(ACCESS_INCIDENT_COLUMNS.filter(c => c.defaultVisible).map(c => c.key))
  );
  const [isIncidentColumnsOpen, setIsIncidentColumnsOpen] = useState<boolean>(false);
  const incidentColumnsRef = useRef<HTMLDivElement>(null);
  const [incidentWrapText, setIncidentWrapText] = useState<boolean>(true);

  useEffect(() => {
    const targetCols = incidentsDomain === 'TRANSACTION' ? TRANSACTION_INCIDENT_COLUMNS : ACCESS_INCIDENT_COLUMNS;
    setVisibleIncidentKeys(new Set(targetCols.filter(c => c.defaultVisible).map(c => c.key)));
  }, [incidentsDomain]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (incidentColumnsRef.current && !incidentColumnsRef.current.contains(e.target as Node)) {
        setIsIncidentColumnsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const toggleIncidentColumn = (key: string) => {
    setVisibleIncidentKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };
  const selectAllIncidentColumns = () => setVisibleIncidentKeys(new Set(currentIncidentColumns.map(c => c.key)));
  const clearAllIncidentColumns = () => setVisibleIncidentKeys(new Set(['resultId']));
  const resetIncidentColumns = () => setVisibleIncidentKeys(new Set(currentIncidentColumns.filter(c => c.defaultVisible).map(c => c.key)));

  // -------------------------------------------------------------
  // 3. USER ROLE MAPPING REPORT STATE
  // -------------------------------------------------------------
  const [userRoleData, setUserRoleData] = useState<any[]>([]);
  const [userRoleLoading, setUserRoleLoading] = useState<boolean>(false);
  const [userRoleError, setUserRoleError] = useState<string>('');
  const [urmSearch, setUrmSearch] = useState<string>('');
  const [urmStatusFilter, setUrmStatusFilter] = useState<string>('ALL');
  const [urmCategoryFilter, setUrmCategoryFilter] = useState<string>('ALL');
  const [urmWrapText, setUrmWrapText] = useState<boolean>(false);
  const [urmServerMatchedKeys, setUrmServerMatchedKeys] = useState<Set<string> | null>(null);
  const [urmServerSearching, setUrmServerSearching] = useState<boolean>(false);

  // -------------------------------------------------------------
  // 4. ROLE HIERARCHY REPORT STATE
  // -------------------------------------------------------------
  const [hierarchyData, setHierarchyData] = useState<any[]>([]);
  const [rhSummaryData, setRhSummaryData] = useState<any[]>([]);
  const [hierarchyLoading, setHierarchyLoading] = useState<boolean>(false);
  const [hierarchyError, setHierarchyError] = useState<string>('');
  const rhExportState = useRoleHierarchyExportState();
  const [hierarchyIntegrationNotice, setHierarchyIntegrationNotice] = useState<string>('');
  const [rhSearch, setRhSearch] = useState<string>('');
  const [rhCategoryFilter, setRhCategoryFilter] = useState<string>('ALL');
  const [rhSelectedRoleForTree, setRhSelectedRoleForTree] = useState<string>('');
  const [rhTreeData, setRhTreeData] = useState<any | null>(null);
  const [rhTreeLoading, setRhTreeLoading] = useState<boolean>(false);
  const [rhTreeModalOpen, setRhTreeModalOpen] = useState<boolean>(false);
  const [rhTreeHistory, setRhTreeHistory] = useState<string[]>([]);
  const [rhSummarySortField, setRhSummarySortField] = useState<string>('roleName');
  const [rhSummarySortOrder, setRhSummarySortOrder] = useState<'asc' | 'desc'>('asc');
  const [selectedRolePrivilegeCode, setSelectedRolePrivilegeCode] = useState<string | null>(null);
  const [selectedRolePrivilegeName, setSelectedRolePrivilegeName] = useState<string>('');
  const [rhPrivilegeDetailData, setRhPrivilegeDetailData] = useState<any>(null);
  const [rhPrivilegeDetailLoading, setRhPrivilegeDetailLoading] = useState<boolean>(false);
  const [rhPrivilegeDetailError, setRhPrivilegeDetailError] = useState<string>('');
  const [rhPrivilegeDetailTab, setRhPrivilegeDetailTab] = useState<'all' | 'direct' | 'indirect'>('all');
  const [rolePrivilegeDetailSearch, setRolePrivilegeDetailSearch] = useState<string>('');
  const [rolePrivilegeDetailPage, setRolePrivilegeDetailPage] = useState<number>(1);
  const [rolePrivilegeDetailPageSize, setRolePrivilegeDetailPageSize] = useState<number>(25);
  const [rhExpandedNodes, setRhExpandedNodes] = useState<Set<string>>(new Set());
  const [rhExpandedPrivileges, setRhExpandedPrivileges] = useState<Set<string>>(new Set());
  const [rhSyncing, setRhSyncing] = useState<boolean>(false);
  const [rhPrivModalOpen, setRhPrivModalOpen] = useState<boolean>(false);
  const [rhSelectedPrivItem, setRhSelectedPrivItem] = useState<any | null>(null);
  const [rhPrivSearch, setRhPrivSearch] = useState<string>('');
  const [rhPrivTab, setRhPrivTab] = useState<'all' | 'direct' | 'indirect'>('all');

  // -------------------------------------------------------------
  // 5. AUDIT HISTORY REPORT STATE
  // -------------------------------------------------------------
  const [auditProducts, setAuditProducts] = useState<any[]>([]);
  const [selectedAuditProduct, setSelectedAuditProduct] = useState<string>('hcm');
  const [selectedAuditBO, setSelectedAuditBO] = useState<string>('document_records');
  const [auditFromDate, setAuditFromDate] = useState<string>(() => shiftIsoDate(getTodayIsoDate(), -29));
  const [auditToDate, setAuditToDate] = useState<string>(() => getTodayIsoDate());
  const [auditUserQuery, setAuditUserQuery] = useState<string>('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('ALL');
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditTotalRecords, setAuditTotalRecords] = useState<number>(0);
  const [auditDataSource, setAuditDataSource] = useState<string>('');
  const [auditHasSearched, setAuditHasSearched] = useState<boolean>(false);
  const [auditLoading, setAuditLoading] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string>('');
  const [auditConfigNotice, setAuditConfigNotice] = useState<string>('');
  const [auditDateWarning, setAuditDateWarning] = useState<string>('');
  const [auditExpandedRowIds, setAuditExpandedRowIds] = useState<Set<string>>(new Set());
  const [auditLastQuerySummary, setAuditLastQuerySummary] = useState<{
    productDisplayName: string;
    businessObjectDisplayName: string;
    fromDate: string;
    toDate: string;
    count: number;
  } | null>(null);
  const [auditChunkProgress, setAuditChunkProgress] = useState<{
    loadedChunks: number;
    totalChunks: number;
    currentRange: string;
  } | null>(null);
  const auditSearchIdRef = useRef<number>(0);
  const auditAbortControllerRef = useRef<AbortController | null>(null);

  const validateAndClampAuditDate = (val: string): string | null => {
    const trimmed = val.trim();
    if (!trimmed) return '';
    const normalized = normalizeManualDate(trimmed);
    if (!normalized) {
      setAuditDateWarning('Enter a valid date in YYYY-MM-DD format.');
      return null;
    }
    const maxDate = getTodayIsoDate();
    if (normalized < MIN_ALLOWED_AUDIT_DATE) {
      setAuditDateWarning('Audit records are available from 01 Jan 2025 to present. Prior years are not supported.');
      return MIN_ALLOWED_AUDIT_DATE;
    }
    if (normalized > maxDate) {
      setAuditDateWarning('Future dates beyond the current date are not supported.');
      return maxDate;
    }
    setAuditDateWarning('');
    return normalized;
  };

  const handleAuditFromDateCommit = (val: string) => {
    const clamped = validateAndClampAuditDate(val);
    if (clamped !== null) {
      setAuditFromDate(clamped);
    }
  };

  const handleAuditToDateCommit = (val: string) => {
    const clamped = validateAndClampAuditDate(val);
    if (clamped !== null) {
      setAuditToDate(clamped);
    }
  };

  const toggleAuditRowExpansion = (id: string) => {
    setAuditExpandedRowIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Cleanup polling intervals and in-flight audit queries on unmount
  useEffect(() => {
    return () => {
      if (controlsPollingRef.current) {
        clearInterval(controlsPollingRef.current);
        controlsPollingRef.current = null;
      }
      if (incidentsPollingRef.current) {
        clearInterval(incidentsPollingRef.current);
        incidentsPollingRef.current = null;
      }
      auditSearchIdRef.current += 1;
      auditAbortControllerRef.current?.abort();
    };
  }, []);

  // Reset pagination when active report changes
  useEffect(() => {
    setCurrentPage(1);
  }, [activeReportId]);

  // Single report-selection mechanism for the workspace
  const handleSelectReport = (id: ReportId | null) => {
    setActiveReportId(id);
    try {
      const url = new URL(window.location.href);
      if (id) {
        url.searchParams.set('report', reportParamFromId(id));
      } else {
        url.searchParams.delete('report');
      }
      window.history.replaceState(null, '', url.toString());
    } catch (_) {
      /* URL sync is best-effort; component state remains authoritative */
    }
  };

  // Dropdown options derived from the existing REPORT_DEFINITIONS (no duplication)
  const reportSelectorOptions = useMemo(() => REPORT_DEFINITIONS.map(r => ({
    id: r.id,
    name: REPORT_SELECTOR_NAMES[r.id],
    domain: REPORT_DOMAIN_LABELS[r.section],
    description: r.subtitle,
    icon: r.icon
  })), []);

  // =============================================================
  // DATA LOADERS
  // =============================================================

  // Loader 1: Control Summary Report
  const loadControlsSummary = async (forceRefresh = false) => {
    if (forceRefresh || controlsData.length === 0) {
      setControlsLoading(true);
    }
    setControlsError('');

    try {
      const res = await api.getControlSummaryReport({ refresh: forceRefresh });
      if (res && res.success) {
        setControlsSummaryReport(res);
        setControlsData(res.controls || []);

        if (res.summaryStatus === 'CALCULATING') {
          if (!controlsPollingRef.current) {
            controlsPollingRef.current = setInterval(async () => {
              try {
                const pollRes = await api.getControlSummaryReport();
                if (pollRes && pollRes.success) {
                  setControlsSummaryReport(pollRes);
                  setControlsData(pollRes.controls || []);
                  if (pollRes.summaryStatus !== 'CALCULATING') {
                    if (controlsPollingRef.current) {
                      clearInterval(controlsPollingRef.current);
                      controlsPollingRef.current = null;
                    }
                  }
                }
              } catch (pollErr) {
                console.warn('[Control Summary Polling Error]:', pollErr);
              }
            }, 3000);
          }
        } else {
          if (controlsPollingRef.current) {
            clearInterval(controlsPollingRef.current);
            controlsPollingRef.current = null;
          }
        }
      } else {
        setControlsError(res?.message || 'Unable to retrieve controls summary.');
      }
    } catch (err: any) {
      console.error('Failed to load control summary:', err);
      setControlsError(err.message || 'Unable to retrieve advanced controls reporting summary.');
    } finally {
      setControlsLoading(false);
    }
  };

  // Loader 2: Incidents Detailed Report (Operational & Live)
  // In ALL-controls mode the backend pages/filters server-side (60K+ rows);
  // single-control mode keeps the existing full-download + client filtering.
  const loadRiskIncidents = async (
    controlId = selectedIncidentsControlId,
    forceRefresh = false,
    pageOverride?: number,
    limitOverride?: number,
    searchOverride?: string,
    statusOverride?: string,
    stateOverride?: string,
    domainOverride?: 'ACCESS' | 'TRANSACTION'
  ) => {
    setIncidentsLoading(true);
    setIncidentsError('');
    try {
      const serverMode = (controlId || '') === 'ALL';
      const effSearch = searchOverride !== undefined ? searchOverride : incidentsSearch;
      const effStatus = statusOverride !== undefined ? statusOverride : incidentsStatusFilter;
      const effState = stateOverride !== undefined ? stateOverride : 'ALL';
      const effPage = pageOverride ?? currentPage;
      const effLimit = limitOverride ?? pageSize;
      const effDomain = domainOverride ?? incidentsDomain;

      const res = await api.getRiskIncidents({
        controlId,
        refresh: forceRefresh,
        page: serverMode ? effPage : undefined,
        limit: serverMode ? effLimit : undefined,
        search: serverMode ? effSearch : undefined,
        status: serverMode ? effStatus : undefined,
        state: serverMode ? effState : undefined,
        domain: effDomain
      });
      if (res && res.success) {
        setIncidentsData(res.items || []);
        // Backend resolves unknown IDs to the top live control:
        // keep the dropdown in sync with what is actually displayed.
        if (res.selectedControlId && res.selectedControlId !== 'ALL' && res.selectedControlId !== controlId) {
          setSelectedIncidentsControlId(res.selectedControlId);
        }
        if (serverMode && typeof (res.filteredCount ?? res.totalCount) === 'number') {
          setIncidentsServerTotal(res.filteredCount ?? res.totalCount);
        }
        if (serverMode && typeof res.totalCount === 'number') {
          setIncidentsServerGrandTotal(res.totalCount);
        }
        if (Array.isArray(res.availableControls)) {
          setAvailableIncidentControls(res.availableControls);
        }
        if (res.domainKpis) {
          setIncidentsDomainKpis({
            access: {
              total: res.domainKpis.access?.total || 0,
              assigned: res.domainKpis.access?.assigned || 0,
              accepted: res.domainKpis.access?.accepted || 0,
              remediate: res.domainKpis.access?.inRemediation ?? res.domainKpis.access?.remediate ?? 0,
              resolved: res.domainKpis.access?.closedOrResolved ?? res.domainKpis.access?.resolved ?? 0,
            },
            transaction: {
              total: res.domainKpis.transaction?.total || 0,
              assigned: res.domainKpis.transaction?.assigned || 0,
              accepted: res.domainKpis.transaction?.accepted || 0,
              remediate: res.domainKpis.transaction?.inRemediation ?? res.domainKpis.transaction?.remediate ?? 0,
              resolved: res.domainKpis.transaction?.closedOrResolved ?? res.domainKpis.transaction?.resolved ?? 0,
            }
          });
        }
        if (res.kpis) {
          const raw = res.kpis;
          const kpiSum = (raw.assigned || 0) + (raw.inRemediation || 0) + (raw.accepted || 0) + (raw.closedOrResolved || 0);
          setIncidentsKpis({
            ...raw,
            total: Math.max(raw.total || 0, kpiSum, raw.assigned || 0)
          });
        }
        setIncidentsSyncState({
          cacheStatus: res.cacheStatus || 'READY',
          fetchedCount: res.fetchedCount,
          totalCount: res.totalCount,
          lastSyncedAt: res.lastSyncedAt,
          message: res.message
        });

        // Polling if background sync is active
        if (res.cacheStatus === 'SYNCING') {
          if (!incidentsPollingRef.current) {
            incidentsPollingRef.current = setInterval(async () => {
              try {
                const pollRes = await api.getRiskIncidents({ controlId });
                if (pollRes && pollRes.success) {
                  setIncidentsData(pollRes.items || []);
                  if (pollRes.kpis) {
                    const raw = pollRes.kpis;
                    const kpiSum = (raw.assigned || 0) + (raw.inRemediation || 0) + (raw.accepted || 0) + (raw.closedOrResolved || 0);
                    setIncidentsKpis({
                      ...raw,
                      total: Math.max(raw.total || 0, kpiSum, raw.assigned || 0)
                    });
                  }
                  setIncidentsSyncState({
                    cacheStatus: pollRes.cacheStatus || 'READY',
                    fetchedCount: pollRes.fetchedCount,
                    totalCount: pollRes.totalCount,
                    lastSyncedAt: pollRes.lastSyncedAt,
                    message: pollRes.message
                  });
                  if (pollRes.cacheStatus === 'READY' || pollRes.cacheStatus === 'ERROR') {
                    if (incidentsPollingRef.current) {
                      clearInterval(incidentsPollingRef.current);
                      incidentsPollingRef.current = null;
                    }
                  }
                }
              } catch (pollErr) {
                console.warn('Incident sync polling error:', pollErr);
              }
            }, 3000);
          }
        } else {
          if (incidentsPollingRef.current) {
            clearInterval(incidentsPollingRef.current);
            incidentsPollingRef.current = null;
          }
        }
      } else {
        setIncidentsError(res?.message || 'Unable to retrieve continuous monitoring incidents.');
      }
    } catch (err: any) {
      console.error('Failed to load risk incidents:', err);
      setIncidentsError(err.message || 'Unable to retrieve continuous monitoring incidents.');
    } finally {
      setIncidentsLoading(false);
    }
  };

  // Bulk export reader for the ALL-controls incidents view.
  // The table only ever holds one server page, so an export of the filtered or
  // full result set has to page the backend until every row is collected.
  const EXPORT_CHUNK_SIZE = 5000;
  const EXPORT_MAX_ROWS = 250000; // hard stop so a runaway count cannot hang the tab

  const fetchAllIncidentsForExport = async (scope: 'FILTERED' | 'ALL'): Promise<any[]> => {
    const applyFilters = scope === 'FILTERED';
    const expected = applyFilters ? incidentsServerTotal : incidentsServerGrandTotal;
    const collected: any[] = [];
    const seenIds = new Set<string>();
    let page = 1;

    while (collected.length < EXPORT_MAX_ROWS) {
      const res = await api.getRiskIncidents({
        controlId: 'ALL',
        page,
        limit: EXPORT_CHUNK_SIZE,
        search: applyFilters ? incidentsSearch : undefined,
        status: applyFilters ? incidentsStatusFilter : 'ALL',
        state: 'ALL',
        domain: incidentsDomain
      });

      if (!res || res.success === false) {
        throw new Error(res?.message || res?.error || 'Unable to read incidents for export.');
      }

      const batch: any[] = Array.isArray(res.items) ? res.items : [];
      if (batch.length === 0) break;

      for (const row of batch) {
        // Guard against a duplicated page if the dataset shifts mid-export.
        const key = `${row?.controlId ?? ''}::${row?.id ?? ''}`;
        if (row?.id !== undefined && seenIds.has(key)) continue;
        if (row?.id !== undefined) seenIds.add(key);
        collected.push(row);
      }

      const reportedTotal = typeof res.filteredCount === 'number' ? res.filteredCount : expected;
      if (batch.length < EXPORT_CHUNK_SIZE) break;
      if (reportedTotal > 0 && collected.length >= reportedTotal) break;
      page += 1;
    }

    if (expected > 0 && collected.length < expected) {
      console.warn(
        `[Reports] Incident export collected ${collected.length} of ${expected} expected rows.`
      );
    }
    return collected;
  };

  // Loader 3: User Role Mappings
  const loadUserRoleMappings = async () => {
    setUserRoleLoading(true);
    setUserRoleError('');
    try {
      // Load users, role hierarchy report, and role privilege summary from PostgreSQL in parallel
      const [res, hierRes, summaryRes] = await Promise.all([
        api.getUsers(undefined, 1, 10000, undefined, undefined, 'database'),
        hierarchyData && hierarchyData.length > 0
          ? Promise.resolve({ items: hierarchyData })
          : api.getRoleHierarchyReport().catch(() => ({ items: [] })),
        api.getRolePrivilegeSummary().catch(() => ({ items: [] }))
      ]);

      const summaryCountMap = new Map<string, number>();
      const summaryItems = Array.isArray(summaryRes?.items) ? summaryRes.items : [];
      summaryItems.forEach((s: any) => {
        const countVal = Number(s.totalCount) || 0;
        if (s.roleCode) summaryCountMap.set(String(s.roleCode).trim().toLowerCase(), countVal);
        if (s.roleName) summaryCountMap.set(String(s.roleName).trim().toLowerCase(), countVal);
      });

      if (hierRes?.items && Array.isArray(hierRes.items) && (!hierarchyData || hierarchyData.length === 0)) {
        setHierarchyData(hierRes.items);
      }

      const hierItems = (hierRes?.items && Array.isArray(hierRes.items)) ? hierRes.items : (hierarchyData || []);

      // Build authoritative role code & name -> privileges lookup map
      const rolePrivilegeMap = new Map<string, Array<{ code: string; name: string; description?: string }>>();
      hierItems.forEach((h: any) => {
        if (!h.privileges || !Array.isArray(h.privileges) || h.privileges.length === 0) return;
        const keys = [
          h.roleCode ? String(h.roleCode).trim().toLowerCase() : '',
          h.roleName ? String(h.roleName).trim().toLowerCase() : '',
          h.childRole ? String(h.childRole).trim().toLowerCase() : ''
        ].filter(Boolean);

        keys.forEach(k => {
          const existing = rolePrivilegeMap.get(k) || [];
          const existingCodes = new Set(existing.map(p => p.code));
          h.privileges.forEach((p: any) => {
            const pCode = typeof p === 'string' ? p : (p.code || p.name || '');
            const pName = typeof p === 'string' ? p : (p.name || p.code || '');
            const pDesc = typeof p === 'object' ? (p.description || '') : '';
            if (pCode && !existingCodes.has(pCode)) {
              existingCodes.add(pCode);
              existing.push({ code: pCode, name: pName, description: pDesc });
            }
          });
          rolePrivilegeMap.set(k, existing);
        });
      });

      const rawUsers = res?.users || [];

      const expandedRows: any[] = [];
      rawUsers.forEach((u: any) => {
        const username = u.userName || '—';
        const displayName = u.displayName || '—';
        const email = u.email || '—';
        const status = u.active ? 'Active' : 'Inactive';
        const roles = u.assignedRoles || [];

        if (roles.length === 0) {
          expandedRows.push({
            id: `${u.id || username}_none`,
            userId: u.id ? String(u.id) : '',
            username,
            displayName,
            email,
            status,
            roleName: '(No Assigned Roles)',
            roleCode: '—',
            category: '—',
            isCustom: false,
            privileges: [],
            privilegeCount: 0
          });
        } else {
          roles.forEach((r: any, idx: number) => {
            const roleName = typeof r === 'string' ? r : (r.roleName || r.displayName || r.roleCode || 'Unknown Role');
            const roleCode = typeof r === 'string' ? r : (r.roleCode || '—');
            const category = typeof r === 'object' && r.category ? r.category : 'Job';
            const isCustom = typeof r === 'object' ? Boolean(r.isCustom) : false;

            const rCodeKey = roleCode ? roleCode.trim().toLowerCase() : '';
            const rNameKey = roleName ? roleName.trim().toLowerCase() : '';
            const matchedPrivs = rolePrivilegeMap.get(rCodeKey) ||
              rolePrivilegeMap.get(rNameKey) ||
              (Array.isArray(r.privileges) ? r.privileges : []);

            const summaryTotal = summaryCountMap.get(rCodeKey) ?? summaryCountMap.get(rNameKey);

            expandedRows.push({
              id: `${u.id || username}_${roleCode}_${idx}`,
              userId: u.id ? String(u.id) : '',
              username,
              displayName,
              email,
              status,
              roleName,
              roleCode,
              category,
              isCustom,
              privileges: matchedPrivs,
              privilegeCount: summaryTotal !== undefined ? summaryTotal : matchedPrivs.length
            });
          });
        }
      });

      setUserRoleData(expandedRows);
    } catch (err: any) {
      console.error('Failed to load user role mappings:', err);
      setUserRoleError('Unable to load user role mappings from identity service.');
    } finally {
      setUserRoleLoading(false);
    }
  };

  // Loader 4: Role Hierarchy & Privilege Summary
  const loadRolePrivilegeSummary = async (forceRefresh = false) => {
    setHierarchyLoading(true);
    setHierarchyError('');
    if (forceRefresh) clearClientApiCache();
    try {
      const res = await api.getRolePrivilegeSummary(forceRefresh);
      if (res?.items && Array.isArray(res.items) && res.items.length > 0) {
        setRhSummaryData(res.items);
      }
    } catch (err: any) {
      console.error('Failed to load role privilege summary:', err);
    } finally {
      setHierarchyLoading(false);
    }
  };

  const loadRoleHierarchy = async (forceRefresh = false) => {
    setHierarchyLoading(true);
    setHierarchyError('');
    setHierarchyIntegrationNotice('');
    if (forceRefresh) clearClientApiCache();
    try {
      const [res, summaryRes] = await Promise.all([
        api.getRoleHierarchyReport(forceRefresh).catch((e) => {
          console.warn('[Reports] Role hierarchy fetch notice:', e);
          return null;
        }),
        api.getRolePrivilegeSummary(forceRefresh).catch((e) => {
          console.warn('[Reports] Role privilege summary fetch notice:', e);
          return null;
        })
      ]);

      let summaryList: any[] = [];
      if (summaryRes?.items && Array.isArray(summaryRes.items) && summaryRes.items.length > 0) {
        summaryList = summaryRes.items;
      } else if (res?.summaryItems && Array.isArray(res.summaryItems) && res.summaryItems.length > 0) {
        summaryList = res.summaryItems;
      } else if (res?.items && Array.isArray(res.items) && res.items.length > 0) {
        // Fallback: extract distinct roles directly from hierarchy items
        const roleMap = new Map<string, any>();
        for (const item of res.items) {
          const code = String(item.roleCode || item.childRole || '').trim();
          if (code && !roleMap.has(code.toLowerCase())) {
            const count = Array.isArray(item.privileges) ? item.privileges.length : (item.privilegeCount || 0);
            roleMap.set(code.toLowerCase(), {
              roleCode: code,
              roleName: item.roleName || item.childRoleName || code,
              directCount: 0,
              indirectCount: count,
              totalCount: count
            });
          }
        }
        summaryList = Array.from(roleMap.values());
      }

      if (summaryList.length > 0) {
        setRhSummaryData(summaryList);
      }

      if (res?.items && Array.isArray(res.items)) {
        setHierarchyData(res.items);
        if (res.items.length > 0 && !rhSelectedRoleForTree) {
          const defaultJob = res.items.find((i: any) => i.category === 'Job') || res.items[0];
          setRhSelectedRoleForTree(defaultJob.roleName || defaultJob.childRole);
        }
      } else if (res?.integrationRequired) {
        setHierarchyIntegrationNotice(res.message || 'Live role hierarchy trees require privileged security catalog sync.');
        setHierarchyData([]);
      }
    } catch (err: any) {
      console.error('Failed to load role hierarchy:', err);
      setHierarchyError('Unable to retrieve role inheritance hierarchy.');
    } finally {
      setHierarchyLoading(false);
    }
  };

  const loadRoleTree = async (roleName: string) => {
    if (!roleName) return;
    setRhSelectedRoleForTree(roleName);
    setRhTreeLoading(true);
    try {
      const res = await api.getRoleHierarchy(roleName);
      if (res && (res.success || res.childrenTree || res.parents)) {
        setRhTreeData(res);
        const exp = new Set<string>();
        exp.add(roleName.toLowerCase());
        if (res.roleName) exp.add(res.roleName.toLowerCase());
        if (res.roleCode) exp.add(res.roleCode.toLowerCase());
        (res.childrenTree || []).forEach((c: any) => {
          if (c.name) exp.add(c.name.toLowerCase());
          if (c.code) exp.add(c.code.toLowerCase());
        });
        setRhExpandedNodes(exp);
      } else {
        setRhTreeData(null);
      }
    } catch (err) {
      console.error('Failed to load role tree:', err);
      setRhTreeData(null);
    } finally {
      setRhTreeLoading(false);
    }
  };

  const toggleTreeNode = (nodeKey: string) => {
    setRhExpandedNodes(prev => {
      const next = new Set(prev);
      const key = nodeKey.toLowerCase();
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const togglePrivilegeNode = (nodeKey: string) => {
    setRhExpandedPrivileges(prev => {
      const next = new Set(prev);
      const key = nodeKey.toLowerCase();
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleOpenTreeModal = (roleName: string) => {
    setRhTreeHistory([]);
    setRhTreeModalOpen(true);
    loadRoleTree(roleName);
  };

  const handleBackToSummary = () => {
    setSelectedRolePrivilegeCode(null);
    setRhPrivilegeDetailData(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('roleCode');
      window.history.pushState({}, '', url.toString());
    } catch (_) { }
  };

  const loadPrivilegeDetail = async (roleCode: string, roleName?: string, forceRefresh = false) => {
    const cleanCode = String(roleCode || '').trim();
    if (!cleanCode) return;
    setSelectedRolePrivilegeCode(cleanCode);
    setSelectedRolePrivilegeName(roleName || cleanCode);
    setRhPrivilegeDetailLoading(true);
    setRhPrivilegeDetailError('');
    setRhPrivilegeDetailData(null);
    setRhPrivilegeDetailTab('all');
    setRolePrivilegeDetailSearch('');
    setRolePrivilegeDetailPage(1);

    try {
      const url = new URL(window.location.href);
      url.searchParams.set('roleCode', cleanCode);
      window.history.pushState({}, '', url.toString());
    } catch (_) { }

    try {
      const res = await api.getCompletePrivilegeCount(cleanCode, forceRefresh);
      if (res && res.success) {
        setRhPrivilegeDetailData(res);
        if (res.roleName) setSelectedRolePrivilegeName(res.roleName);
        setRhSummaryData(prev => prev.map(item => {
          if (item.roleCode.toLowerCase() === cleanCode.toLowerCase()) {
            return {
              ...item,
              roleName: res.roleName || item.roleName,
              directCount: res.directCount,
              indirectCount: res.indirectCount,
              totalCount: res.totalCount
            };
          }
          return item;
        }));
      } else {
        setRhPrivilegeDetailError(res?.error || 'Unable to fetch privilege details.');
      }
    } catch (err: any) {
      console.error('Failed to load privilege detail:', err);
      setRhPrivilegeDetailError('Unable to fetch privilege details from Oracle Fusion.');
    } finally {
      setRhPrivilegeDetailLoading(false);
    }
  };

  const handleSyncHierarchyLive = async () => {
    setRhSyncing(true);
    try {
      await api.syncRoleHierarchy();
      await loadRoleHierarchy(true);
    } catch (err: any) {
      console.error('Live sync error:', err);
      setHierarchyError('Failed to synchronize live hierarchy from Oracle Fusion.');
    } finally {
      setRhSyncing(false);
    }
  };

  const expandAllTreeNodes = () => {
    if (!rhTreeData) return;
    const allKeys = new Set<string>();
    const collectKeys = (node: any) => {
      if (node.name) allKeys.add(node.name.toLowerCase());
      if (node.children && node.children.length > 0) {
        node.children.forEach(collectKeys);
      }
    };
    allKeys.add(rhTreeData.roleName.toLowerCase());
    (rhTreeData.childrenTree || []).forEach(collectKeys);
    setRhExpandedNodes(allKeys);
  };

  const collapseAllTreeNodes = () => {
    setRhExpandedNodes(new Set());
  };

  const renderHierarchyNode = (node: any, level = 0) => {
    const nodeKey = (node.code || node.name).toLowerCase();
    const isExpanded = rhExpandedNodes.has(nodeKey) || rhExpandedNodes.has(node.name.toLowerCase());
    const hasChildren = node.children && node.children.length > 0;
    const hasPrivileges = node.privileges && node.privileges.length > 0;
    const isPrivExpanded = rhExpandedPrivileges.has(nodeKey);

    return (
      <div key={`${node.code || node.name}-${level}`} style={{ marginLeft: level > 0 ? `${Math.min(level * 22, 88)}px` : '0', marginBottom: '0.65rem' }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.65rem 0.9rem',
          borderRadius: '8px',
          backgroundColor: level === 0 ? 'rgba(37, 99, 235, 0.08)' : 'var(--bg-secondary)',
          border: level === 0 ? '1px solid rgba(37, 99, 235, 0.35)' : '1px solid var(--border-color)',
          transition: 'all 0.15s ease'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flex: 1, minWidth: 0 }}>
            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggleTreeNode(node.code || node.name)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  padding: '2px',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  alignItems: 'center'
                }}
                title={isExpanded ? 'Collapse sub-roles' : 'Expand sub-roles'}
              >
                {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
            ) : (
              <div style={{ width: '16px' }} />
            )}

            <div style={{
              width: '28px',
              height: '28px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: level === 0 ? '#2563EB' : 'rgba(59, 130, 246, 0.1)',
              color: level === 0 ? '#ffffff' : 'var(--accent-blue)',
              flexShrink: 0
            }}>
              {level === 0 ? <Shield size={16} /> : <FolderTree size={15} />}
            </div>

            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <span
                  style={{ fontWeight: 600, fontSize: '0.88rem', color: 'var(--text-primary)', cursor: 'pointer' }}
                  onClick={() => {
                    if (rhTreeData?.roleName && rhTreeData.roleName !== node.name) {
                      setRhTreeHistory(prev => [...prev, rhTreeData.roleCode || rhTreeData.roleName]);
                    }
                    loadRoleTree(node.code || node.name);
                  }}
                  title="Click to focus this role"
                >
                  {node.name}
                </span>
                {node.code && <code style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>{node.code}</code>}
                <span className={`badge ${node.type === 'JOB' ? 'badge-primary' : 'badge-gold'}`} style={{ fontSize: '0.66rem' }}>
                  {node.type || node.category || 'Duty'}
                </span>
                {node.relationship && (
                  <span className="badge badge-neutral" style={{ fontSize: '0.64rem' }}>
                    {node.relationship}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
            {hasPrivileges ? (
              <button
                type="button"
                onClick={() => togglePrivilegeNode(node.code || node.name)}
                className="badge badge-neutral"
                style={{
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontSize: '0.7rem',
                  border: '1px solid var(--border-color)',
                  backgroundColor: isPrivExpanded ? 'rgba(234, 179, 8, 0.15)' : 'transparent',
                  color: isPrivExpanded ? 'var(--accent-gold)' : 'var(--text-secondary)'
                }}
                title="Click to toggle functional privileges"
              >
                <Key size={12} />
                <span>{node.privileges.length} Privileges</span>
                {isPrivExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </button>
            ) : (
              <span
                className="badge badge-neutral"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontSize: '0.7rem',
                  border: '1px solid var(--border-color)',
                  opacity: 0.65,
                  color: 'var(--text-muted)'
                }}
                title="This inherited role has 0 functional privileges"
              >
                <Key size={12} />
                <span>0 Privileges</span>
              </span>
            )}

          </div>
        </div>

        {/* Privileges under this role */}
        {hasPrivileges && isPrivExpanded && (
          <div style={{
            marginLeft: '2rem',
            marginTop: '0.4rem',
            marginBottom: '0.5rem',
            padding: '0.65rem 0.9rem',
            backgroundColor: 'var(--bg-tertiary)',
            borderRadius: '6px',
            border: '1px solid var(--border-color)'
          }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.4rem', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <Key size={12} style={{ color: 'var(--accent-gold)' }} />
              <span>Granted Functional Privileges ({node.privileges.length}):</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', maxHeight: '180px', overflowY: 'auto' }}>
              {node.privileges.map((p: any, idx: number) => (
                <span
                  key={`p-${node.code || node.name}-${idx}`}
                  title={p.description ? `${p.name || p.code} (${p.code})\n\nDescription: ${p.description}` : `${p.name || p.code} (${p.code})`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.3rem',
                    fontSize: '0.72rem',
                    backgroundColor: 'var(--bg-primary)',
                    padding: '0.2rem 0.5rem',
                    borderRadius: '4px',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-secondary)',
                    cursor: p.description ? 'help' : 'default'
                  }}
                >
                  <code style={{ fontSize: '0.7rem', color: 'var(--text-primary)' }}>{p.code || p.name}</code>
                  {p.name && p.name !== p.code && <span style={{ opacity: 0.75 }}>({p.name})</span>}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Child duties */}
        {hasChildren && isExpanded && (
          <div style={{ marginTop: '0.5rem', borderLeft: '2px solid var(--border-color)', paddingLeft: '0.75rem' }}>
            {node.children.map((child: any) => renderHierarchyNode(child, level + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderHierarchyTreeContent = (isModal = false) => {
    if (rhTreeLoading) {
      return (
        <ContentLoadingState
          title="Loading Role Hierarchy Tree..."
          subtitle="Tracing Job ➔ Duty ➔ Privileges relationships from Oracle Fusion"
          minHeight="280px"
        />
      );
    }

    if (!rhTreeData) {
      return (
        <div style={{ padding: '3.5rem 1rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
          <FolderTree size={36} style={{ margin: '0 auto 0.75rem auto', opacity: 0.4 }} />
          <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>No Role Selected</div>
          <div style={{ fontSize: '0.82rem', marginTop: '0.25rem', color: 'var(--text-muted)' }}>
            Select a role from the focus selector or click &quot;View Tree&quot; in the explorer table to inspect its full inheritance hierarchy.
          </div>
        </div>
      );
    }

    const exportRows = (() => {
      const rows: Array<{
        roleName: string;
        roleCode: string;
        roleCategory: string;
        inheritedRoleName: string;
        inheritedRoleCode: string;
        inheritedRoleType: string;
        inheritedRolePrivilegeCount: number;
        privilegeName: string;
        privilegeCode: string;
      }> = [];
      const rName = rhTreeData.roleName || '';
      const rCode = rhTreeData.roleCode || '';
      const rCat = rhTreeData.category || '';

      const directPrivs = Array.isArray(rhTreeData.privileges) ? rhTreeData.privileges : [];
      for (const p of directPrivs) {
        rows.push({
          roleName: rName,
          roleCode: rCode,
          roleCategory: rCat,
          inheritedRoleName: '(Direct)',
          inheritedRoleCode: rCode,
          inheritedRoleType: 'DIRECT',
          inheritedRolePrivilegeCount: directPrivs.length,
          privilegeName: p.name || p.code || '',
          privilegeCode: p.code || p.name || '',
        });
      }

      for (const child of rhTreeData.childrenTree || []) {
        const privs = Array.isArray(child.privileges) ? child.privileges : [];
        if (privs.length === 0) {
          rows.push({
            roleName: rName,
            roleCode: rCode,
            roleCategory: rCat,
            inheritedRoleName: child.name || child.code || '',
            inheritedRoleCode: child.code || '',
            inheritedRoleType: child.type || child.category || 'DUTY',
            inheritedRolePrivilegeCount: 0,
            privilegeName: '',
            privilegeCode: '',
          });
        } else {
          for (const p of privs) {
            rows.push({
              roleName: rName,
              roleCode: rCode,
              roleCategory: rCat,
              inheritedRoleName: child.name || child.code || '',
              inheritedRoleCode: child.code || '',
              inheritedRoleType: child.type || child.category || 'DUTY',
              inheritedRolePrivilegeCount: privs.length,
              privilegeName: p.name || p.code || '',
              privilegeCode: p.code || p.name || '',
            });
          }
        }
      }
      return rows;
    })();

    const rootNode = {
      name: rhTreeData.roleName,
      code: rhTreeData.roleCode,
      type: rhTreeData.category === 'Duty' ? 'DUTY' : 'JOB',
      category: rhTreeData.category,
      relationship: 'Root Focus Role',
      privileges: rhTreeData.privileges || [],
      children: rhTreeData.childrenTree || [],
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {/* Tree Stats Bar */}
        <div style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.9rem 1.15rem',
          backgroundColor: 'var(--bg-secondary)',
          borderRadius: '8px',
          border: '1px solid var(--border-color)',
          gap: '0.75rem'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            {rhTreeHistory.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const prev = rhTreeHistory[rhTreeHistory.length - 1];
                  setRhTreeHistory(h => h.slice(0, -1));
                  loadRoleTree(prev);
                }}
                className="btn btn-secondary"
                style={{
                  padding: '0.35rem 0.65rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  fontSize: '0.78rem',
                  borderRadius: '6px',
                  flexShrink: 0
                }}
                title={`Back to ${rhTreeHistory[rhTreeHistory.length - 1]}`}
              >
                <ArrowLeft size={15} />
                <span>Back</span>
              </button>
            )}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
                <span style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>{rhTreeData.roleName}</span>
                <code style={{ fontSize: '0.8rem' }}>{rhTreeData.roleCode}</code>
                <span className="badge badge-primary" style={{ fontSize: '0.7rem' }}>{rhTreeData.category}</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Total Descendant Roles: <strong>{rhTreeData.totalDescendants}</strong> &bull; Direct Duties: <strong>{rhTreeData.childrenTree?.length || 0}</strong> &bull; Direct Privileges: <strong>{rhTreeData.privileges?.length || 0}</strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            {exportRows.length > 0 && (
              <EnterpriseExportControl
                filename={`role_hierarchy_${(rhTreeData.roleCode || rhTreeData.roleName || 'export').replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase()}`}
                sheetName="Role Hierarchy"
                reportTitle={`Role Hierarchy Explorer — ${rhTreeData.roleName} (${rhTreeData.roleCode})`}
                dataSource="Oracle Fusion Security Cloud (Inherited Roles + Privilege Summary)"
                entityName="Hierarchy Rows"
                buttonText="Export"
                size="sm"
                currentPageData={exportRows}
                filteredCount={exportRows.length}
                totalCount={exportRows.length}
                availableColumns={[
                  { key: 'roleName', label: 'Role Name', defaultSelected: true },
                  { key: 'roleCode', label: 'Role Code', defaultSelected: true },
                  { key: 'roleCategory', label: 'Role Category', defaultSelected: false },
                  { key: 'inheritedRoleName', label: 'Inherited Role Name', defaultSelected: true },
                  { key: 'inheritedRoleCode', label: 'Inherited Role Code', defaultSelected: true },
                  { key: 'inheritedRoleType', label: 'Inherited Role Type', defaultSelected: true },
                  { key: 'inheritedRolePrivilegeCount', label: 'Inherited Role Privilege Count', defaultSelected: true },
                  { key: 'privilegeName', label: 'Privilege Name', defaultSelected: true },
                  { key: 'privilegeCode', label: 'Privilege Code', defaultSelected: true },
                ]}
                onFetchScopeData={async () => exportRows}
              />
            )}
          </div>
        </div>

        {/* Section 1: Parent Grantor Roles */}
        {rhTreeData.parents && rhTreeData.parents.length > 0 && (
          <div style={{
            padding: '0.85rem 1rem',
            backgroundColor: 'var(--bg-secondary)',
            borderRadius: '8px',
            border: '1px solid var(--border-color)'
          }}>
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <Layers size={14} style={{ color: 'var(--accent-blue)' }} />
              <span>Parent Roles that Inherit or Grant this Role ({rhTreeData.parents.length}):</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
              {rhTreeData.parents.map((p: any) => (
                <button
                  key={`parent-${p.name}`}
                  type="button"
                  onClick={() => {
                    if (rhTreeData?.roleName) {
                      setRhTreeHistory(prev => [...prev, rhTreeData.roleName]);
                    }
                    loadRoleTree(p.name);
                  }}
                  className="badge badge-blue"
                  style={{
                    cursor: 'pointer',
                    padding: '0.3rem 0.65rem',
                    fontSize: '0.76rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    border: '1px solid rgba(37, 99, 235, 0.25)',
                    transition: 'all 0.15s ease'
                  }}
                  title={`Focus parent role: ${p.name}`}
                >
                  <span>{p.name}</span>
                  <span style={{ opacity: 0.7, fontSize: '0.68rem' }}>({p.type || 'ROLE'})</span>
                  <ArrowRight size={11} />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Section 2: Recursive Hierarchy Tree */}
        <div style={{
          padding: '1rem',
          backgroundColor: 'var(--bg-tertiary)',
          borderRadius: '8px',
          border: '1px solid var(--border-color)',
          maxHeight: isModal ? '55vh' : 'auto',
          overflowY: isModal ? 'auto' : 'visible'
        }}>
          <div style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <FolderTree size={14} style={{ color: 'var(--accent-gold)' }} />
            <span>Inheritance Tree: Job Role &rarr; Duty Role &rarr; Privileges</span>
          </div>

          {renderHierarchyNode(rootNode, 0)}
        </div>
      </div>
    );
  };

  // Loader 5: Audit History (chunked live query aligned with Audit Trail)
  const loadAuditHistory = async (
    overrideProdId?: string,
    overrideBOId?: string,
    overrideFromDate?: string,
    overrideToDate?: string,
    overrideAction?: string,
    overrideUser?: string
  ) => {
    const rawFrom = overrideFromDate !== undefined ? overrideFromDate : auditFromDate;
    const rawTo = overrideToDate !== undefined ? overrideToDate : auditToDate;
    const qFrom = rawFrom ? (normalizeManualDate(rawFrom) || '') : '';
    const qTo = rawTo ? (normalizeManualDate(rawTo) || '') : '';
    const qAction = overrideAction !== undefined ? overrideAction : auditActionFilter;
    const qUser = overrideUser !== undefined ? overrideUser : auditUserQuery;

    if (!qFrom || !qTo) {
      setAuditError('Please enter valid From Date and To Date values (YYYY-MM-DD).');
      return;
    }
    if (qFrom !== rawFrom) setAuditFromDate(qFrom);
    if (qTo !== rawTo) setAuditToDate(qTo);
    if (qFrom < MIN_ALLOWED_AUDIT_DATE) {
      setAuditError('Audit records are available from 01 Jan 2025 to present. Prior years are not supported.');
      return;
    }
    if (qTo > getTodayIsoDate()) {
      setAuditError('Future dates beyond the current date are not supported.');
      return;
    }
    if (qTo < qFrom) {
      setAuditError('From Date cannot be after To Date.');
      return;
    }

    auditSearchIdRef.current += 1;
    const currentSearchId = auditSearchIdRef.current;
    auditAbortControllerRef.current?.abort();
    const controller = new AbortController();
    auditAbortControllerRef.current = controller;

    setAuditLoading(true);
    setAuditChunkProgress(null);
    setAuditError('');
    setAuditConfigNotice('');
    setCurrentPage(1);
    setAuditExpandedRowIds(new Set());

    const currentProdId = overrideProdId || selectedAuditProduct;
    const currentBOId = overrideBOId !== undefined ? overrideBOId : selectedAuditBO;
    const prod = auditProducts.find(p => p.id === currentProdId);
    const selectedBO = prod?.businessObjects?.find((b: any) => b.id === currentBOId);

    if (selectedBO && selectedBO.isSupported === false) {
      const firstSupported = (prod?.businessObjects || []).find((b: any) => b.isSupported !== false);
      setAuditConfigNotice(
        `Business Object Type "${selectedBO.displayName}" is available in the Oracle instance, but its payload template is not yet configured. Currently supported for ${cleanAuditProductName(prod?.displayName)}: "${firstSupported?.displayName || 'None'}".`
      );
      setAuditLogs([]);
      setAuditTotalRecords(0);
      setAuditLastQuerySummary(null);
      setAuditHasSearched(false);
      setAuditLoading(false);
      return;
    }

    const reqProduct = prod?.productName || prod?.displayName || currentProdId;
    const reqBO = selectedBO?.displayName || currentBOId || undefined;
    const reqUser = qUser.trim() || undefined;
    const reqAction = qAction !== 'ALL' ? qAction : undefined;
    const prodDisplayName = cleanAuditProductName(prod?.displayName || 'Oracle Fusion');
    const boDisplayName = selectedBO?.displayName || (prod?.requiresBusinessObjectType ? 'Standard Object' : 'All Platform Events');

    const pendingChunks: AuditDateChunk[] = build30DayChunks(qFrom, qTo);
    const minInitialRecords = Math.max(20, pageSize);
    const accumulatedLogs: any[] = [];
    let accumulatedTotal = 0;
    let completedChunks = 0;
    let hasShownInitial = false;
    let resolvedProdDisplayName = prodDisplayName;
    let resolvedBoDisplayName = boDisplayName;

    try {
      while (pendingChunks.length > 0) {
        if (auditSearchIdRef.current !== currentSearchId || controller.signal.aborted) return;
        const chunk = pendingChunks.shift()!;

        if (hasShownInitial) {
          setAuditChunkProgress({
            loadedChunks: completedChunks,
            totalChunks: completedChunks + pendingChunks.length + 1,
            currentRange: `${chunk.fromDate} – ${chunk.toDate}`
          });
        }

        let res: any;
        try {
          res = await api.getAuditLogs(
            {
              product: reqProduct,
              businessObjectType: reqBO,
              fromDate: chunk.fromDate,
              toDate: chunk.toDate,
              username: reqUser,
              action: reqAction,
              pageNumber: 1,
              pageSize: 500
            },
            undefined,
            { signal: controller.signal }
          );
        } catch (chunkErr: any) {
          if (chunkErr?.name === 'AbortError' || controller.signal.aborted || auditSearchIdRef.current !== currentSearchId) {
            return;
          }
          const errMsg = chunkErr?.response?.data?.message || chunkErr?.message || '';
          if (isAuditTimeoutFailure(errMsg)) {
            const halves = splitChunkInHalf(chunk);
            if (halves) {
              pendingChunks.unshift(halves[0], halves[1]);
              continue;
            }
          }
          if (!hasShownInitial && accumulatedLogs.length === 0) {
            throw chunkErr;
          }
          completedChunks += 1;
          continue;
        }

        if (auditSearchIdRef.current !== currentSearchId || controller.signal.aborted) return;

        if (res?.notConfigured) {
          if (!hasShownInitial) {
            setAuditConfigNotice(res.message || 'Business Object Type is not yet configured.');
            setAuditError('');
            setAuditLogs([]);
            setAuditTotalRecords(0);
            setAuditLastQuerySummary(null);
            setAuditHasSearched(false);
          }
          setAuditChunkProgress(null);
          return;
        }

        if (res?.auditUnavailable) {
          const msg = res.message || 'Unable to retrieve audit history.';
          if (isAuditTimeoutFailure(msg)) {
            const halves = splitChunkInHalf(chunk);
            if (halves) {
              pendingChunks.unshift(halves[0], halves[1]);
              continue;
            }
          }
          if (!hasShownInitial && accumulatedLogs.length === 0) {
            setAuditError(
              isAuditTimeoutFailure(msg)
                ? `${msg} Even a 1-day window exceeded the timeout; try adding a Username or Event Type filter.`
                : msg
            );
            setAuditConfigNotice('');
            setAuditLogs([]);
            setAuditTotalRecords(0);
            setAuditLastQuerySummary(null);
            setAuditHasSearched(false);
            setAuditChunkProgress(null);
            return;
          }
          completedChunks += 1;
          continue;
        }

        completedChunks += 1;
        const chunkLogs: any[] = Array.isArray(res?.logs) ? res.logs : (Array.isArray(res?.items) ? res.items : []);
        const chunkTotal = res?.totalRecords !== undefined ? Number(res.totalRecords) : chunkLogs.length;
        accumulatedLogs.push(...chunkLogs);
        accumulatedTotal += chunkTotal;

        if (res?.productDisplayName) resolvedProdDisplayName = cleanAuditProductName(res.productDisplayName);
        if (res?.businessObjectDisplayName) resolvedBoDisplayName = res.businessObjectDisplayName;
        if (res?.dataSource) setAuditDataSource(res.dataSource);

        const isLastChunk = pendingChunks.length === 0;
        if (!hasShownInitial && (accumulatedLogs.length >= minInitialRecords || isLastChunk)) {
          hasShownInitial = true;
          setAuditLoading(false);
          setAuditHasSearched(true);
          setAuditError('');
          setAuditConfigNotice('');
          setCurrentPage(1);
          setAuditLogs([...accumulatedLogs]);
          setAuditTotalRecords(accumulatedTotal);
          setAuditLastQuerySummary({
            productDisplayName: resolvedProdDisplayName,
            businessObjectDisplayName: resolvedBoDisplayName,
            fromDate: qFrom,
            toDate: qTo,
            count: accumulatedTotal
          });
        } else if (hasShownInitial) {
          setAuditLogs([...accumulatedLogs]);
          setAuditTotalRecords(accumulatedTotal);
          setAuditLastQuerySummary({
            productDisplayName: resolvedProdDisplayName,
            businessObjectDisplayName: resolvedBoDisplayName,
            fromDate: qFrom,
            toDate: qTo,
            count: accumulatedTotal
          });
        }
      }

      if (auditSearchIdRef.current === currentSearchId) {
        setAuditChunkProgress(null);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted || auditSearchIdRef.current !== currentSearchId) {
        return;
      }
      console.error('Failed to load audit history:', err);
      const msg = err?.response?.data?.message || err?.message || 'Unable to retrieve audit history.';
      setAuditError(msg);
      setAuditConfigNotice('');
      setAuditHasSearched(true);
      setAuditLogs([]);
      setAuditTotalRecords(0);
      setAuditChunkProgress(null);
    } finally {
      if (auditSearchIdRef.current === currentSearchId) {
        setAuditLoading(false);
        setAuditChunkProgress(null);
      }
    }
  };

  const setAuditQuickRange = (range: 'today' | '7d' | '30d') => {
    const todayStr = getTodayIsoDate();
    let newFrom = auditFromDate;
    const newTo = todayStr;
    if (range === 'today') {
      newFrom = todayStr;
    } else if (range === '7d') {
      newFrom = shiftIsoDate(todayStr, -7);
    } else if (range === '30d') {
      newFrom = shiftIsoDate(todayStr, -29);
    }
    setAuditFromDate(newFrom);
    setAuditToDate(newTo);
    setAuditDateWarning('');
    loadAuditHistory(selectedAuditProduct, selectedAuditBO, newFrom, newTo);
  };

  const handleClearAuditFilters = () => {
    auditSearchIdRef.current += 1;
    auditAbortControllerRef.current?.abort();

    const hcm = auditProducts.find(p => p.id === 'hcm');
    const targetProd = hcm || auditProducts[0];
    const targetProdId = targetProd?.id || 'hcm';
    const supportedBOs = (targetProd?.businessObjects || []).filter((b: any) => b.isSupported !== false);
    const preferredBO = supportedBOs.find((b: any) => b.id.toLowerCase() === 'account' || b.displayName.toLowerCase() === 'account') || supportedBOs[0];
    const targetBOId = (!targetProd?.requiresBusinessObjectType || supportedBOs.length === 0) ? '' : (preferredBO?.id || '');

    const defaultTo = getTodayIsoDate();
    const defaultFrom = shiftIsoDate(defaultTo, -29);

    setSelectedAuditProduct(targetProdId);
    setSelectedAuditBO(targetBOId);
    setAuditFromDate(defaultFrom);
    setAuditToDate(defaultTo);
    setAuditUserQuery('');
    setAuditActionFilter('ALL');
    setCurrentPage(1);
    setAuditExpandedRowIds(new Set());
    setAuditError('');
    setAuditConfigNotice('');
    setAuditDateWarning('');
    setAuditLogs([]);
    setAuditTotalRecords(0);
    setAuditChunkProgress(null);
    setAuditHasSearched(false);
    setAuditLoading(false);
    setAuditLastQuerySummary(null);
  };

  // Initial load when report changes (Audit History waits for user to click Run Query, matching Audit Trail)
  useEffect(() => {
    if (activeReportId !== 'AUDIT_HISTORY') {
      auditSearchIdRef.current += 1;
      auditAbortControllerRef.current?.abort();
    }
    if (activeReportId === 'CONTROL_SUMMARY' && controlsData.length === 0 && !controlsLoading) {
      loadControlsSummary();
    } else if (activeReportId === 'INCIDENTS_DETAILED' && incidentsData.length === 0 && !incidentsLoading) {
      loadRiskIncidents('ALL', false, 1, pageSize, '', 'ALL', 'ALL', incidentsDomain);
    } else if (activeReportId === 'USER_ROLE_MAPPING' && userRoleData.length === 0 && !userRoleLoading) {
      loadUserRoleMappings();
    } else if (activeReportId === 'ROLE_HIERARCHY' && rhSummaryData.length === 0 && !hierarchyLoading) {
      loadRoleHierarchy();
    }
  }, [activeReportId]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const urlRoleCode = params.get('roleCode');
      if (urlRoleCode && activeReportId === 'ROLE_HIERARCHY' && !selectedRolePrivilegeCode) {
        loadPrivilegeDetail(urlRoleCode);
      }
    } catch (_) { }
  }, [activeReportId]);

  const switchIncidentsDomain = (nextDomain: 'ACCESS' | 'TRANSACTION', initialStatus = 'ALL') => {
    setIncidentsDomain(nextDomain);
    setSelectedIncidentsControlId('ALL');
    setIncidentsStatusFilter(initialStatus);
    if (currentPage !== 1) {
      incidentsPageReloadGuard.current = true;
      setCurrentPage(1);
    }
    loadRiskIncidents('ALL', false, 1, pageSize, incidentsSearch, initialStatus, 'ALL', nextDomain);
  };

  // Server-mode incidents paging: shared pager drives backend page fetches.
  useEffect(() => {
    if (!incidentsPagingMountedRef.current) {
      incidentsPagingMountedRef.current = true;
      return;
    }
    if (activeReportId !== 'INCIDENTS_DETAILED' || selectedIncidentsControlId !== 'ALL') return;
    if (incidentsPageReloadGuard.current) {
      incidentsPageReloadGuard.current = false;
      return;
    }
    loadRiskIncidents('ALL', false, currentPage, pageSize, incidentsSearch, incidentsStatusFilter, 'ALL', incidentsDomain);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, pageSize]);

  // Server-mode incidents search (debounced): reset to page 1 and refetch.
  useEffect(() => {
    if (prevIncidentsSearchRef.current === incidentsSearch) return;
    prevIncidentsSearchRef.current = incidentsSearch;
    if (activeReportId !== 'INCIDENTS_DETAILED' || selectedIncidentsControlId !== 'ALL') return;
    const t = setTimeout(() => {
      loadRiskIncidents('ALL', false, 1, pageSize, incidentsSearch, incidentsStatusFilter, 'ALL', incidentsDomain);
    }, 450);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incidentsSearch]);


  // Audit Product Catalog loads lazily: only when the Audit History report is opened
  useEffect(() => {
    let isCancelled = false;
    async function fetchAuditCatalog() {
      try {
        const res = await api.getAuditProducts();
        if (isCancelled) return;
        if (res?.products && Array.isArray(res.products)) {
          setAuditProducts(res.products);
          const targetProd = res.products.find((p: any) => p.id === 'hcm') || res.products[0];
          if (targetProd) {
            setSelectedAuditProduct(targetProd.id);
            if (!targetProd.requiresBusinessObjectType || !targetProd.businessObjects || targetProd.businessObjects.length === 0) {
              setSelectedAuditBO('');
            } else {
              const supportedBOs = targetProd.businessObjects.filter((b: any) => b.isSupported !== false);
              const preferredBO = supportedBOs.find((b: any) => b.id.toLowerCase() === 'account' || b.displayName.toLowerCase() === 'account') || supportedBOs[0] || targetProd.businessObjects[0];
              setSelectedAuditBO(preferredBO?.id || '');
            }
          }
        }
      } catch (e) {
        console.warn('Could not load audit products catalog:', e);
      }
    }
    if (activeReportId === 'AUDIT_HISTORY' && auditProducts.length === 0) {
      fetchAuditCatalog();
    }
    return () => {
      isCancelled = true;
    };
  }, [activeReportId, auditProducts.length]);

  // Update audit business objects dropdown when product changes
  useEffect(() => {
    const prod = auditProducts.find(p => p.id === selectedAuditProduct);
    if (!prod) return;
    if (!prod.requiresBusinessObjectType || !prod.businessObjects || prod.businessObjects.length === 0) {
      setSelectedAuditBO('');
    } else {
      const supportedBOs = prod.businessObjects.filter((b: any) => b.isSupported !== false);
      const alreadyMatches = supportedBOs.some((b: any) => b.id === selectedAuditBO);
      if (!alreadyMatches) {
        const preferred = supportedBOs.find((b: any) => b.id.toLowerCase() === 'account' || b.displayName.toLowerCase() === 'account');
        setSelectedAuditBO(preferred?.id || supportedBOs[0]?.id || '');
      }
    }
  }, [selectedAuditProduct, auditProducts]);

  // Date span validation for Audit History
  useEffect(() => {
    if (auditFromDate && auditToDate) {
      const fromMs = new Date(auditFromDate).getTime();
      const toMs = new Date(auditToDate).getTime();
      if (toMs - fromMs < 0) {
        setAuditDateWarning('From Date cannot be after To Date.');
      } else {
        setAuditDateWarning('');
      }
    }
  }, [auditFromDate, auditToDate]);

  // =============================================================
  // FILTERED DATASETS
  // =============================================================

  // 1. Controls Summary Filtered
  const filteredControls = useMemo(() => {
    return controlsData.filter(ctrl => {
      const q = controlsSearch.toLowerCase().trim();
      const matchesSearch = !q ||
        (ctrl.controlId && String(ctrl.controlId).toLowerCase().includes(q)) ||
        (ctrl.controlName && ctrl.controlName.toLowerCase().includes(q)) ||
        (ctrl.description && ctrl.description.toLowerCase().includes(q)) ||
        (ctrl.controlTypeCode && String(ctrl.controlTypeCode).includes(q));

      const matchesStatus = controlsStatusFilter === 'ALL' ||
        (ctrl.status && String(ctrl.status).toUpperCase() === controlsStatusFilter.toUpperCase());

      // Verified Oracle Type value only (173 = Access, 174 = Transaction).
      // Unknown codes are excluded when a specific type is selected.
      const matchesType = controlsTypeFilter === 'ALL' ||
        (controlsTypeFilter === 'ACCESS' && isAccessControl(ctrl.controlTypeCode)) ||
        (controlsTypeFilter === 'TRANSACTION' && isTransactionControl(ctrl.controlTypeCode));

      const matchesIncidents = controlsIncidentFilter === 'ALL' ||
        (controlsIncidentFilter === 'WITH_INCIDENTS' && (ctrl.totalIncidentCount || 0) > 0) ||
        (controlsIncidentFilter === 'ZERO_INCIDENTS' && (ctrl.totalIncidentCount ?? 0) === 0);

      return matchesSearch && matchesStatus && matchesType && matchesIncidents;
    });
  }, [controlsData, controlsSearch, controlsStatusFilter, controlsTypeFilter, controlsIncidentFilter]);

  // 2. Incidents Detailed Filtered
  const filteredIncidents = useMemo(() => {
    return incidentsData.filter(item => {
      const q = incidentsSearch.toLowerCase().trim();
      const matchesSearch = !q ||
        (item.id && String(item.id).toLowerCase().includes(q)) ||
        (item.controlId && String(item.controlId).toLowerCase().includes(q)) ||
        (item.controlName && item.controlName.toLowerCase().includes(q)) ||
        (item.globalUserName && item.globalUserName.toLowerCase().includes(q)) ||
        (item.userFirstName && item.userFirstName.toLowerCase().includes(q)) ||
        (item.userLastName && item.userLastName.toLowerCase().includes(q)) ||
        (item.role && item.role.toLowerCase().includes(q)) ||
        (item.groupingValue && String(item.groupingValue).toLowerCase().includes(q)) ||
        (item.group && String(item.group).toLowerCase().includes(q)) ||
        (item.resultGroup && String(item.resultGroup).toLowerCase().includes(q)) ||
        (item.investigator && String(item.investigator).toLowerCase().includes(q)) ||
        (item.incidentInformation && item.incidentInformation.toLowerCase().includes(q));

      const matchesStatus = matchesIncidentLifecycleStatus(item, incidentsStatusFilter);

      return matchesSearch && matchesStatus;
    });
  }, [incidentsData, incidentsSearch, incidentsStatusFilter]);

  // Server-side directory lookup for User Role Mapping search so original (unmasked)
  // emails/names match even though API responses return PII-masked values.
  useEffect(() => {
    if (activeReportId !== 'USER_ROLE_MAPPING') return;
    const term = urmSearch.trim();
    if (!term) {
      setUrmServerMatchedKeys(null);
      setUrmServerSearching(false);
      return;
    }

    let cancelled = false;
    setUrmServerSearching(true);
    setUrmServerMatchedKeys(null);

    const timer = setTimeout(async () => {
      try {
        const res = await api.getUsers(term, 1, 10000, undefined, undefined, 'database');
        if (cancelled) return;
        const keys = new Set<string>();
        for (const u of (res?.users || [])) {
          if (u.id) keys.add(String(u.id));
          if (u.userName) keys.add(String(u.userName).toLowerCase());
        }
        setUrmServerMatchedKeys(keys);
      } catch {
        if (!cancelled) setUrmServerMatchedKeys(null);
      } finally {
        if (!cancelled) setUrmServerSearching(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeReportId, urmSearch]);

  // 3. User Role Mappings Filtered
  const urmUniqueCounts = useMemo(() => {
    const allUsers = new Set<string>();
    const activeUsers = new Set<string>();
    const inactiveUsers = new Set<string>();
    for (const item of userRoleData) {
      const key = (item.username || item.userId || '').toLowerCase();
      if (!key) continue;
      allUsers.add(key);
      const st = (item.status || '').toUpperCase();
      if (st === 'ACTIVE') activeUsers.add(key);
      else if (st === 'INACTIVE') inactiveUsers.add(key);
    }
    return { total: allUsers.size, active: activeUsers.size, inactive: inactiveUsers.size };
  }, [userRoleData]);
  const urmActiveCount = urmUniqueCounts.active;
  const urmInactiveCount = urmUniqueCounts.inactive;

  const filteredUserRoleData = useMemo(() => {
    return userRoleData.filter(item => {
      const q = urmSearch.toLowerCase().trim();
      const matchesServerUser = Boolean(
        urmServerMatchedKeys &&
        ((item.userId && urmServerMatchedKeys.has(item.userId)) ||
          (item.username && item.username !== '—' && urmServerMatchedKeys.has(item.username.toLowerCase())))
      );
      const matchesSearch = !q ||
        matchesServerUser ||
        item.username.toLowerCase().includes(q) ||
        item.displayName.toLowerCase().includes(q) ||
        item.email.toLowerCase().includes(q) ||
        item.roleName.toLowerCase().includes(q) ||
        item.roleCode.toLowerCase().includes(q);

      const matchesStatus = urmStatusFilter === 'ALL' ||
        item.status.toUpperCase() === urmStatusFilter.toUpperCase();

      const matchesCat = urmCategoryFilter === 'ALL' ||
        item.category.toLowerCase() === urmCategoryFilter.toLowerCase();

      return matchesSearch && matchesStatus && matchesCat;
    });
  }, [userRoleData, urmSearch, urmStatusFilter, urmCategoryFilter, urmServerMatchedKeys]);

  // 4. Role Hierarchy Summary Filtered
  const filteredRhSummaryData = useMemo(() => {
    let list = rhSummaryData;
    if (rhSearch.trim()) {
      const q = rhSearch.toLowerCase().trim();
      list = list.filter(item =>
        (item.roleCode && item.roleCode.toLowerCase().includes(q)) ||
        (item.roleName && item.roleName.toLowerCase().includes(q))
      );
    }
    return [...list].sort((a, b) => {
      let vA = (a as any)[rhSummarySortField];
      let vB = (b as any)[rhSummarySortField];
      if (typeof vA === 'string') {
        return rhSummarySortOrder === 'asc' ? vA.localeCompare(vB) : vB.localeCompare(vA);
      }
      vA = Number(vA) || 0;
      vB = Number(vB) || 0;
      return rhSummarySortOrder === 'asc' ? vA - vB : vB - vA;
    });
  }, [rhSummaryData, rhSearch, rhSummarySortField, rhSummarySortOrder]);

  // 4b. Role Privilege Detail Privileges Filtered
  const activeDetails = useMemo(() => {
    if (!rhPrivilegeDetailData?.details) return [];
    let items = rhPrivilegeDetailData.details.filter((d: any) => {
      if (rhPrivilegeDetailTab === 'all') return true;
      const t = String(d?.type || '').toUpperCase();
      return rhPrivilegeDetailTab === 'direct' ? t === 'DIRECT' : t === 'INDIRECT';
    });
    if (rolePrivilegeDetailSearch.trim()) {
      const q = rolePrivilegeDetailSearch.toLowerCase().trim();
      items = items.filter((d: any) =>
        (d.privilegeCode && d.privilegeCode.toLowerCase().includes(q)) ||
        (d.privilegeName && d.privilegeName.toLowerCase().includes(q)) ||
        (d.sourceRoles && d.sourceRoles.toLowerCase().includes(q))
      );
    }
    return items;
  }, [rhPrivilegeDetailData, rhPrivilegeDetailTab, rolePrivilegeDetailSearch]);

  const paginatedDetailsSlice = useMemo(() => {
    const start = (rolePrivilegeDetailPage - 1) * rolePrivilegeDetailPageSize;
    return activeDetails.slice(start, start + rolePrivilegeDetailPageSize);
  }, [activeDetails, rolePrivilegeDetailPage, rolePrivilegeDetailPageSize]);

  const filteredHierarchyData = useMemo(() => {
    return hierarchyData.filter(item => {
      const q = rhSearch.toLowerCase().trim();
      const matchesSearch = !q ||
        item.roleName.toLowerCase().includes(q) ||
        item.roleCode.toLowerCase().includes(q) ||
        item.parentRole.toLowerCase().includes(q) ||
        item.childRole.toLowerCase().includes(q) ||
        item.relationshipType.toLowerCase().includes(q);

      const matchesCat = rhCategoryFilter === 'ALL' ||
        item.category.toLowerCase() === rhCategoryFilter.toLowerCase();

      return matchesSearch && matchesCat;
    });
  }, [hierarchyData, rhSearch, rhCategoryFilter]);

  // 4c. Role Privileges Modal Filtered
  const filteredRolePrivileges = useMemo(() => {
    if (!rhSelectedPrivItem || !Array.isArray(rhSelectedPrivItem.privileges)) return [];
    let list = rhSelectedPrivItem.privileges;
    if (rhPrivTab === 'direct') {
      list = list.filter((p: any) => String(p.type || '').toUpperCase() === 'DIRECT');
    } else if (rhPrivTab === 'indirect') {
      list = list.filter((p: any) => String(p.type || '').toUpperCase() === 'INDIRECT');
    }
    if (!rhPrivSearch.trim()) return list;
    const q = rhPrivSearch.toLowerCase().trim();
    return list.filter((p: any) =>
      (p.name && String(p.name).toLowerCase().includes(q)) ||
      (p.code && String(p.code).toLowerCase().includes(q)) ||
      (p.description && String(p.description).toLowerCase().includes(q))
    );
  }, [rhSelectedPrivItem, rhPrivSearch, rhPrivTab]);

  // 5. Audit History Filtered
  const filteredAuditLogs = useMemo(() => {
    return auditLogs;
  }, [auditLogs]);

  // Active dataset pointer
  const currentDataset = useMemo(() => {
    switch (activeReportId) {
      case 'CONTROL_SUMMARY': return filteredControls;
      case 'INCIDENTS_DETAILED': return filteredIncidents;
      case 'USER_ROLE_MAPPING': return filteredUserRoleData;
      case 'ROLE_HIERARCHY': return filteredRhSummaryData;
      case 'AUDIT_HISTORY': return filteredAuditLogs;
      default: return [];
    }
  }, [activeReportId, filteredControls, filteredIncidents, filteredUserRoleData, filteredRhSummaryData, filteredAuditLogs]);

  // Active pagination slice (server-driven for ALL-controls incidents)
  const isIncidentsServerPaging = activeReportId === 'INCIDENTS_DETAILED' && selectedIncidentsControlId === 'ALL';
  const totalRows = isIncidentsServerPaging ? incidentsServerTotal : currentDataset.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const paginatedSlice = useMemo(() => {
    if (isIncidentsServerPaging) return filteredIncidents;
    const start = (currentPage - 1) * pageSize;
    return currentDataset.slice(start, start + pageSize);
  }, [currentDataset, currentPage, pageSize, isIncidentsServerPaging, filteredIncidents]);

  const activeMeta = activeReportId ? REPORT_DEFINITIONS.find(r => r.id === activeReportId) : undefined;

  // Active Filters & Reset Helpers for Control Summary
  const controlsActiveFilters = useMemo(() => {
    const list: { label: string; value: string }[] = [];
    if (controlsSearch) list.push({ label: 'Search', value: `"${controlsSearch}"` });
    if (controlsStatusFilter !== 'ALL') list.push({ label: 'Status', value: controlsStatusFilter });
    if (controlsTypeFilter !== 'ALL') list.push({ label: 'Control Type', value: controlsTypeFilter === 'ACCESS' ? 'Access Controls' : 'Transaction Controls' });
    if (controlsIncidentFilter !== 'ALL') list.push({ label: 'Exposure', value: controlsIncidentFilter === 'WITH_INCIDENTS' ? 'With Incidents' : 'Zero Incidents' });
    return list;
  }, [controlsSearch, controlsStatusFilter, controlsTypeFilter, controlsIncidentFilter]);

  const hasActiveControlsFilters = Boolean(controlsSearch || controlsStatusFilter !== 'ALL' || controlsTypeFilter !== 'ALL' || controlsIncidentFilter !== 'ALL');
  const resetControlsFilters = () => {
    setControlsSearch('');
    setControlsStatusFilter('ALL');
    setControlsTypeFilter('ALL');
    setControlsIncidentFilter('ALL');
    setCurrentPage(1);
  };

  // Active Filters & Reset Helpers for Incidents Detailed
  const incidentsActiveFilters = useMemo(() => {
    const list: { label: string; value: string }[] = [];
    list.push({ label: 'Domain', value: incidentsDomain === 'TRANSACTION' ? 'Transaction Controls' : 'Access Controls' });
    list.push({ label: 'Control ID', value: selectedIncidentsControlId });
    if (incidentsSearch) list.push({ label: 'Search', value: `"${incidentsSearch}"` });
    if (incidentsStatusFilter !== 'ALL') {
      const displayStatus = incidentsStatusFilter === 'IN_REMEDIATION' ? 'In Remediation' : incidentsStatusFilter === 'RESOLVED' ? 'Closed / Resolved' : incidentsStatusFilter === 'ACCEPTED' ? 'Accepted' : incidentsStatusFilter === 'ASSIGNED' ? 'Assigned' : incidentsStatusFilter;
      list.push({ label: 'Status', value: displayStatus });
    }
    return list;
  }, [incidentsDomain, selectedIncidentsControlId, incidentsSearch, incidentsStatusFilter]);

  const hasActiveIncidentsFilters = Boolean(incidentsSearch || incidentsStatusFilter !== 'ALL');
  const resetIncidentsFilters = () => {
    setIncidentsSearch('');
    setIncidentsStatusFilter('ALL');
    setCurrentPage(1);
    if (selectedIncidentsControlId === 'ALL') {
      loadRiskIncidents('ALL', false, 1, pageSize, '', 'ALL', 'ALL', incidentsDomain);
    }
  };

  // Active Filters for User Role Mapping
  const urmActiveFilters = useMemo(() => {
    const list: { label: string; value: string }[] = [];
    if (urmSearch) list.push({ label: 'Search', value: `"${urmSearch}"` });
    if (urmStatusFilter !== 'ALL') list.push({ label: 'Status', value: urmStatusFilter });
    if (urmCategoryFilter !== 'ALL') list.push({ label: 'Category', value: urmCategoryFilter });
    return list;
  }, [urmSearch, urmStatusFilter, urmCategoryFilter]);

  // Active Filters for Role Hierarchy
  const rhActiveFilters = useMemo(() => {
    const list: { label: string; value: string }[] = [];
    if (rhSearch) list.push({ label: 'Search', value: `"${rhSearch}"` });
    if (rhCategoryFilter !== 'ALL') list.push({ label: 'Category', value: rhCategoryFilter });
    return list;
  }, [rhSearch, rhCategoryFilter]);

  // Helper to render Oracle fields gracefully without inventing values
  const renderFieldVal = (val: any) => {
    if (val === null || val === undefined || val === '') {
      return <span style={{ color: 'var(--text-muted)' }}>None</span>;
    }
    return String(val);
  };

  // Helper to resolve clean incident control name without raw ID prefix
  const resolveIncidentControlName = (inc: any) => {
    if (inc?.controlName && String(inc.controlName).trim()) return String(inc.controlName).trim();
    const cid = String(inc?.controlId || '').trim();
    if (cid === '11003') return '4079: Sensitive Human Resource Privileges';
    const foundAvailable = availableIncidentControls.find((c: any) => String(c.id).trim() === cid);
    if (foundAvailable?.name) return foundAvailable.name;
    const foundCtrl = controlsData.find((c: any) => String(c.controlId || c.id).trim() === cid);
    if (foundCtrl?.controlName || foundCtrl?.name) return foundCtrl.controlName || foundCtrl.name;
    return cid ? `Control ${cid}` : '—';
  };

  // Helper to format Oracle timestamps safely
  const formatOracleDate = (dateVal: any) => {
    if (!dateVal) return <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>Not available</span>;
    try {
      const d = new Date(dateVal);
      if (isNaN(d.getTime())) return String(dateVal);
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return String(dateVal);
    }
  };

  return (
    <div style={{ padding: '2rem', maxWidth: '1400px', width: '100%', margin: '0 auto', paddingBottom: '4rem' }}>

      {/* -------------------------------------------------------------
          1. SIGNATURE ENTERPRISE BLUE GRADIENT BANNER (Matches Risk.tsx)
          ------------------------------------------------------------- */}
      <div className="page-header-banner animate-fade-in" style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'linear-gradient(135deg, #1E40AF 0%, #2563EB 60%, #3B82F6 100%)',
        position: 'relative',
        padding: '2rem',
        borderRadius: '12px',
        boxShadow: '0 4px 20px rgba(37, 99, 235, 0.15)',
        marginBottom: '1.75rem',
        overflow: 'hidden'
      }}>
        {/* Subtle Wave Curve Overlay */}
        <svg
          viewBox="0 0 1440 240"
          preserveAspectRatio="none"
          style={{ position: 'absolute', bottom: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 1, opacity: 0.9 }}
        >
          <path fill="rgba(255, 255, 255, 0.08)" d="M0,120 C320,190,480,50,800,130 C1120,210,1280,80,1440,120 L1440,240 L0,240 Z" />
          <path fill="rgba(96, 165, 250, 0.15)" d="M0,170 C360,90,600,210,960,140 C1200,90,1360,180,1440,150 L1440,240 L0,240 Z" />
        </svg>

        <div style={{ position: 'relative', zIndex: 2 }}>
          <h1 style={{ fontSize: '1.85rem', fontWeight: 800, fontFamily: 'var(--font-header)', marginBottom: '0.35rem', letterSpacing: '-0.02em', color: '#ffffff' }}>
            Reports
          </h1>
          <p style={{ color: '#E0E7FF', fontSize: '0.92rem', margin: 0 }}>
            Authoritative compliance, security, audit, and risk intelligence from your connected Oracle Fusion environment.
          </p>
        </div>

      </div>

      {/* -------------------------------------------------------------
          2. REPORT SELECTOR (single report-selection mechanism)
          Stacking note: .glass-panel uses backdrop-filter, which makes every
          panel its own stacking context painted in DOM order. This selector
          bar therefore carries position + z-index so its dropdown menu always
          paints above the later sibling content panels.
          ------------------------------------------------------------- */}
      <div className="glass-panel" style={{
        position: 'relative',
        zIndex: 10,
        padding: '0.85rem 1rem',
        borderRadius: '10px',
        marginBottom: '1.5rem',
        display: 'flex',
        alignItems: 'center',
        gap: '0.85rem',
        flexWrap: 'wrap',
        border: '1px solid var(--border-color)',
        backgroundColor: 'var(--bg-secondary)'
      }}>
        <label htmlFor="report-selector" style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
          Select Report
        </label>
        <ReportSelectorDropdown
          options={reportSelectorOptions}
          domains={REPORT_DOMAIN_ORDER}
          selectedId={activeReportId}
          onSelect={(id) => handleSelectReport(id as ReportId)}
          placeholder="Select a report"
        />
      </div>

      {/* -------------------------------------------------------------
          3. SELECTED REPORT CONTAINER (PART 9)
          ------------------------------------------------------------- */}
      {activeMeta ? (
        <div className="glass-panel" style={{ borderRadius: '12px', padding: '1.5rem', boxShadow: '0 2px 10px rgba(0,0,0,0.04)' }}>

          {/* Selected Report Header Bar */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            borderBottom: '1px solid var(--border-color)',
            paddingBottom: '1.25rem',
            marginBottom: '1.5rem',
            flexWrap: 'wrap',
            gap: '1rem'
          }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <div style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '6px',
                  backgroundColor: 'var(--accent-blue-light)',
                  color: 'var(--accent-blue)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <activeMeta.icon size={18} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <h2 style={{ fontSize: '1.35rem', fontWeight: 700, margin: 0, fontFamily: 'var(--font-header)', color: 'var(--text-primary)' }}>
                      {activeMeta.title}
                    </h2>
                    <span className="badge badge-gold" style={{ fontSize: '0.72rem', fontWeight: 600 }}>
                      {activeMeta.badge}
                    </span>
                  </div>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', margin: '0.25rem 0 0 0' }}>
                    {activeMeta.subtitle}
                  </p>
                </div>
              </div>
            </div>

            {/* Global Actions (Refresh & Export) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
              {/* Refresh Button */}
              {activeReportId === 'CONTROL_SUMMARY' && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => loadControlsSummary(true)}
                  disabled={controlsLoading}
                  style={{ fontSize: '0.82rem', padding: '0.45rem 0.85rem' }}
                  title="Refresh control summary report"
                >
                  <RefreshCw size={13} className={controlsLoading ? 'animate-spin' : ''} />
                  <span>{controlsLoading ? 'Refreshing...' : 'Refresh'}</span>
                </button>
              )}



              {/* Standardized Table Download Control */}
              {activeReportId === 'CONTROL_SUMMARY' && (
                <EnterpriseExportControl
                  filename="control_summary_report"
                  sheetName="Control Summary"
                  reportTitle="Oracle Fusion Advanced Controls Summary Report"
                  dataSource="Oracle Fusion Risk Management Cloud"
                  entityName="Controls"
                  buttonText="Export Excel"
                  currentPageData={paginatedSlice}
                  filteredCount={filteredControls.length}
                  totalCount={controlsData.length}
                  appliedFilters={controlsActiveFilters}
                  availableColumns={[
                    { key: 'controlId', label: 'Control ID', defaultSelected: true },
                    { key: 'controlName', label: 'Control Name', defaultSelected: true },
                    { key: 'description', label: 'Description', defaultSelected: false, getValue: (c: any) => c.description || '—' },
                    { key: 'status', label: 'Status', defaultSelected: true },
                    { key: 'state', label: 'State', defaultSelected: true },
                    { key: 'controlType', label: 'Control Type', defaultSelected: true, getValue: (c: any) => c.controlTypeName || (c.controlTypeCode !== null && c.controlTypeCode !== undefined && String(c.controlTypeCode).trim() !== '' ? formatControlTypeName(c.controlTypeCode) : '—') },
                    { key: 'totalIncidentCount', label: 'Total Incidents', defaultSelected: true, getValue: (c: any) => c.totalIncidentCount ?? 0 },
                    { key: 'assignedCount', label: 'Assigned', defaultSelected: true, getValue: (c: any) => c.assignedCount ?? 0 },
                    { key: 'remediateCount', label: 'Remediation', defaultSelected: true, getValue: (c: any) => c.remediateCount ?? 0 },
                    { key: 'acceptedCount', label: 'Accepted', defaultSelected: true, getValue: (c: any) => c.acceptedCount ?? 0 },
                    { key: 'closedOrResolvedCount', label: 'Closed / Resolved', defaultSelected: true, getValue: (c: any) => c.closedOrResolvedCount ?? 0 },
                    { key: 'lastRunDate', label: 'Last Run Date', defaultSelected: true, getValue: (c: any) => c.lastRunDate ? new Date(c.lastRunDate).toLocaleString() : '—' },
                    { key: 'scheduledBy', label: 'Last Run By', defaultSelected: true, getValue: (c: any) => c.scheduledBy || '—' },
                    { key: 'lastCalculatedAt', label: 'Last Synced At', defaultSelected: false, getValue: (c: any) => c.lastCalculatedAt ? new Date(c.lastCalculatedAt).toLocaleString() : '—' }
                  ]}
                  onFetchScopeData={async (scope) => {
                    if (scope === 'PAGE') return paginatedSlice;
                    if (scope === 'FILTERED') return filteredControls;
                    return controlsData;
                  }}
                />
              )}

              {activeReportId === 'USER_ROLE_MAPPING' && (
                <EnterpriseExportControl
                  filename="users_role_mapping"
                  sheetName="User Role Mapping"
                  reportTitle="Oracle Fusion User Role Mapping Report"
                  dataSource="Oracle Fusion Security Cloud"
                  entityName="Mappings"
                  buttonText="Export Excel"
                  currentPageData={paginatedSlice}
                  filteredCount={filteredUserRoleData.length}
                  totalCount={userRoleData.length}
                  appliedFilters={urmActiveFilters}
                  availableColumns={[
                    { key: 'username', label: 'Username', defaultSelected: true },
                    { key: 'displayName', label: 'Display Name', defaultSelected: true },
                    { key: 'email', label: 'Email', defaultSelected: true },
                    { key: 'status', label: 'Status', defaultSelected: true },
                    { key: 'roleName', label: 'Role Name', defaultSelected: true },
                    { key: 'roleCode', label: 'Role Code', defaultSelected: true },
                    { key: 'category', label: 'Role Category', defaultSelected: true },
                    {
                      key: 'privilegeCount',
                      label: 'Privilege Count',
                      defaultSelected: false,
                      getValue: (item) => Array.isArray(item.privileges) ? item.privileges.length : (item.privilegeCount || 0)
                    },
                    {
                      key: 'privilegeCodes',
                      label: 'Privilege Codes',
                      defaultSelected: false,
                      getValue: (item) => Array.isArray(item.privileges) && item.privileges.length > 0
                        ? item.privileges.map((p: any) => typeof p === 'string' ? p : (p.code || p.name || '')).filter(Boolean).join('; ')
                        : '—'
                    },
                    {
                      key: 'privileges',
                      label: 'Functional Privileges',
                      defaultSelected: false,
                      getValue: (item) => Array.isArray(item.privileges) && item.privileges.length > 0
                        ? item.privileges.map((p: any) => typeof p === 'string' ? p : (p.name || p.code || '')).filter(Boolean).join('; ')
                        : '—'
                    }
                  ]}
                  onFetchScopeData={async (scope) => {
                    if (scope === 'PAGE') return paginatedSlice;
                    if (scope === 'FILTERED') return filteredUserRoleData;
                    return userRoleData;
                  }}
                />
              )}

              {activeReportId === 'ROLE_HIERARCHY' && !selectedRolePrivilegeCode && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.45rem' }}>
                  <EnterpriseExportControl
                    filename="role_privilege_count_report"
                    sheetName="Role Privilege Details"
                    reportTitle="Oracle Fusion Privilege Count Check Report"
                    dataSource="Oracle Fusion Security Cloud (BIP: /Custom/privilege Count check Report.xdo)"
                    entityName="Roles"
                    buttonText="Export Report"
                    defaultFormat="csv"
                    maxXlsxRows={25}
                    xlsxDisabledDisclaimer="Full 9-column BI report in Excel (.xlsx) is limited to ≤ 25 roles to prevent browser slowdown. Use CSV (.csv) for larger exports — CSV opens directly in Excel."
                    currentPageData={paginatedSlice}
                    filteredCount={filteredRhSummaryData.length}
                    totalCount={rhSummaryData.length}
                    appliedFilters={[]}
                    isBackgroundExporting={rhExportState.isExporting}
                    availableColumns={[
                      { key: 'roleName', label: 'Role Name', defaultSelected: true },
                      { key: 'roleCode', label: 'Role Code', defaultSelected: true },
                      { key: 'directCount', label: 'Direct Privilege Count', defaultSelected: true },
                      { key: 'indirectCount', label: 'Indirect Privilege Count', defaultSelected: true },
                      { key: 'totalCount', label: 'Total Privilege Count', defaultSelected: true },
                      { key: 'privilegeType', label: 'Privilege Type', defaultSelected: true },
                      { key: 'privilegeCode', label: 'Privilege Code', defaultSelected: true },
                      { key: 'privilegeName', label: 'Privilege Name', defaultSelected: true },
                      { key: 'sourceRoles', label: 'Source Roles', defaultSelected: true },
                    ]}
                    onStartBackgroundExport={({ scope, format, columns }) => {
                      const pageCodes = paginatedSlice.map((r: any) => r.roleCode).filter(Boolean);
                      const filteredCodes = filteredRhSummaryData.map((r: any) => r.roleCode).filter(Boolean);
                      const allCodes = rhSummaryData.map((r: any) => r.roleCode).filter(Boolean);

                      if (format === 'csv') {
                        void startRoleHierarchyBiCsvExport({
                          scope,
                          roleCodes: scope === 'PAGE' ? pageCodes : scope === 'FILTERED' ? filteredCodes : undefined
                        });
                        return;
                      }

                      const targetCodes = scope === 'PAGE' ? pageCodes : scope === 'FILTERED' ? filteredCodes : allCodes;
                      void startRoleHierarchyExport({
                        filename: 'role_privilege_count_report',
                        sheetName: 'Role Privilege Details',
                        reportTitle: 'Oracle Fusion Privilege Count Check Report',
                        dataSource: 'Oracle Fusion Security Cloud (BIP: /Custom/privilege Count check Report.xdo)',
                        scope,
                        format,
                        columns,
                        appliedFilters: [],
                        fetchDataset: async () => {
                          const res = await api.getRoleHierarchyXlsxExportData(targetCodes);
                          return Array.isArray(res?.rows) ? res.rows : [];
                        }
                      });
                    }}
                  />
                  {rhExportState.isExporting && (
                    <div
                      style={{
                        width: '280px',
                        padding: '0.45rem 0.65rem',
                        borderRadius: '8px',
                        background: 'rgba(37, 99, 235, 0.06)',
                        border: '1px solid rgba(37, 99, 235, 0.2)'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.3rem' }}>
                        <span>Downloading report...</span>
                        <span>{Math.round(rhExportState.progress)}%</span>
                      </div>
                      <div style={{ width: '100%', height: '6px', borderRadius: '9999px', backgroundColor: 'rgba(37, 99, 235, 0.15)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${rhExportState.progress}%`,
                            height: '100%',
                            backgroundColor: '#2563EB',
                            borderRadius: '9999px',
                            transition: 'width 0.3s ease'
                          }}
                        />
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.28rem', lineHeight: 1.3 }}>
                        {rhExportState.stageMessage}
                      </div>
                    </div>
                  )}
                  {!rhExportState.isExporting && rhExportState.error && (
                    <div
                      style={{
                        width: '280px',
                        padding: '0.4rem 0.6rem',
                        borderRadius: '6px',
                        background: 'rgba(239, 68, 68, 0.08)',
                        border: '1px solid rgba(239, 68, 68, 0.3)',
                        fontSize: '0.72rem',
                        color: 'var(--accent-red)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.4rem'
                      }}
                    >
                      <span>{rhExportState.error}</span>
                      <button
                        type="button"
                        onClick={clearRoleHierarchyExportError}
                        style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700 }}
                        title="Dismiss"
                      >
                        ×
                      </button>
                    </div>
                  )}
                </div>
              )}

              {activeReportId === 'AUDIT_HISTORY' && auditHasSearched && auditLogs.length > 0 && (
                <EnterpriseExportControl
                  filename="audit_history"
                  sheetName="Audit History"
                  reportTitle="Oracle Fusion Enterprise Security Audit History"
                  dataSource={auditDataSource || 'Oracle Fusion Cloud'}
                  entityName="Audit Events"
                  categoryLabel="Audit Records"
                  buttonText="Export Excel"
                  currentPageData={flattenAuditLogsForExport(paginatedSlice)}
                  filteredCount={auditTotalRecords || filteredAuditLogs.length}
                  totalCount={auditTotalRecords || auditLogs.length}
                  availableColumns={[
                    { key: 'date', label: 'Date', defaultSelected: true, getValue: (l: any) => l.date || (l.timestamp ? new Date(l.timestamp).toLocaleString() : '') },
                    { key: 'user', label: 'User', defaultSelected: true, getValue: (l: any) => l.user || l.username || '' },
                    { key: 'userId', label: 'User ID', defaultSelected: true, getValue: (l: any) => l.userId || l.userInternalName || '' },
                    { key: 'eventType', label: 'Event Type', defaultSelected: true, getValue: (l: any) => l.eventType || l.event || l.action || '' },
                    { key: 'businessObjectType', label: 'Business Object Type', defaultSelected: true, getValue: (l: any) => l.businessObjectType || l.businessObject || '' },
                    { key: 'description', label: 'Description', defaultSelected: true, getValue: (l: any) => l.description || l.identifier || '' },
                    { key: 'attribute', label: 'Attribute', defaultSelected: true, getValue: (l: any) => l.attribute !== null && l.attribute !== undefined ? l.attribute : '' },
                    { key: 'oldValue', label: 'Old Value', defaultSelected: true, getValue: (l: any) => l.oldValue !== null && l.oldValue !== undefined ? l.oldValue : 'null' },
                    { key: 'newValue', label: 'New Value', defaultSelected: true, getValue: (l: any) => l.newValue !== null && l.newValue !== undefined ? l.newValue : 'null' }
                  ]}
                  appliedFilters={[
                    ...(auditLastQuerySummary ? [{ label: 'Product', value: cleanAuditProductName(auditLastQuerySummary.productDisplayName) }] : []),
                    ...(auditLastQuerySummary ? [{ label: 'Business Object', value: auditLastQuerySummary.businessObjectDisplayName }] : []),
                    ...(auditLastQuerySummary ? [{ label: 'Date Range', value: `${auditLastQuerySummary.fromDate} to ${auditLastQuerySummary.toDate}` }] : []),
                    ...(auditUserQuery.trim() ? [{ label: 'User', value: auditUserQuery.trim() }] : []),
                    ...(auditActionFilter !== 'ALL' ? [{ label: 'Event Type', value: auditActionFilter }] : [])
                  ]}
                  onFetchScopeData={async (scope) => {
                    if (scope === 'PAGE') return flattenAuditLogsForExport(paginatedSlice);
                    if (scope === 'FILTERED') return flattenAuditLogsForExport(filteredAuditLogs);
                    return flattenAuditLogsForExport(auditLogs);
                  }}
                />
              )}


            </div>
          </div>

          {/* -------------------------------------------------------------
            REPORT 1: CONTROL SUMMARY (PART 10)
            ------------------------------------------------------------- */}
          {activeReportId === 'CONTROL_SUMMARY' && (
            <div>
              {/* Top KPI Metrics Cards (Matches Risk.tsx Style) */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>

                {/* Card 1: Total Controls */}
                <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '8px', borderLeft: '4px solid var(--accent-gold)' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.35rem' }}>
                    <Scale size={16} style={{ color: 'var(--accent-gold)' }} />
                    Total Controls
                  </div>
                  <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                    {controlsSummaryReport?.totalControls ?? controlsData.length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Authoritative Oracle Catalog
                  </div>
                </div>

                {/* Card 2: Active Controls */}
                <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '8px', borderLeft: '4px solid var(--accent-green)' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.35rem' }}>
                    <CheckCircle2 size={16} style={{ color: 'var(--accent-green)' }} />
                    Active Controls
                  </div>
                  <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--accent-green)' }}>
                    {controlsSummaryReport?.activeControls ?? controlsData.filter(c => (c.status || '').toUpperCase() === 'ACTIVE').length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Active policy enforcement
                  </div>
                </div>

                {/* Card 3: Inactive Controls */}
                <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '8px', borderLeft: '4px solid #94A3B8' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.35rem' }}>
                    <AlertCircle size={16} style={{ color: '#94A3B8' }} />
                    Inactive Controls
                  </div>
                  <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                    {controlsSummaryReport
                      ? (controlsSummaryReport.totalControls - controlsSummaryReport.activeControls)
                      : controlsData.filter(c => (c.status || '').toUpperCase() === 'INACTIVE').length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Disabled or retired rules
                  </div>
                </div>

                {/* Card 4: Controls With Incidents */}
                <div className="glass-panel" style={{ padding: '1.25rem', borderRadius: '8px', borderLeft: '4px solid var(--accent-red)' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.35rem' }}>
                    <ShieldAlert size={16} style={{ color: (controlsSummaryReport?.controlsWithIncidents || 0) > 0 ? 'var(--accent-red)' : 'var(--text-muted)' }} />
                    Controls With Incidents
                  </div>
                  <div style={{ fontSize: '1.75rem', fontWeight: 700, color: (controlsSummaryReport?.controlsWithIncidents || 0) > 0 ? 'var(--accent-red)' : 'var(--text-primary)' }}>
                    {controlsSummaryReport?.controlsWithIncidents ?? controlsData.filter(c => (c.totalIncidentCount || 0) > 0).length}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Detected continuous violations
                  </div>
                </div>

              </div>

              {/* Calculation Status & Provenance Banner */}
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                backgroundColor: 'var(--bg-secondary)',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '0.75rem 1rem',
                marginBottom: '1.25rem',
                flexWrap: 'wrap',
                gap: '0.75rem'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    Data Source Status:
                  </span>

                  {/* Status Badge */}
                  <span className="badge badge-active" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem' }}>
                    <Check size={12} /> {controlsLoading ? 'LOADING' : 'READY'}
                  </span>

                  {controlsSummaryReport?.calculatedAt && (
                    <>
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>•</span>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        Last synced: <strong>{new Date(controlsSummaryReport.calculatedAt).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</strong>
                      </span>
                    </>
                  )}

                  <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>•</span>
                  <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    Controls loaded: <strong>{controlsSummaryReport?.totalControls ?? controlsData.length}</strong>
                  </span>
                </div>
              </div>

              {/* Filter Toolbar */}
              <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '1.25rem' }}>
                <div style={{ position: 'relative', flex: 1, minWidth: '240px' }}>
                  <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Search by Control ID or Name..."
                    value={controlsSearch}
                    onChange={(e) => { setControlsSearch(e.target.value); setCurrentPage(1); }}
                    style={{ paddingLeft: '2.1rem', fontSize: '0.84rem' }}
                  />
                </div>

                <select
                  className="form-select"
                  value={controlsStatusFilter}
                  onChange={(e) => { setControlsStatusFilter(e.target.value); setCurrentPage(1); }}
                  style={{ width: '135px', fontSize: '0.84rem' }}
                  aria-label="Filter by control status"
                >
                  <option value="ALL">Status: All</option>
                  <option value="ACTIVE">Active</option>
                  <option value="INACTIVE">Inactive</option>
                </select>

                <select
                  className="form-select"
                  value={controlsTypeFilter}
                  onChange={(e) => { setControlsTypeFilter(e.target.value as 'ALL' | 'ACCESS' | 'TRANSACTION'); setCurrentPage(1); }}
                  style={{ width: '175px', fontSize: '0.84rem' }}
                  aria-label="Filter by control type"
                  title="Filter by verified Oracle control type (173 = Access, 174 = Transaction)"
                >
                  <option value="ALL">All Control Types</option>
                  <option value="ACCESS">Access Controls</option>
                  <option value="TRANSACTION">Transaction Controls</option>
                </select>

                <select
                  className="form-select"
                  value={controlsIncidentFilter}
                  onChange={(e) => { setControlsIncidentFilter(e.target.value); setCurrentPage(1); }}
                  style={{ width: '175px', fontSize: '0.84rem' }}
                >
                  <option value="ALL">Incidents: All</option>
                  <option value="WITH_INCIDENTS">With Incidents (&gt;0)</option>
                  <option value="ZERO_INCIDENTS">Zero Incidents (0)</option>
                </select>

                {hasActiveControlsFilters && (
                  <button
                    type="button"
                    onClick={resetControlsFilters}
                    className="btn btn-secondary"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', padding: '0.4rem 0.75rem', color: 'var(--accent-red)' }}
                    title="Reset all search and dropdown filters"
                  >
                    <RotateCcw size={13} />
                    <span>Reset Filters</span>
                  </button>
                )}
              </div>

              {/* Active Filter Chips */}
              {hasActiveControlsFilters && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600 }}>Active Filters:</span>
                  {controlsSearch && (
                    <span className="badge badge-blue" style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '2px 8px' }}>
                      Search: "{controlsSearch}"
                      <X size={12} style={{ cursor: 'pointer' }} onClick={() => { setControlsSearch(''); setCurrentPage(1); }} />
                    </span>
                  )}
                  {controlsStatusFilter !== 'ALL' && (
                    <span className="badge badge-blue" style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '2px 8px' }}>
                      Status: {controlsStatusFilter}
                      <X size={12} style={{ cursor: 'pointer' }} onClick={() => { setControlsStatusFilter('ALL'); setCurrentPage(1); }} />
                    </span>
                  )}
                  {controlsTypeFilter !== 'ALL' && (
                    <span className="badge badge-blue" style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '2px 8px' }}>
                      Type: {controlsTypeFilter === 'ACCESS' ? 'Access Controls' : 'Transaction Controls'}
                      <X size={12} style={{ cursor: 'pointer' }} onClick={() => { setControlsTypeFilter('ALL'); setCurrentPage(1); }} />
                    </span>
                  )}
                  {controlsIncidentFilter !== 'ALL' && (
                    <span className="badge badge-blue" style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '2px 8px' }}>
                      Exposure: {controlsIncidentFilter}
                      <X size={12} style={{ cursor: 'pointer' }} onClick={() => { setControlsIncidentFilter('ALL'); setCurrentPage(1); }} />
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* -------------------------------------------------------------
            REPORT 2: INCIDENTS DETAILED (PART 3, 4, 5, 6)
            ------------------------------------------------------------- */}
          {activeReportId === 'INCIDENTS_DETAILED' && (() => {
            const isAssignedCardActive = incidentsStatusFilter === 'ASSIGNED';
            const isRemediationCardActive = incidentsStatusFilter === 'IN_REMEDIATION' || incidentsStatusFilter === 'REMEDIATE';
            const isAcceptedCardActive = incidentsStatusFilter === 'ACCEPTED';
            const isResolvedCardActive = incidentsStatusFilter === 'RESOLVED' || incidentsStatusFilter === 'CLOSED';

            const toBackendStatus = (k: LifecycleStatusKey): string => (k === 'REMEDIATE' ? 'IN_REMEDIATION' : k);
            const toCardFilterKey = (s: string): LifecycleStatusKey => {
              const u = (s || 'ALL').toUpperCase();
              if (u === 'IN_REMEDIATION' || u === 'REMEDIATE') return 'REMEDIATE';
              if (u === 'CLOSED' || u === 'RESOLVED') return 'RESOLVED';
              if (u === 'ASSIGNED' || u === 'ACCEPTED') return u as LifecycleStatusKey;
              return 'ALL';
            };

            const handleDomainStatusFilter = (targetDomain: 'ACCESS' | 'TRANSACTION', nextStatus: LifecycleStatusKey) => {
              const mapped = toBackendStatus(nextStatus);
              if (targetDomain !== incidentsDomain) {
                switchIncidentsDomain(targetDomain, mapped);
                return;
              }
              setIncidentsStatusFilter(mapped);
              setCurrentPage(1);
              if (selectedIncidentsControlId === 'ALL') {
                loadRiskIncidents('ALL', false, 1, pageSize, incidentsSearch, mapped, 'ALL', targetDomain);
              }
            };

            return (
              <div>
                {/* Domain Switcher Buttons (Access Controls vs Transaction Controls) */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.1rem', maxWidth: '100%' }}>
                  <div style={{ display: 'inline-flex', flexWrap: 'wrap', maxWidth: '100%', gap: '0.5rem', backgroundColor: 'var(--bg-secondary)', padding: '0.3rem', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                    <button
                      type="button"
                      onClick={() => { if (incidentsDomain !== 'ACCESS') switchIncidentsDomain('ACCESS'); }}
                      className={`btn ${incidentsDomain === 'ACCESS' ? 'btn-primary' : 'btn-secondary'}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.45rem',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        padding: '0.45rem 0.95rem',
                        borderRadius: '8px',
                        border: incidentsDomain === 'ACCESS' ? 'none' : '1px solid transparent',
                        backgroundColor: incidentsDomain === 'ACCESS' ? '#3B82F6' : 'transparent',
                        color: incidentsDomain === 'ACCESS' ? '#ffffff' : 'var(--text-secondary)',
                        maxWidth: '100%',
                      }}
                    >
                      <Shield size={14} style={{ flexShrink: 0 }} />
                      <span>Access Controls Incidents</span>
                      <span className="badge" style={{
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        backgroundColor: incidentsDomain === 'ACCESS' ? 'rgba(255,255,255,0.2)' : 'rgba(59,130,246,0.12)',
                        color: incidentsDomain === 'ACCESS' ? '#ffffff' : '#3B82F6',
                      }}>
                        {(incidentsDomainKpis.access.total || 0).toLocaleString()}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => { if (incidentsDomain !== 'TRANSACTION') switchIncidentsDomain('TRANSACTION'); }}
                      className={`btn ${incidentsDomain === 'TRANSACTION' ? 'btn-primary' : 'btn-secondary'}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.45rem',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        padding: '0.45rem 0.95rem',
                        borderRadius: '8px',
                        border: incidentsDomain === 'TRANSACTION' ? 'none' : '1px solid transparent',
                        backgroundColor: incidentsDomain === 'TRANSACTION' ? '#10B981' : 'transparent',
                        color: incidentsDomain === 'TRANSACTION' ? '#ffffff' : 'var(--text-secondary)',
                        maxWidth: '100%',
                      }}
                    >
                      <Scale size={14} style={{ flexShrink: 0 }} />
                      <span>Transaction Controls Incidents</span>
                      <span className="badge" style={{
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        backgroundColor: incidentsDomain === 'TRANSACTION' ? 'rgba(255,255,255,0.2)' : 'rgba(16,185,129,0.12)',
                        color: incidentsDomain === 'TRANSACTION' ? '#ffffff' : '#10B981',
                      }}>
                        {(incidentsDomainKpis.transaction.total || 0).toLocaleString()}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Active Domain Incident Status Card (Access OR Transaction based on selected tab) */}
                <div style={{ marginBottom: '1.25rem', width: '100%', minWidth: 0 }}>
                  {incidentsDomain === 'ACCESS' ? (
                    <DomainIncidentStatusCard
                      domain="ACCESS"
                      stats={incidentsDomainKpis.access}
                      activeFilter={toCardFilterKey(incidentsStatusFilter)}
                      onFilterChange={(next) => handleDomainStatusFilter('ACCESS', next)}
                    />
                  ) : (
                    <DomainIncidentStatusCard
                      domain="TRANSACTION"
                      stats={incidentsDomainKpis.transaction}
                      activeFilter={toCardFilterKey(incidentsStatusFilter)}
                      onFilterChange={(next) => handleDomainStatusFilter('TRANSACTION', next)}
                    />
                  )}
                </div>

                {/* Active Filter Linkage Bar */}
                {incidentsStatusFilter !== 'ALL' && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0.65rem 1rem',
                    marginBottom: '1rem',
                    borderRadius: '8px',
                    backgroundColor: 'var(--bg-secondary)',
                    border: '1px solid var(--border-color)',
                    borderLeft: `4px solid ${isAssignedCardActive ? 'var(--accent-blue)' :
                      isRemediationCardActive ? '#F59E0B' :
                        isAcceptedCardActive ? '#8B5CF6' :
                          'var(--accent-green)'
                      }`
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Showing in table below:</span>
                      <strong style={{ fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                        {isAssignedCardActive ? 'Assigned Incidents' :
                          isRemediationCardActive ? 'In Remediation Incidents' :
                            isAcceptedCardActive ? 'Accepted Exceptions' :
                              'Closed / Resolved Incidents'}
                      </strong>
                      <span className="badge badge-neutral" style={{ fontSize: '0.72rem' }}>
                        {isIncidentsServerPaging ? `${incidentsServerTotal.toLocaleString()} records` : `${filteredIncidents.length.toLocaleString()} records`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleDomainStatusFilter(incidentsDomain, 'ALL')}
                      style={{ fontSize: '0.76rem', padding: '0.25rem 0.65rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                    >
                      <RotateCcw size={12} />
                      <span>Show All Incidents</span>
                    </button>
                  </div>
                )}

                {/* Sync Progress Banner if caching or syncing */}
                {incidentsSyncState.cacheStatus && incidentsSyncState.cacheStatus !== 'READY' && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.65rem',
                    backgroundColor: 'rgba(59, 130, 246, 0.08)',
                    border: '1px solid rgba(59, 130, 246, 0.25)',
                    borderRadius: '8px',
                    padding: '0.75rem 1rem',
                    marginBottom: '1.25rem',
                    fontSize: '0.82rem',
                    color: 'var(--accent-blue)'
                  }}>
                    <RefreshCw size={14} className={incidentsSyncState.cacheStatus === 'SYNCING' ? 'animate-spin' : ''} />
                    <span>
                      {incidentsSyncState.message || (incidentsSyncState.cacheStatus === 'SYNCING' ? 'Synchronizing incidents in the background...' : 'Continuous monitoring incidents status: ' + incidentsSyncState.cacheStatus)}
                    </span>
                    {incidentsSyncState.fetchedCount !== undefined && incidentsSyncState.totalCount !== undefined && (
                      <span style={{ fontWeight: 600 }}>
                        ({incidentsSyncState.fetchedCount.toLocaleString()} / {incidentsSyncState.totalCount.toLocaleString()})
                      </span>
                    )}
                  </div>
                )}

                {/* Filter Toolbar Row 1: Control, Search, Status, State */}
                <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.75rem' }}>

                  {/* Control Scope Selector */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Control:</span>
                    <select
                      className="form-select"
                      value={selectedIncidentsControlId}
                      onChange={(e) => {
                        const newId = e.target.value;
                        setSelectedIncidentsControlId(newId);
                        if (currentPage !== 1) {
                          incidentsPageReloadGuard.current = true;
                          setCurrentPage(1);
                        }
                        loadRiskIncidents(newId, false, 1, pageSize, incidentsSearch, incidentsStatusFilter, 'ALL', incidentsDomain);
                      }}
                      style={{ width: '250px', fontSize: '0.82rem' }}
                    >
                      <option value="ALL">All {incidentsDomain === 'TRANSACTION' ? 'Transaction' : 'Access'} Controls</option>
                      {availableIncidentControls.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.id} - {c.name ? c.name.substring(0, 32) : 'Control'}{c.incidentCount !== undefined ? ` (${c.incidentCount.toLocaleString()})` : ''}
                        </option>
                      ))}
                      {availableIncidentControls.length === 0 && (
                        <option value="ALL" disabled>No controls available</option>
                      )}
                    </select>
                  </div>

                  {/* Universal Search Input */}
                  <div style={{ position: 'relative', flex: 1, minWidth: '210px' }}>
                    <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                    <input
                      type="text"
                      className="form-input"
                      placeholder={incidentsDomain === 'TRANSACTION' ? 'Search by ID, Control, Grouping Value, or Group...' : 'Search by ID, User, Role, or Information...'}
                      value={incidentsSearch}
                      onChange={(e) => { setIncidentsSearch(e.target.value); setCurrentPage(1); }}
                      style={{ paddingLeft: '2.1rem', fontSize: '0.84rem' }}
                    />
                  </div>

                  {/* Status Filter */}
                  <select
                    className="form-select"
                    value={incidentsStatusFilter}
                    onChange={(e) => {
                      const newStatus = e.target.value;
                      setIncidentsStatusFilter(newStatus);
                      setCurrentPage(1);
                      if (selectedIncidentsControlId === 'ALL') {
                        loadRiskIncidents('ALL', false, 1, pageSize, incidentsSearch, newStatus, 'ALL', incidentsDomain);
                      }
                    }}
                    style={{ width: '145px', fontSize: '0.84rem' }}
                  >
                    <option value="ALL">Status: All</option>
                    <option value="ASSIGNED">Assigned</option>
                    <option value="IN_REMEDIATION">In Remediation</option>
                    <option value="ACCEPTED">Accepted</option>
                    <option value="RESOLVED">Closed / Resolved</option>
                  </select>
                </div>

                {/* Table Display & View Controls Bar Row 2 */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem', marginBottom: '1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                      {incidentsDomain === 'TRANSACTION' ? 'Transaction Controls' : 'Access Controls'} Table &bull; {visibleIncidentKeys.size} of {currentIncidentColumns.length} columns visible
                    </span>
                    {hasActiveIncidentsFilters && (
                      <button
                        type="button"
                        onClick={resetIncidentsFilters}
                        className="btn btn-secondary"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', padding: '0.32rem 0.65rem', color: 'var(--accent-red)' }}
                        title="Reset search and status filters"
                      >
                        <RotateCcw size={12} />
                        <span>Reset Filters</span>
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginLeft: 'auto' }}>
                    {/* Text Wrap Toggle */}
                    <button
                      type="button"
                      onClick={() => setIncidentWrapText(prev => !prev)}
                      className={`btn ${incidentWrapText ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', padding: '0.42rem 0.85rem' }}
                      title={incidentWrapText ? 'Switch to compact single-line view' : 'Wrap cells to show full text without truncation'}
                    >
                      <AlignLeft size={14} />
                      <span>{incidentWrapText ? 'Wrap: Full Text' : 'Wrap: Compact'}</span>
                    </button>

                    {/* Columns Selector Dropdown (Right-aligned so popover opens inward without clipping) */}
                    <div style={{ position: 'relative' }} ref={incidentColumnsRef}>
                      <button
                        type="button"
                        onClick={() => setIsIncidentColumnsOpen(prev => !prev)}
                        className="btn btn-secondary"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', padding: '0.42rem 0.85rem' }}
                        title="Select or deselect table columns"
                      >
                        <Columns size={14} />
                        <span>Columns ({visibleIncidentKeys.size}/{currentIncidentColumns.length})</span>
                        <ChevronDown size={13} />
                      </button>

                      {isIncidentColumnsOpen && (
                        <div
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 'calc(100% + 6px)',
                            width: '280px',
                            maxWidth: 'calc(100vw - 2rem)',
                            backgroundColor: 'var(--bg-primary)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '8px',
                            boxShadow: '0 12px 28px -5px rgba(0, 0, 0, 0.35)',
                            padding: '0.75rem',
                            zIndex: 80
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                              Visible Columns ({visibleIncidentKeys.size}/{currentIncidentColumns.length})
                            </span>
                            <button
                              type="button"
                              onClick={resetIncidentColumns}
                              style={{ background: 'none', border: 'none', color: 'var(--accent-gold)', fontSize: '0.72rem', cursor: 'pointer', padding: 0, fontWeight: 600 }}
                              title="Reset to default columns"
                            >
                              Reset
                            </button>
                          </div>

                          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.65rem' }}>
                            <button
                              type="button"
                              onClick={selectAllIncidentColumns}
                              style={{ flex: 1, background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '4px', fontSize: '0.72rem', padding: '0.28rem', color: 'var(--text-secondary)', cursor: 'pointer' }}
                            >
                              Select All
                            </button>
                            <button
                              type="button"
                              onClick={clearAllIncidentColumns}
                              style={{ flex: 1, background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '4px', fontSize: '0.72rem', padding: '0.28rem', color: 'var(--text-secondary)', cursor: 'pointer' }}
                            >
                              Clear All
                            </button>
                          </div>

                          <div style={{ maxHeight: '280px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                            {currentIncidentColumns.map(col => {
                              const isChecked = visibleIncidentKeys.has(col.key);
                              return (
                                <label
                                  key={col.key}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.5rem',
                                    fontSize: '0.8rem',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    padding: '0.25rem 0.35rem',
                                    borderRadius: '4px',
                                    backgroundColor: isChecked ? 'rgba(59, 130, 246, 0.08)' : 'transparent'
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleIncidentColumn(col.key)}
                                    style={{ accentColor: 'var(--accent-blue)' }}
                                  />
                                  <span>{col.label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => loadRiskIncidents(selectedIncidentsControlId, true, currentPage, pageSize, incidentsSearch, incidentsStatusFilter, 'ALL', incidentsDomain)}
                      disabled={incidentsLoading}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', padding: '0.42rem 0.85rem' }}
                      title="Refresh incident records from database"
                    >
                      <RefreshCw size={13} className={incidentsLoading ? 'animate-spin' : ''} />
                      <span>{incidentsLoading ? 'Refreshing...' : 'Refresh'}</span>
                    </button>

                    <EnterpriseExportControl
                      filename={`${incidentsDomain.toLowerCase()}_control_${selectedIncidentsControlId}_incidents_detailed`}
                      sheetName={incidentsDomain === 'TRANSACTION' ? 'Transaction Incidents' : 'Access Incidents'}
                      reportTitle={`Advanced ${incidentsDomain === 'TRANSACTION' ? 'Transaction' : 'Access'} Control ${selectedIncidentsControlId} Incident Detailed Audit`}
                      dataSource="Oracle Fusion Risk Management Cloud"
                      entityName="Incidents"
                      buttonText="Export Excel"
                      currentPageData={paginatedSlice}
                      filteredCount={isIncidentsServerPaging ? incidentsServerTotal : filteredIncidents.length}
                      totalCount={isIncidentsServerPaging ? Math.max(incidentsServerGrandTotal, incidentsServerTotal) : incidentsData.length}
                      appliedFilters={incidentsActiveFilters}
                      availableColumns={currentIncidentColumns.map(col => ({
                        key: col.key,
                        label: col.label,
                        defaultSelected: visibleIncidentKeys.has(col.key),
                        getValue: (i: any) => {
                          const val = getIncidentAttr(i, col.key, {
                            controlName: resolveIncidentControlName(i),
                            controlType: col.key === 'controlType' ? (i.controlType || (incidentsDomain === 'TRANSACTION' ? '174' : '173')) : undefined,
                            isTxControl: incidentsDomain === 'TRANSACTION'
                          });
                          if (col.key === 'controlType') return formatControlTypeName(val);
                          return val !== null && val !== undefined && val !== '' ? String(val) : 'None';
                        }
                      }))}
                      onFetchScopeData={async (scope) => {
                        if (scope === 'PAGE') return paginatedSlice;
                        if (isIncidentsServerPaging) {
                          return fetchAllIncidentsForExport(scope === 'FILTERED' ? 'FILTERED' : 'ALL');
                        }
                        if (scope === 'FILTERED') return filteredIncidents;
                        return incidentsData;
                      }}
                    />
                  </div>
                </div>

                {/* Active Incidents Filter Chips */}
                {hasActiveIncidentsFilters && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600 }}>Active Filters:</span>
                    {incidentsSearch && (
                      <span className="badge badge-blue" style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '2px 8px' }}>
                        Search: "{incidentsSearch}"
                        <X size={12} style={{ cursor: 'pointer' }} onClick={() => { setIncidentsSearch(''); setCurrentPage(1); }} />
                      </span>
                    )}
                    {incidentsStatusFilter !== 'ALL' && (
                      <span className="badge badge-blue" style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '2px 8px' }}>
                        Status: {incidentsStatusFilter === 'IN_REMEDIATION' ? 'In Remediation' : incidentsStatusFilter === 'RESOLVED' ? 'Closed / Resolved' : incidentsStatusFilter === 'ACCEPTED' ? 'Accepted' : incidentsStatusFilter === 'ASSIGNED' ? 'Assigned' : incidentsStatusFilter}
                        <X size={12} style={{ cursor: 'pointer' }} onClick={() => {
                          setIncidentsStatusFilter('ALL');
                          setCurrentPage(1);
                          if (selectedIncidentsControlId === 'ALL') {
                            loadRiskIncidents('ALL', false, 1, pageSize, incidentsSearch, 'ALL', 'ALL', incidentsDomain);
                          }
                        }} />
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* -------------------------------------------------------------
            REPORT 3: USER ROLE MAPPING FILTERS
            ------------------------------------------------------------- */}
          {activeReportId === 'USER_ROLE_MAPPING' && (
            <div style={{ display: 'flex', gap: '0.65rem', marginBottom: '1.25rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ position: 'relative', flex: 1, minWidth: '220px' }}>
                <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  className="form-input"
                  placeholder="Search user, email, role name, or role code..."
                  value={urmSearch}
                  onChange={(e) => { setUrmSearch(e.target.value); setCurrentPage(1); }}
                  style={{ paddingLeft: '2.1rem', fontSize: '0.84rem' }}
                />
              </div>

              <select
                className="form-select"
                value={urmStatusFilter}
                onChange={(e) => { setUrmStatusFilter(e.target.value); setCurrentPage(1); }}
                style={{ width: 'auto', minWidth: '135px', fontSize: '0.84rem' }}
              >
                <option value="ALL">Status: All ({urmUniqueCounts.total.toLocaleString()})</option>
                <option value="ACTIVE">Active Users ({urmActiveCount.toLocaleString()})</option>
                <option value="INACTIVE">Inactive Users ({urmInactiveCount.toLocaleString()})</option>
              </select>

              <button
                type="button"
                onClick={() => setUrmWrapText(prev => !prev)}
                className={`btn ${urmWrapText ? 'btn-primary' : 'btn-secondary'}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  fontSize: '0.8rem',
                  padding: '0.42rem 0.85rem'
                }}
                title={urmWrapText ? 'Switch to compact single-line view' : 'Wrap cells to show full text without truncation'}
              >
                <AlignLeft size={14} />
                <span>{urmWrapText ? 'Wrap: Full Text' : 'Wrap: Compact'}</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={loadUserRoleMappings}
                disabled={userRoleLoading}
                style={{ fontSize: '0.82rem' }}
              >
                <RefreshCw size={14} className={userRoleLoading ? 'animate-spin' : ''} />
                <span>Refresh</span>
              </button>
            </div>
          )}

          {/* -------------------------------------------------------------
            REPORT 4: ROLE HIERARCHY FILTERS
            ------------------------------------------------------------- */}
          {activeReportId === 'ROLE_HIERARCHY' && !selectedRolePrivilegeCode && (
            <div style={{ display: 'flex', gap: '0.65rem', marginBottom: '1.25rem', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
              {/* Filter controls */}
              <div style={{ position: 'relative', flex: 1, minWidth: '240px' }}>
                <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  className="form-input"
                  placeholder="Search by Role Code or Role Name..."
                  value={rhSearch}
                  onChange={(e) => {
                    setRhSearch(e.target.value);
                    setCurrentPage(1);
                  }}
                  style={{ paddingLeft: '2.1rem', fontSize: '0.84rem' }}
                />
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  Total Roles: <strong style={{ color: 'var(--text-primary)' }}>{filteredRhSummaryData.length.toLocaleString()}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => loadRoleHierarchy(true)}
                  disabled={hierarchyLoading || rhSyncing}
                  style={{ fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                  title="Reload role hierarchy records"
                >
                  <RefreshCw size={14} className={hierarchyLoading ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>

              </div>
            </div>
          )}

          {/* -------------------------------------------------------------
            REPORT 5: AUDIT HISTORY FILTERS
            ------------------------------------------------------------- */}
          {activeReportId === 'AUDIT_HISTORY' && (() => {
            const currentAuditProd = auditProducts.find(p => p.id === selectedAuditProduct);
            const requiresAuditBO = currentAuditProd?.requiresBusinessObjectType ?? true;
            const supportedAuditBOs = (currentAuditProd?.businessObjects || []).filter((b: any) => b.isSupported !== false);

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginBottom: '1.25rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 175px), 1fr))', gap: '0.75rem', alignItems: 'flex-end' }}>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Product:</label>
                    <select
                      className="form-select"
                      value={selectedAuditProduct}
                      disabled={auditLoading}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedAuditProduct(nextId);
                        setAuditConfigNotice('');
                        const nextProd = auditProducts.find(p => p.id === nextId);
                        if (!nextProd || !nextProd.requiresBusinessObjectType || !nextProd.businessObjects || nextProd.businessObjects.length === 0) {
                          setSelectedAuditBO('');
                        } else {
                          const firstSupported = nextProd.businessObjects.find((b: any) => b.isSupported !== false);
                          setSelectedAuditBO(firstSupported ? firstSupported.id : (nextProd.businessObjects[0]?.id || ''));
                        }
                      }}
                      style={{ width: '100%', fontSize: '0.84rem' }}
                    >
                      {auditProducts.map(p => (
                        <option key={p.id} value={p.id}>{cleanAuditProductName(p.productName || p.displayName)}</option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Business Object:</label>
                    <select
                      className="form-select"
                      value={selectedAuditBO}
                      disabled={auditLoading || !requiresAuditBO || !currentAuditProd || supportedAuditBOs.length === 0}
                      onChange={(e) => {
                        setSelectedAuditBO(e.target.value);
                        setAuditConfigNotice('');
                      }}
                      style={{
                        width: '100%',
                        fontSize: '0.84rem',
                        opacity: (!requiresAuditBO || !currentAuditProd || supportedAuditBOs.length === 0) ? 0.7 : 1
                      }}
                    >
                      {!requiresAuditBO ? (
                        <option value="">Not Required (Middleware Audit Events)</option>
                      ) : currentAuditProd && supportedAuditBOs.length > 0 ? (
                        supportedAuditBOs.map((b: any) => (
                          <option key={b.id} value={b.id}>{b.displayName}</option>
                        ))
                      ) : (
                        <option value="">None Available in Instance</option>
                      )}
                    </select>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>From Date:</label>
                      <button
                        type="button"
                        disabled={auditLoading}
                        onClick={() => {
                          setAuditFromDate(MIN_ALLOWED_AUDIT_DATE);
                          setAuditToDate(getTodayIsoDate());
                        }}
                        style={{ background: 'none', border: 'none', padding: 0, fontSize: '0.68rem', color: 'var(--accent-blue)', cursor: auditLoading ? 'not-allowed' : 'pointer', textDecoration: 'underline' }}
                        title="Set range from 01 Jan 2025 to now"
                      >
                        2025-Now
                      </button>
                    </div>
                    <HybridDateInput
                      value={auditFromDate}
                      min={MIN_ALLOWED_AUDIT_DATE}
                      max={getTodayIsoDate()}
                      disabled={auditLoading}
                      onChange={setAuditFromDate}
                      onCommit={handleAuditFromDateCommit}
                      onEnter={() => loadAuditHistory()}
                    />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>To Date:</label>
                    <HybridDateInput
                      value={auditToDate}
                      min={MIN_ALLOWED_AUDIT_DATE}
                      max={getTodayIsoDate()}
                      disabled={auditLoading}
                      onChange={setAuditToDate}
                      onCommit={handleAuditToDateCommit}
                      onEnter={() => loadAuditHistory()}
                    />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Username:</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Filter by username (optional)..."
                      value={auditUserQuery}
                      disabled={auditLoading}
                      onChange={(e) => setAuditUserQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') loadAuditHistory();
                      }}
                      style={{ fontSize: '0.84rem', height: '36px' }}
                    />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Event Type / Action:</label>
                    <select
                      className="form-select"
                      value={auditActionFilter}
                      disabled={auditLoading}
                      onChange={(e) => setAuditActionFilter(e.target.value)}
                      style={{ width: '100%', fontSize: '0.84rem' }}
                    >
                      <option value="ALL">All Events</option>
                      <option value="Object Data Insert">Object Data Insert</option>
                      <option value="Object Data Update">Object Data Update</option>
                      <option value="Object Data Delete">Object Data Delete</option>
                      <option value="Role Membership Add">Role Membership Add</option>
                      <option value="Role Membership Revoke">Role Membership Revoke</option>
                      <option value="CreateCredential">CreateCredential</option>
                      <option value="DeleteCredential">DeleteCredential</option>
                    </select>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.5rem' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => loadAuditHistory()}
                      disabled={auditLoading}
                      style={{ flex: 1, height: '36px', fontSize: '0.84rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem' }}
                    >
                      {auditLoading ? (
                        <>
                          <RefreshCw size={14} className="animate-spin" />
                          <span>Searching...</span>
                        </>
                      ) : (
                        <>
                          <Search size={14} />
                          <span>Run Query</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleClearAuditFilters}
                      disabled={auditLoading}
                      style={{ height: '36px', padding: '0 0.75rem', fontSize: '0.82rem' }}
                      title="Clear all filters"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* Quick Range Presets */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--border-color)', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Quick Range Presets:</span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '0.2rem 0.65rem', fontSize: '0.74rem', borderRadius: '9999px' }}
                    onClick={() => setAuditQuickRange('today')}
                    disabled={auditLoading}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '0.2rem 0.65rem', fontSize: '0.74rem', borderRadius: '9999px' }}
                    onClick={() => setAuditQuickRange('7d')}
                    disabled={auditLoading}
                  >
                    Last 7 Days
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '0.2rem 0.65rem', fontSize: '0.74rem', borderRadius: '9999px' }}
                    onClick={() => setAuditQuickRange('30d')}
                    disabled={auditLoading}
                  >
                    Last 30 Days
                  </button>
                </div>

                {auditDateWarning && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#D97706', fontSize: '0.76rem' }}>
                    <AlertCircle size={13} />
                    <span>{auditDateWarning}</span>
                  </div>
                )}

                {auditConfigNotice && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.75rem 1rem',
                    backgroundColor: 'rgba(245, 158, 11, 0.08)',
                    borderLeft: '4px solid var(--accent-gold)',
                    borderRadius: '8px',
                    color: 'var(--text-primary)',
                    fontSize: '0.82rem'
                  }}>
                    <AlertCircle size={16} style={{ color: 'var(--accent-gold)', flexShrink: 0 }} />
                    <span>{auditConfigNotice}</span>
                  </div>
                )}

                {auditHasSearched && auditLastQuerySummary && (
                  <div style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '8px',
                    background: 'rgba(37, 99, 235, 0.04)',
                    borderLeft: '4px solid var(--accent-blue)',
                    display: 'flex',
                    gap: '2rem',
                    flexWrap: 'wrap',
                    alignItems: 'center'
                  }}>
                    <div>
                      <span style={{ fontSize: '0.68rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700 }}>Audit Results</span>
                      <div style={{ fontSize: '0.98rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                        {auditTotalRecords.toLocaleString()} records found
                        {auditChunkProgress && (
                          <span style={{ fontSize: '0.74rem', fontWeight: 500, color: 'var(--text-secondary)', marginLeft: '0.5rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                            <RefreshCw size={12} className="animate-spin" style={{ color: 'var(--accent-blue)' }} />
                            Loading older dates ({auditChunkProgress.loadedChunks}/{auditChunkProgress.totalChunks})...
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.68rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700 }}>Product</span>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {cleanAuditProductName(auditLastQuerySummary.productDisplayName)}
                      </div>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.68rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700 }}>Business Object</span>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {auditLastQuerySummary.businessObjectDisplayName}
                      </div>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.68rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700 }}>Date Range</span>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {auditLastQuerySummary.fromDate} – {auditLastQuerySummary.toDate}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Error Banner */}
          {(controlsError || incidentsError || userRoleError || hierarchyError || auditError) && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              padding: '0.75rem 1rem',
              backgroundColor: '#FEF2F2',
              border: '1px solid #FCA5A5',
              borderRadius: '8px',
              color: '#B91C1C',
              fontSize: '0.82rem',
              marginBottom: '1rem'
            }}>
              <AlertCircle size={16} />
              <span>{controlsError || incidentsError || userRoleError || hierarchyError || auditError}</span>
            </div>
          )}

          {/* Top Pagination Controls */}
          {activeReportId && !(activeReportId === 'ROLE_HIERARCHY' && selectedRolePrivilegeCode) && totalRows > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                Showing <strong style={{ color: 'var(--text-primary)' }}>{totalRows === 0 ? 0 : (currentPage - 1) * pageSize + 1}</strong> to <strong style={{ color: 'var(--text-primary)' }}>{Math.min(currentPage * pageSize, totalRows)}</strong> of <strong style={{ color: 'var(--text-primary)' }}>{totalRows.toLocaleString()}</strong> records
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.78rem' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Rows per page:</span>
                  <select
                    className="form-select"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(parseInt(e.target.value, 10));
                      setCurrentPage(1);
                    }}
                    style={{
                      width: '78px',
                      minWidth: '78px',
                      height: '28px',
                      padding: '0.15rem 1.6rem 0.15rem 0.6rem',
                      fontSize: '0.78rem',
                      lineHeight: 1.2,
                      backgroundPosition: 'right 0.45rem center',
                      backgroundSize: '0.75rem',
                      borderRadius: '6px',
                      cursor: 'pointer'
                    }}
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </div>

                {totalPages > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                      disabled={currentPage === 1}
                      style={{ padding: '0.25rem 0.55rem', height: '28px' }}
                    >
                      <ChevronLeft size={14} />
                    </button>

                    <span style={{ fontSize: '0.78rem', color: 'var(--text-primary)', padding: '0 0.35rem' }}>
                      Page {currentPage} of {totalPages}
                    </span>

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                      disabled={currentPage === totalPages || totalRows === 0}
                      style={{ padding: '0.25rem 0.55rem', height: '28px' }}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* -------------------------------------------------------------
            4. REPORT DATA TABLES
            ------------------------------------------------------------- */}
          <div style={{ border: '1px solid var(--border-color)', borderRadius: '8px', minHeight: '300px', overflow: 'hidden' }}>

            {/* Table 1: Control Summary */}
            {activeReportId === 'CONTROL_SUMMARY' && (
              <div style={{ overflowX: 'auto' }}>
                <table className="enterprise-table" style={{ minWidth: '1200px' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '100px' }}>Control ID</th>
                      <th style={{ minWidth: '260px' }}>Control Name</th>
                      <th style={{ width: '90px' }}>Status</th>
                      <th style={{ width: '90px' }}>State</th>
                      <th style={{ width: '110px' }}>Control Type</th>
                      <th style={{ width: '130px', textAlign: 'right' }}>Total Incidents</th>
                      <th style={{ width: '100px', textAlign: 'right' }}>Assigned</th>
                      <th style={{ width: '110px', textAlign: 'right' }}>Remediation</th>
                      <th style={{ width: '100px', textAlign: 'right' }}>Accepted</th>
                      <th style={{ width: '120px', textAlign: 'right' }}>Closed / Resolved</th>
                      <th style={{ width: '140px' }}>Last Run Date</th>
                      <th style={{ width: '150px', whiteSpace: 'nowrap' }}>Last Run By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {controlsLoading ? (
                      <TableLoadingState
                        title="Loading Controls Summary..."
                        subtitle="Reading synced enterprise controls, scheduled jobs, and incident exposure"
                        colSpan={12}
                        skeletonRows={5}
                        minHeight="280px"
                      />
                    ) : paginatedSlice.length === 0 ? (
                      <tr>
                        <td colSpan={12} style={{ textAlign: 'center', padding: '3.5rem 1rem' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'var(--bg-secondary)', marginBottom: '0.75rem', color: 'var(--text-muted)' }}>
                            <Shield size={24} />
                          </div>
                          <h4 style={{ margin: '0 0 0.25rem 0', fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                            No Advanced Controls Found
                          </h4>
                          <p style={{ margin: '0 0 1rem 0', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                            No controls match the selected filters or search query.
                          </p>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => {
                              setControlsSearch('');
                              setControlsStatusFilter('ALL');
                              setControlsTypeFilter('ALL');
                              setControlsIncidentFilter('ALL');
                              setCurrentPage(1);
                            }}
                            style={{ fontSize: '0.8rem', padding: '0.35rem 0.85rem' }}
                          >
                            Clear All Filters
                          </button>
                        </td>
                      </tr>
                    ) : (
                      paginatedSlice.map((ctrl: any) => {
                        const hasIncidents = ctrl.totalIncidentCount !== null && ctrl.totalIncidentCount > 0;

                        return (
                          <tr key={ctrl.controlId || ctrl.id}>
                            {/* 1. Control ID */}
                            <td>
                              <span style={{ fontWeight: 700, color: 'var(--accent-blue)', fontSize: '0.84rem' }}>
                                {ctrl.controlId || ctrl.id}
                              </span>
                            </td>

                            {/* 2. Control Name */}
                            <td>
                              <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.84rem' }}>
                                {ctrl.controlName || ctrl.name}
                              </div>
                              {ctrl.description && (
                                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.15rem', maxWidth: '340px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={ctrl.description}>
                                  {ctrl.description}
                                </div>
                              )}
                            </td>

                            {/* 3. Status */}
                            <td>
                              <span className={`badge ${(ctrl.status || '').toUpperCase() === 'ACTIVE' ? 'badge-active' : 'badge-inactive'}`} style={{ fontSize: '0.68rem' }}>
                                {(ctrl.status || 'ACTIVE').toUpperCase()}
                              </span>
                            </td>

                            {/* 4. State */}
                            <td>
                              <span className="badge badge-gold" style={{ fontSize: '0.68rem' }}>
                                {(ctrl.state || 'APPROVED').toUpperCase()}
                              </span>
                            </td>

                            {/* 5. Control Type (verified Oracle Type value: 173 = Access, 174 = Transaction) */}
                            <td>
                              {(() => {
                                const code = ctrl.controlTypeCode;
                                const hasCode = code !== null && code !== undefined && String(code).trim() !== '';
                                const label = hasCode ? formatControlTypeName(code) : (ctrl.controlTypeName || 'Other');
                                const access = isAccessControl(code);
                                const transaction = !access && (isTransactionControl(code) || label === 'Transaction Control');
                                return (
                                  <span
                                    className="badge"
                                    style={{
                                      fontSize: '0.7rem',
                                      fontWeight: 600,
                                      backgroundColor: access ? 'rgba(37, 99, 235, 0.1)' : transaction ? 'rgba(99, 102, 241, 0.12)' : 'var(--bg-tertiary)',
                                      color: access ? '#1D4ED8' : transaction ? '#4F46E5' : 'var(--text-secondary)',
                                      border: access ? '1px solid rgba(37, 99, 235, 0.25)' : transaction ? '1px solid rgba(99, 102, 241, 0.3)' : '1px solid var(--border-color)'
                                    }}
                                    title={hasCode ? `Oracle Type: ${code}` : 'Oracle type code not provided'}
                                  >
                                    {label}
                                  </span>
                                );
                              })()}
                            </td>

                            {/* 6. Total Incidents */}
                            <td style={{ textAlign: 'right' }}>
                              {ctrl.countsStatus === 'READY' ? (
                                <span style={{ fontWeight: 700, fontSize: '0.86rem', color: hasIncidents ? 'var(--accent-red)' : 'var(--accent-green)' }}>
                                  {ctrl.totalIncidentCount?.toLocaleString()}
                                </span>
                              ) : ctrl.countsStatus === 'PARTIAL' ? (
                                <span
                                  style={{ fontWeight: 700, fontSize: '0.84rem', color: hasIncidents ? 'var(--accent-red)' : 'var(--text-primary)' }}
                                  title="Total incident count is verified from Oracle Fusion. Status-level breakdown has not yet been calculated."
                                >
                                  {ctrl.totalIncidentCount !== null && ctrl.totalIncidentCount !== undefined ? ctrl.totalIncidentCount.toLocaleString() : '—'}
                                </span>
                              ) : ctrl.countsStatus === 'CALCULATING' ? (
                                <span style={{ fontSize: '0.74rem', color: 'var(--accent-blue)', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                                  <RefreshCw size={11} className="animate-spin" /> Calculating...
                                </span>
                              ) : ctrl.countsStatus === 'ERROR' ? (
                                <span className="badge badge-danger" style={{ fontSize: '0.65rem' }}>Error</span>
                              ) : (
                                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Not scanned</span>
                              )}
                            </td>

                            {/* 7. Assigned */}
                            <td style={{ textAlign: 'right', fontSize: '0.82rem' }}>
                              {ctrl.assignedCount !== null && ctrl.assignedCount !== undefined ? (
                                <span style={{ color: ctrl.assignedCount > 0 ? 'var(--accent-red)' : 'var(--text-secondary)' }}>
                                  {ctrl.assignedCount.toLocaleString()}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              )}
                            </td>

                            {/* 7b. Remediation */}
                            <td style={{ textAlign: 'right', fontSize: '0.82rem' }}>
                              {ctrl.remediateCount !== null && ctrl.remediateCount !== undefined ? (
                                <span style={{ color: ctrl.remediateCount > 0 ? '#F59E0B' : 'var(--text-secondary)' }}>
                                  {ctrl.remediateCount.toLocaleString()}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              )}
                            </td>

                            {/* 8. Accepted */}
                            <td style={{ textAlign: 'right', fontSize: '0.82rem' }}>
                              {ctrl.acceptedCount !== null && ctrl.acceptedCount !== undefined ? (
                                <span>{ctrl.acceptedCount.toLocaleString()}</span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              )}
                            </td>

                            {/* 9. Closed / Resolved */}
                            <td style={{ textAlign: 'right', fontSize: '0.82rem' }}>
                              {ctrl.closedOrResolvedCount !== null && ctrl.closedOrResolvedCount !== undefined ? (
                                <span style={{ color: ctrl.closedOrResolvedCount > 0 ? 'var(--accent-green)' : 'var(--text-secondary)' }}>
                                  {ctrl.closedOrResolvedCount.toLocaleString()}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              )}
                            </td>

                            {/* 10. Last Run Date */}
                            <td style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                              {formatOracleDate(ctrl.lastRunDate)}
                            </td>

                            {/* 11. Scheduled By */}
                            <td style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                              {ctrl.scheduledBy || <span style={{ color: 'var(--text-muted)' }}>—</span>}
                            </td>

                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* Table 2: Incidents Detailed (Unified Schema with Advanced Controls) */}
            {activeReportId === 'INCIDENTS_DETAILED' && (
              <div>
                <div style={{ overflowX: 'auto' }}>
                  <table className="enterprise-table" style={{ width: '100%', minWidth: visibleIncidentKeys.size > 10 ? '2400px' : '1100px' }}>
                    <thead>
                      <tr>
                        {currentIncidentColumns.filter(c => visibleIncidentKeys.has(c.key)).map(c => (
                          <th
                            key={c.key}
                            style={c.stickyLeft
                              ? { position: 'sticky', left: 0, zIndex: 3, backgroundColor: 'var(--bg-secondary)', minWidth: c.minWidth || '140px', whiteSpace: 'nowrap', boxShadow: '2px 0 5px rgba(0,0,0,0.08)' }
                              : { minWidth: c.minWidth || '140px', whiteSpace: 'nowrap', ...((c.key === 'priority') ? { textAlign: 'center' as const } : {}) }}
                          >
                            {c.label.toUpperCase()}
                          </th>
                        ))}
                        <th style={{ position: 'sticky', right: 0, zIndex: 3, backgroundColor: 'var(--bg-secondary)', minWidth: '100px', textAlign: 'center', whiteSpace: 'nowrap', boxShadow: '-2px 0 5px rgba(0,0,0,0.08)' }}>ACTION</th>
                      </tr>
                    </thead>
                    {!incidentsLoading && paginatedSlice.length > 0 && (
                      <tbody>
                        {paginatedSlice.map((inc: any, idx: number) => (
                          <tr key={inc.id || idx}>
                            {currentIncidentColumns
                              .filter(c => visibleIncidentKeys.has(c.key))
                              .map(col => renderSharedIncidentCell(inc, col.key, {
                                columns: currentIncidentColumns,
                                wrapText: incidentWrapText,
                                context: {
                                  controlName: resolveIncidentControlName(inc),
                                  isTxControl: incidentsDomain === 'TRANSACTION'
                                }
                              }))}

                            <td style={{ position: 'sticky', right: 0, zIndex: 2, backgroundColor: 'var(--bg-primary)', textAlign: 'center', whiteSpace: 'nowrap', boxShadow: '-2px 0 5px rgba(0,0,0,0.08)' }}>
                              <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setSelectedIncidentDetail(inc)}
                                style={{ padding: '0.25rem 0.55rem', fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                              >
                                <Eye size={12} />
                                <span>Details</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    )}
                  </table>
                </div>

                {incidentsLoading ? (
                  <div style={{ padding: '2rem 1rem', borderTop: '1px solid var(--border-color)' }}>
                    <ContentLoadingState
                      title="Loading incidents..."
                      subtitle="Retrieving continuous monitoring incidents and compliance records"
                      minHeight="280px"
                      showSkeleton={true}
                      skeletonRows={5}
                    />
                  </div>
                ) : paginatedSlice.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '3.5rem 1rem', borderTop: '1px solid var(--border-color)' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'var(--bg-secondary)', marginBottom: '0.75rem', color: 'var(--text-muted)' }}>
                      <ShieldAlert size={24} />
                    </div>
                    <h4 style={{ margin: '0 0 0.25rem 0', fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                      {selectedIncidentsControlId === '113308' ? 'Zero Incidents Confirmed' : 'No Incidents Found'}
                    </h4>
                    <p style={{ margin: '0 0 1rem 0', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                      {selectedIncidentsControlId === '113308'
                        ? 'Control #113308 has 0 active continuous monitoring violations.'
                        : 'No incident records match the current domain, filter selection, or search criteria.'}
                    </p>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        setIncidentsSearch('');
                        setIncidentsStatusFilter('ALL');
                        setCurrentPage(1);
                        if (selectedIncidentsControlId === 'ALL') {
                          loadRiskIncidents('ALL', false, 1, pageSize, '', 'ALL', 'ALL', incidentsDomain);
                        }
                      }}
                      style={{ fontSize: '0.8rem', padding: '0.35rem 0.85rem' }}
                    >
                      Clear Filters
                    </button>
                  </div>
                ) : null}
              </div>
            )}

            {/* Table 3: User Role Mapping */}
            {activeReportId === 'USER_ROLE_MAPPING' && (
              <div style={{ overflowX: 'auto' }}>
                <table className="enterprise-table">
                  <thead>
                    <tr>
                      <th style={{ minWidth: urmWrapText ? '150px' : undefined, whiteSpace: urmWrapText ? 'normal' : 'nowrap' }}>Username</th>
                      <th style={{ minWidth: urmWrapText ? '140px' : undefined, whiteSpace: urmWrapText ? 'normal' : 'nowrap' }}>Display Name</th>
                      <th style={{ minWidth: urmWrapText ? '190px' : undefined, whiteSpace: urmWrapText ? 'normal' : 'nowrap' }}>Email</th>
                      <th style={{ whiteSpace: 'nowrap' }}>Status</th>
                      <th style={{ minWidth: urmWrapText ? '190px' : undefined, whiteSpace: urmWrapText ? 'normal' : 'nowrap' }}>Role Name</th>
                      <th style={{ minWidth: urmWrapText ? '200px' : undefined, whiteSpace: urmWrapText ? 'normal' : 'nowrap' }}>Role Code</th>
                      <th style={{ whiteSpace: 'nowrap' }}>Role Category</th>
                      <th style={{ whiteSpace: 'nowrap' }}>Functional Privileges</th>
                    </tr>
                  </thead>
                  <tbody>
                    {userRoleLoading ? (
                      Array.from({ length: 8 }).map((_, idx) => (
                        <tr key={`urm-skel-${idx}`} className="animate-pulse">
                          <td><div style={{ height: '14px', width: '80px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '130px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '140px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '18px', width: '50px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px' }}></div></td>
                          <td><div style={{ height: '14px', width: '180px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '90px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '18px', width: '60px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px' }}></div></td>
                          <td><div style={{ height: '18px', width: '90px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px' }}></div></td>
                        </tr>
                      ))
                    ) : paginatedSlice.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-secondary)' }}>
                          {urmServerSearching ? 'Searching directory...' : 'No user role assignments match the selected filters.'}
                        </td>
                      </tr>
                    ) : (
                      paginatedSlice.map((row: any) => {
                        const cellWrapStyle: React.CSSProperties = urmWrapText
                          ? { whiteSpace: 'normal', wordBreak: 'break-word', overflowWrap: 'anywhere' }
                          : { whiteSpace: 'nowrap', wordBreak: 'normal', overflowWrap: 'normal' };
                        return (
                          <tr key={row.id}>
                            <td style={{ fontWeight: 600, color: 'var(--accent-blue)', ...cellWrapStyle }}>{row.username}</td>
                            <td style={cellWrapStyle}>{row.displayName}</td>
                            <td style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', ...cellWrapStyle }}>{row.email}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <span className={`badge ${row.status === 'Active' ? 'badge-active' : 'badge-inactive'}`} style={{ fontSize: '0.68rem' }}>
                                {row.status}
                              </span>
                            </td>
                            <td style={{ fontWeight: 500, ...cellWrapStyle }}>
                              {row.roleCode && row.roleCode !== '—' ? (
                                <span
                                  style={{ color: 'var(--accent-blue)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                                  onClick={() => handleOpenTreeModal(row.roleName || row.roleCode)}
                                  title="Click to view role hierarchy tree"
                                >
                                  <Shield size={13} style={{ flexShrink: 0 }} />
                                  <span>{row.roleName}</span>
                                </span>
                              ) : (
                                row.roleName
                              )}
                            </td>
                            <td style={cellWrapStyle}><code style={{ fontSize: '0.78rem' }}>{row.roleCode}</code></td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <span className="badge badge-gold" style={{ fontSize: '0.68rem' }}>
                                {row.category}
                              </span>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              {(row.privilegeCount > 0 || (row.privileges && row.privileges.length > 0)) ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    setRhSelectedPrivItem({
                                      roleName: row.roleName,
                                      roleCode: row.roleCode,
                                      category: row.category,
                                      parentRole: `User: ${row.displayName || row.username}`,
                                      relationshipType: `User Role Assignment (${row.status})`,
                                      privileges: row.privileges || []
                                    });
                                    setRhPrivSearch('');
                                    setRhPrivTab('all');
                                    setRhPrivModalOpen(true);

                                    const lookupKey = (row.roleCode && row.roleCode !== '—') ? row.roleCode : row.roleName;
                                    if (lookupKey) {
                                      try {
                                        const detailRes = await api.getCompletePrivilegeCount(lookupKey);
                                        if (detailRes?.success && Array.isArray(detailRes.details) && detailRes.details.length > 0) {
                                          const mapped = detailRes.details.map((d: any) => ({
                                            type: String(d.type || 'DIRECT').toUpperCase(),
                                            code: d.privilegeCode || d.code || '',
                                            name: d.privilegeName || d.name || d.privilegeCode || '',
                                            description: d.sourceRoles
                                              ? `${d.type || 'INDIRECT'} • Via: ${d.sourceRoles}`
                                              : (d.type || 'DIRECT')
                                          }));
                                          setRhSelectedPrivItem((prev: any) =>
                                            prev && prev.roleCode === row.roleCode
                                              ? { ...prev, privileges: mapped }
                                              : prev
                                          );
                                        }
                                      } catch (_) { }
                                    }
                                  }}
                                  className="badge badge-blue"
                                  style={{
                                    fontSize: '0.7rem',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.3rem',
                                    border: '1px solid rgba(37, 99, 235, 0.25)',
                                    backgroundColor: 'rgba(37, 99, 235, 0.08)',
                                    color: 'var(--accent-blue)',
                                    padding: '3px 8px',
                                    borderRadius: '6px'
                                  }}
                                  title="Click to view all privileges, codes, and descriptions"
                                >
                                  <Key size={11} style={{ flexShrink: 0 }} />
                                  <span>{row.privilegeCount || row.privileges?.length || 0} Privileges</span>
                                </button>
                              ) : (
                                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* Table 4: Role Hierarchy & Role Privilege Detail */}
            {activeReportId === 'ROLE_HIERARCHY' && (
              selectedRolePrivilegeCode ? (
                <div className="role-privilege-detail-page" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                  {/* Top Action / Navigation Bar */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', paddingBottom: '0.75rem', borderBottom: '1px solid var(--border-color)' }}>
                    <button
                      type="button"
                      onClick={handleBackToSummary}
                      className="btn btn-secondary"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.84rem', fontWeight: 600, padding: '0.4rem 0.9rem' }}
                    >
                      <ArrowLeft size={16} />
                      <span>Back to Role Hierarchy Summary</span>
                    </button>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                      <EnterpriseExportControl
                        filename={`role_privileges_${(selectedRolePrivilegeCode || 'role').replace(/[^a-zA-Z0-9_]/g, '_')}`}
                        sheetName="Role Privileges"
                        reportTitle={`Role Privilege Detail — ${selectedRolePrivilegeName || selectedRolePrivilegeCode}`}
                        dataSource="Oracle Fusion Security Cloud (BIP: /Custom/privilege Count check Report.xdo)"
                        entityName="Privileges"
                        buttonText="Export Report"
                        disabled={rhPrivilegeDetailLoading || !(rhPrivilegeDetailData?.details?.length)}
                        currentPageData={paginatedDetailsSlice}
                        filteredCount={activeDetails.length}
                        totalCount={rhPrivilegeDetailData?.details?.length || 0}
                        appliedFilters={[
                          { label: 'Role', value: `${selectedRolePrivilegeName || selectedRolePrivilegeCode} (${selectedRolePrivilegeCode})` },
                          {
                            label: 'Summary',
                            value: `Direct: ${rhPrivilegeDetailData?.directCount ?? 0} | Indirect: ${rhPrivilegeDetailData?.indirectCount ?? 0} | Total: ${rhPrivilegeDetailData?.totalCount ?? (rhPrivilegeDetailData?.details?.length || 0)}`
                          },
                          ...(rhPrivilegeDetailTab !== 'all' ? [{ label: 'Type Filter', value: rhPrivilegeDetailTab.toUpperCase() }] : []),
                          ...(rolePrivilegeDetailSearch.trim() ? [{ label: 'Search', value: rolePrivilegeDetailSearch.trim() }] : [])
                        ]}
                        availableColumns={[
                          { key: 'roleName', label: 'Role Name', defaultSelected: true, getValue: () => selectedRolePrivilegeName || selectedRolePrivilegeCode || '' },
                          { key: 'roleCode', label: 'Role Code', defaultSelected: true, getValue: () => selectedRolePrivilegeCode || '' },
                          { key: 'type', label: 'Type', defaultSelected: true, getValue: (d: any) => d.type || '' },
                          { key: 'sourceRoles', label: 'Inherited From Role Code', defaultSelected: true, getValue: (d: any) => d.sourceRoles || selectedRolePrivilegeCode || '' },
                          { key: 'privilegeName', label: 'Privilege Name', defaultSelected: true, getValue: (d: any) => d.privilegeName || '' },
                          { key: 'privilegeCode', label: 'Privilege Code', defaultSelected: true, getValue: (d: any) => d.privilegeCode || '' }
                        ]}
                        onFetchScopeData={async (scope) => {
                          if (scope === 'PAGE') return paginatedDetailsSlice;
                          if (scope === 'FILTERED') return activeDetails;
                          return rhPrivilegeDetailData?.details || [];
                        }}
                      />

                      <button
                        type="button"
                        onClick={() => handleOpenTreeModal(selectedRolePrivilegeCode || selectedRolePrivilegeName)}
                        className="btn btn-primary"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.84rem', fontWeight: 600, padding: '0.4rem 0.9rem' }}
                        title="Open Role Hierarchy Explorer for this role"
                      >
                        <FolderTree size={16} />
                        <span>View Hierarchy Tree</span>
                      </button>
                    </div>

                  </div>

                  {/* Role Privilege Detail Card & Metadata */}
                  <div style={{ backgroundColor: 'var(--bg-secondary)', borderRadius: '12px', border: '1px solid var(--border-color)', padding: '1.25rem 1.5rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--accent-blue)' }}>
                        Role Privilege Detail
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>Role Code:</span>
                        <code style={{ fontSize: '0.9rem', color: 'var(--accent-blue)', backgroundColor: 'var(--bg-tertiary)', padding: '2px 8px', borderRadius: '4px', fontWeight: 700 }}>
                          {selectedRolePrivilegeCode}
                        </code>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>Role Name:</span>
                        <span style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {selectedRolePrivilegeName || selectedRolePrivilegeCode}
                        </span>
                      </div>
                    </div>

                    {/* Summary Counts Banner */}
                    <div style={{
                      marginTop: '1.25rem',
                      padding: '0.85rem 1.25rem',
                      borderRadius: '8px',
                      border: '1px solid var(--border-color)',
                      backgroundColor: 'var(--bg-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-around',
                      flexWrap: 'wrap',
                      gap: '1.5rem',
                      fontSize: '0.95rem',
                      fontWeight: 600
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>Direct:</span>
                        <span className="badge badge-primary" style={{ fontSize: '0.85rem', padding: '3px 10px' }}>
                          {rhPrivilegeDetailLoading ? '…' : (rhPrivilegeDetailData?.directCount ?? 0)}
                        </span>
                      </div>
                      <div style={{ width: '1px', height: '24px', backgroundColor: 'var(--border-color)' }}></div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>Indirect:</span>
                        <span className="badge badge-purple" style={{ fontSize: '0.85rem', padding: '3px 10px' }}>
                          {rhPrivilegeDetailLoading ? '…' : (rhPrivilegeDetailData?.indirectCount ?? 0)}
                        </span>
                      </div>
                      <div style={{ width: '1px', height: '24px', backgroundColor: 'var(--border-color)' }}></div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>Total:</span>
                        <span className="badge badge-neutral" style={{ fontSize: '0.85rem', padding: '3px 10px' }}>
                          {rhPrivilegeDetailLoading ? '…' : (rhPrivilegeDetailData?.totalCount ?? 0)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Tab Switchers & Search Bar */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
                    <div style={{ display: 'flex', gap: '0.4rem', backgroundColor: 'var(--bg-tertiary)', borderRadius: '8px', padding: '4px', border: '1px solid var(--border-color)' }}>
                      <button
                        type="button"
                        onClick={() => { setRhPrivilegeDetailTab('all'); setRolePrivilegeDetailPage(1); }}
                        className={rhPrivilegeDetailTab === 'all' ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{
                          padding: '0.35rem 0.95rem',
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          borderRadius: '6px',
                          border: 'none',
                          cursor: 'pointer',
                          backgroundColor: rhPrivilegeDetailTab === 'all' ? 'var(--accent-blue)' : 'transparent',
                          color: rhPrivilegeDetailTab === 'all' ? '#ffffff' : 'var(--text-secondary)'
                        }}
                      >
                        All ({rhPrivilegeDetailData?.totalCount ?? (rhPrivilegeDetailData?.details?.length ?? 0)})
                      </button>
                      <button
                        type="button"
                        onClick={() => { setRhPrivilegeDetailTab('direct'); setRolePrivilegeDetailPage(1); }}
                        className={rhPrivilegeDetailTab === 'direct' ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{
                          padding: '0.35rem 0.95rem',
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          borderRadius: '6px',
                          border: 'none',
                          cursor: 'pointer',
                          backgroundColor: rhPrivilegeDetailTab === 'direct' ? 'var(--accent-blue)' : 'transparent',
                          color: rhPrivilegeDetailTab === 'direct' ? '#ffffff' : 'var(--text-secondary)'
                        }}
                      >
                        Direct ({rhPrivilegeDetailData?.directCount ?? 0})
                      </button>
                      <button
                        type="button"
                        onClick={() => { setRhPrivilegeDetailTab('indirect'); setRolePrivilegeDetailPage(1); }}
                        className={rhPrivilegeDetailTab === 'indirect' ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{
                          padding: '0.35rem 0.95rem',
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          borderRadius: '6px',
                          border: 'none',
                          cursor: 'pointer',
                          backgroundColor: rhPrivilegeDetailTab === 'indirect' ? 'var(--accent-blue)' : 'transparent',
                          color: rhPrivilegeDetailTab === 'indirect' ? '#ffffff' : 'var(--text-secondary)'
                        }}
                      >
                        Indirect ({rhPrivilegeDetailData?.indirectCount ?? 0})
                      </button>
                    </div>

                    <div style={{ position: 'relative', width: '320px' }}>
                      <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                      <input
                        type="text"
                        className="form-input"
                        placeholder="Search by privilege code, name, source..."
                        value={rolePrivilegeDetailSearch}
                        onChange={(e) => {
                          setRolePrivilegeDetailSearch(e.target.value);
                          setRolePrivilegeDetailPage(1);
                        }}
                        style={{ paddingLeft: '2rem', fontSize: '0.82rem', height: '34px' }}
                      />
                    </div>
                  </div>

                  {/* Detail Table */}
                  <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
                    <table className="enterprise-table" style={{ width: '100%', margin: 0 }}>
                      <thead>
                        <tr>
                          <th style={{ width: '18%' }}>Role Name</th>
                          <th style={{ width: '18%' }}>Role Code</th>
                          <th style={{ width: '10%' }}>Type</th>
                          <th style={{ width: '18%' }}>Inherited from role code</th>
                          <th style={{ width: '18%' }}>Privilege Name</th>
                          <th style={{ width: '18%' }}>Privilege Code</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rhPrivilegeDetailLoading ? (
                          Array.from({ length: 6 }).map((_, idx) => (
                            <tr key={`p-skel-${idx}`} className="animate-pulse">
                              <td><div style={{ height: '14px', width: '140px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                              <td><div style={{ height: '14px', width: '120px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                              <td><div style={{ height: '18px', width: '60px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px' }}></div></td>
                              <td><div style={{ height: '14px', width: '140px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                              <td><div style={{ height: '14px', width: '160px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                              <td><div style={{ height: '14px', width: '120px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                            </tr>
                          ))
                        ) : rhPrivilegeDetailError ? (
                          <tr>
                            <td colSpan={6} style={{ textAlign: 'center', padding: '3rem 1rem' }}>
                              <AlertCircle size={28} style={{ color: 'var(--accent-red)', marginBottom: '0.5rem' }} />
                              <div style={{ fontWeight: 600, fontSize: '0.92rem', color: 'var(--accent-red)' }}>{rhPrivilegeDetailError}</div>
                              <button
                                type="button"
                                onClick={() => loadPrivilegeDetail(selectedRolePrivilegeCode, selectedRolePrivilegeName, true)}
                                className="btn btn-secondary"
                                style={{ marginTop: '0.75rem', fontSize: '0.78rem' }}
                              >
                                Retry Fetching from Oracle
                              </button>
                            </td>
                          </tr>
                        ) : activeDetails.length === 0 ? (
                          <tr>
                            <td colSpan={6} style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--text-secondary)' }}>
                              No {rhPrivilegeDetailTab === 'all' ? '' : `${rhPrivilegeDetailTab} `}privileges found for this role.
                            </td>
                          </tr>
                        ) : (
                          paginatedDetailsSlice.map((d: any, idx: number) => (
                            <tr key={`${d.privilegeCode}-${idx}`}>
                              <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                {selectedRolePrivilegeName || selectedRolePrivilegeCode}
                              </td>
                              <td>
                                <code style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{selectedRolePrivilegeCode}</code>
                              </td>
                              <td>
                                <span className={`badge ${d.type === 'DIRECT' ? 'badge-primary' : 'badge-purple'}`} style={{ fontSize: '0.68rem', fontWeight: 700 }}>
                                  {d.type}
                                </span>
                              </td>
                              <td style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', maxWidth: '280px', wordBreak: 'break-word', lineHeight: 1.4 }}>
                                {d.sourceRoles || selectedRolePrivilegeCode}
                              </td>
                              <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                {d.privilegeName}
                              </td>
                              <td>
                                <code style={{ fontSize: '0.78rem', color: 'var(--accent-blue)' }}>{d.privilegeCode}</code>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Detail View Pagination */}
                  {activeDetails.length > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '0.5rem 0' }}>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                        Showing {(rolePrivilegeDetailPage - 1) * rolePrivilegeDetailPageSize + 1} to {Math.min(rolePrivilegeDetailPage * rolePrivilegeDetailPageSize, activeDetails.length)} of <strong>{activeDetails.length.toLocaleString()}</strong> {rhPrivilegeDetailTab === 'all' ? '' : `${rhPrivilegeDetailTab} `}privileges
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setRolePrivilegeDetailPage(prev => Math.max(1, prev - 1))}
                          disabled={rolePrivilegeDetailPage === 1}
                          style={{ padding: '0.2rem 0.6rem', height: '28px' }}
                        >
                          <ChevronLeft size={14} />
                        </button>
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-primary)', padding: '0 0.35rem' }}>
                          Page {rolePrivilegeDetailPage} of {Math.max(1, Math.ceil(activeDetails.length / rolePrivilegeDetailPageSize))}
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setRolePrivilegeDetailPage(prev => Math.min(Math.ceil(activeDetails.length / rolePrivilegeDetailPageSize), prev + 1))}
                          disabled={rolePrivilegeDetailPage >= Math.ceil(activeDetails.length / rolePrivilegeDetailPageSize)}
                          style={{ padding: '0.2rem 0.6rem', height: '28px' }}
                        >
                          <ChevronRight size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="enterprise-table">
                    <thead>
                      <tr>
                        <th>Role Name</th>
                        <th>Role Code</th>
                        <th style={{ textAlign: 'center', width: '120px' }}>Direct Privileges</th>
                        <th style={{ textAlign: 'center', width: '120px' }}>Indirect Privileges</th>
                        <th style={{ textAlign: 'center', width: '120px' }}>Total</th>
                        <th style={{ textAlign: 'center', width: '140px' }}>Hierarchy Tree</th>
                      </tr>
                    </thead>
                    <tbody>
                      {hierarchyLoading ? (
                        Array.from({ length: 8 }).map((_, idx) => (
                          <tr key={`rh-skel-${idx}`} className="animate-pulse">
                            <td><div style={{ height: '14px', width: '220px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                            <td><div style={{ height: '14px', width: '160px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                            <td style={{ textAlign: 'center' }}><div style={{ height: '18px', width: '40px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px', margin: '0 auto' }}></div></td>
                            <td style={{ textAlign: 'center' }}><div style={{ height: '18px', width: '40px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px', margin: '0 auto' }}></div></td>
                            <td style={{ textAlign: 'center' }}><div style={{ height: '18px', width: '40px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px', margin: '0 auto' }}></div></td>
                            <td style={{ textAlign: 'center' }}><div style={{ height: '24px', width: '80px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '6px', margin: '0 auto' }}></div></td>
                          </tr>
                        ))
                      ) : hierarchyIntegrationNotice ? (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: '3rem 1rem' }}>
                            <div style={{ maxWidth: '500px', margin: '0 auto' }}>
                              <AlertCircle size={28} style={{ color: 'var(--accent-gold)', marginBottom: '0.5rem' }} />
                              <div style={{ fontWeight: 600, fontSize: '0.92rem', marginBottom: '0.25rem' }}>Hierarchy Tree Information</div>
                              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{hierarchyIntegrationNotice}</div>
                            </div>
                          </td>
                        </tr>
                      ) : paginatedSlice.length === 0 ? (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-secondary)' }}>
                            No roles found matching the search criteria.
                          </td>
                        </tr>
                      ) : (
                        paginatedSlice.map((item: any) => (
                          <tr
                            key={item.roleCode}
                            onClick={() => loadPrivilegeDetail(item.roleCode, item.roleName)}
                            style={{ cursor: 'pointer' }}
                            title="Click to view Role Privilege Detail"
                          >
                            <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                                <Shield size={13} style={{ flexShrink: 0, color: 'var(--accent-blue)' }} />
                                {item.roleName}
                              </span>
                            </td>
                            <td>
                              <code style={{ fontSize: '0.8rem', color: 'var(--accent-blue)', fontWeight: 600 }}>
                                {item.roleCode}
                              </code>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <span className="badge badge-primary" style={{ fontSize: '0.74rem', fontWeight: 600, minWidth: '32px', display: 'inline-block' }}>
                                {item.directCount}
                              </span>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <span className="badge badge-purple" style={{ fontSize: '0.74rem', fontWeight: 600, minWidth: '32px', display: 'inline-block' }}>
                                {item.indirectCount}
                              </span>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <span className="badge badge-neutral" style={{ fontSize: '0.74rem', fontWeight: 700, minWidth: '32px', display: 'inline-block' }}>
                                {item.totalCount}
                              </span>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenTreeModal(item.roleCode || item.roleName);
                                }}
                                className="btn btn-secondary"
                                style={{ padding: '0.25rem 0.65rem', fontSize: '0.74rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                                title="View Role Hierarchy Explorer tree"
                              >
                                <FolderTree size={13} />
                                <span>View Tree</span>
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {/* Table 5: Audit History */}
            {activeReportId === 'AUDIT_HISTORY' && (
              <div style={{ overflowX: 'auto' }}>
                <table className="enterprise-table" style={{ minWidth: '1500px' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '30px' }}></th>
                      <th style={{ minWidth: '120px' }}>Date</th>
                      <th style={{ minWidth: '130px' }}>User</th>
                      <th style={{ minWidth: '140px' }}>User ID</th>
                      <th style={{ minWidth: '130px' }}>Event Type</th>
                      <th style={{ minWidth: '160px' }}>Business Object Type</th>
                      <th style={{ minWidth: '220px' }}>Description</th>
                      <th style={{ minWidth: '140px' }}>Attribute</th>
                      <th style={{ minWidth: '240px' }}>Old Value</th>
                      <th style={{ minWidth: '240px' }}>New Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLoading ? (
                      Array.from({ length: 8 }).map((_, idx) => (
                        <tr key={`aud-skel-${idx}`} className="animate-pulse">
                          <td><div style={{ height: '14px', width: '16px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '100px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '90px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '100px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '18px', width: '70px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '10px' }}></div></td>
                          <td><div style={{ height: '14px', width: '110px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '180px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '90px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '180px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                          <td><div style={{ height: '14px', width: '180px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px' }}></div></td>
                        </tr>
                      ))
                    ) : !auditHasSearched ? (
                      <tr>
                        <td colSpan={10} style={{ textAlign: 'center', padding: '4rem 1.5rem', color: 'var(--text-muted)' }}>
                          <div style={{ maxWidth: '480px', margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                            <div style={{
                              width: '48px',
                              height: '48px',
                              borderRadius: '50%',
                              backgroundColor: 'rgba(37, 99, 235, 0.08)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              marginBottom: '1rem',
                              color: 'var(--accent-blue)'
                            }}>
                              <FileClock size={24} />
                            </div>
                            <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-primary)', marginBottom: '0.35rem' }}>
                              No audit records to display
                            </div>
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                              Select your filters above and click <strong>Run Query</strong> to retrieve Oracle Fusion Audit History records.
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : paginatedSlice.length === 0 ? (
                      <tr>
                        <td colSpan={10} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-secondary)' }}>
                          No audit history records found for the selected criteria.
                        </td>
                      </tr>
                    ) : (
                      paginatedSlice.map((log: any, idx: number) => {
                        const rowId = String(log.id || `aud-${idx}`);
                        const isExpanded = auditExpandedRowIds.has(rowId);
                        const hasAttributes = Array.isArray(log.attributeDetails) && log.attributeDetails.length > 0;
                        const hasChildren = Array.isArray(log.childObjects) && log.childObjects.length > 0;
                        const hasImpersonator = Boolean(log.impersonator);

                        return (
                          <React.Fragment key={rowId}>
                            <tr
                              onClick={() => toggleAuditRowExpansion(rowId)}
                              style={{
                                cursor: 'pointer',
                                backgroundColor: isExpanded ? 'rgba(37, 99, 235, 0.04)' : undefined,
                                transition: 'background-color 0.15s ease'
                              }}
                            >
                              <td style={{ textAlign: 'center', paddingLeft: '0.75rem', paddingRight: '0.25rem', color: 'var(--text-muted)' }}>
                                {isExpanded ? <ChevronDown size={15} style={{ color: 'var(--accent-blue)' }} /> : <ChevronRight size={15} />}
                              </td>
                              <td style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                                {log.date || formatOracleDate(log.timestamp)}
                              </td>
                              <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{log.user || log.username || '—'}</td>
                              <td style={{ fontSize: '0.8rem', color: 'var(--accent-blue)' }}>
                                <code>{log.userId || log.userInternalName || '—'}</code>
                              </td>
                              <td>
                                <span className={`badge ${getEventBadgeClass(log.eventType || log.event || log.action)}`} style={{ fontSize: '0.68rem' }}>
                                  {log.eventType || log.event || log.action || '—'}
                                </span>
                              </td>
                              <td style={{ fontWeight: 500 }}>{log.businessObjectType || log.businessObject || '—'}</td>
                              <td style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', minWidth: '200px', maxWidth: '320px', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.4 }} title={log.description || log.identifier}>
                                {log.description || log.identifier || '—'}
                              </td>
                              <td style={{ fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                                {log.attribute !== null && log.attribute !== undefined ? log.attribute : '—'}
                              </td>
                              <td style={{ fontSize: '0.78rem', color: log.oldValue ? 'var(--accent-red)' : 'var(--text-muted)', fontFamily: log.oldValue ? 'monospace' : 'inherit', minWidth: '220px', maxWidth: '380px', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.4 }} title={log.oldValue ?? ''}>
                                {log.oldValue !== null && log.oldValue !== undefined ? log.oldValue : 'null'}
                              </td>
                              <td style={{ fontSize: '0.78rem', color: log.newValue ? 'var(--accent-green, #10B981)' : 'var(--text-muted)', fontFamily: log.newValue ? 'monospace' : 'inherit', minWidth: '220px', maxWidth: '380px', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.4 }} title={log.newValue ?? ''}>
                                {log.newValue !== null && log.newValue !== undefined ? log.newValue : 'null'}
                              </td>
                            </tr>

                            {isExpanded && (
                              <tr style={{ backgroundColor: 'rgba(37, 99, 235, 0.03)' }}>
                                <td colSpan={10} style={{ padding: '1.25rem 1.75rem', borderBottom: '1px solid var(--border-subtle)' }}>
                                  <div className="animate-fade-in">
                                    <div style={{
                                      display: 'grid',
                                      gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                                      gap: '1rem',
                                      paddingBottom: '1rem',
                                      borderBottom: (hasAttributes || hasChildren || hasImpersonator) ? '1px solid var(--border-subtle)' : 'none',
                                      marginBottom: (hasAttributes || hasChildren || hasImpersonator) ? '1rem' : '0'
                                    }}>
                                      <div>
                                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Event</span>
                                        <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                          {log.event || log.action || 'Audit Event'}
                                        </div>
                                      </div>
                                      <div>
                                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>User</span>
                                        <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                          {log.username || log.user} {log.userInternalName ? `(${log.userInternalName})` : ''}
                                        </div>
                                      </div>
                                      <div>
                                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Timestamp</span>
                                        <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                          {log.timestamp || log.date}
                                        </div>
                                      </div>
                                      <div>
                                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Business Object</span>
                                        <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                          {log.businessObject || log.businessObjectType}
                                        </div>
                                      </div>
                                      <div>
                                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Identifier</span>
                                        <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                          <code>{log.identifier || '—'}</code>
                                        </div>
                                      </div>
                                      {log.qualifiedBusinessObject && (
                                        <div style={{ gridColumn: 'span 2' }}>
                                          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Qualified Business Object</span>
                                          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontFamily: 'monospace', marginTop: '0.15rem', wordBreak: 'break-all' }}>
                                            {log.qualifiedBusinessObject}
                                          </div>
                                        </div>
                                      )}
                                    </div>

                                    {hasImpersonator && (
                                      <div style={{ marginBottom: '1rem', padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.08)', display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                                        <ShieldAlert size={15} style={{ color: 'var(--accent-gold)' }} />
                                        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                                          Impersonator: <code>{log.impersonator}</code>
                                        </span>
                                      </div>
                                    )}

                                    {hasAttributes && (
                                      <div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                                          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                            <Layers size={14} style={{ color: 'var(--accent-blue)' }} />
                                            <span>Changed Attributes ({log.attributeDetails?.length})</span>
                                          </div>
                                          <TableExportControl
                                            filename={`audit_${rowId}_changed_attributes`}
                                            data={log.attributeDetails}
                                            columns={[
                                              { key: 'attribute', label: 'Attribute' },
                                              { key: 'attributeInternalName', label: 'Internal Name' },
                                              { key: 'oldValue', label: 'Old Value' },
                                              { key: 'newValue', label: 'New Value' }
                                            ]}
                                          />
                                        </div>
                                        <div style={{ overflowX: 'auto', borderRadius: '6px', border: '1px solid var(--border-subtle)' }}>
                                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                                            <thead>
                                              <tr style={{ backgroundColor: 'var(--bg-tertiary)', textAlign: 'left', borderBottom: '1px solid var(--border-subtle)' }}>
                                                <th style={{ padding: '0.5rem 0.75rem', fontWeight: 600, color: 'var(--text-secondary)', width: '30%' }}>Attribute</th>
                                                <th style={{ padding: '0.5rem 0.75rem', fontWeight: 600, color: 'var(--text-secondary)', width: '35%' }}>Old Value</th>
                                                <th style={{ padding: '0.5rem 0.75rem', fontWeight: 600, color: 'var(--text-secondary)', width: '35%' }}>New Value</th>
                                              </tr>
                                            </thead>
                                            <tbody>
                                              {log.attributeDetails?.map((attr: any, aIdx: number) => (
                                                <tr key={aIdx} style={{ borderBottom: aIdx < (log.attributeDetails?.length || 0) - 1 ? '1px solid var(--border-subtle)' : 'none' }}>
                                                  <td style={{ padding: '0.5rem 0.75rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                    {attr.attribute}
                                                    {attr.attributeInternalName && attr.attributeInternalName !== attr.attribute && (
                                                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block', fontWeight: 400 }}>
                                                        {attr.attributeInternalName}
                                                      </span>
                                                    )}
                                                  </td>
                                                  <td style={{ padding: '0.5rem 0.75rem', color: attr.oldValue ? 'var(--accent-red)' : 'var(--text-muted)', fontFamily: attr.oldValue ? 'monospace' : 'inherit', fontSize: '0.78rem' }}>
                                                    {attr.oldValue !== undefined && attr.oldValue !== '' ? attr.oldValue : '—'}
                                                  </td>
                                                  <td style={{ padding: '0.5rem 0.75rem', color: attr.newValue ? 'var(--accent-green)' : 'var(--text-muted)', fontFamily: attr.newValue ? 'monospace' : 'inherit', fontSize: '0.78rem' }}>
                                                    {attr.newValue !== undefined && attr.newValue !== '' ? attr.newValue : '—'}
                                                  </td>
                                                </tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    )}

                                    {hasChildren && (
                                      <div style={{ marginTop: '1rem' }}>
                                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '0.4rem' }}>
                                          Child Objects
                                        </div>
                                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', background: 'var(--bg-tertiary)', padding: '0.5rem 0.75rem', borderRadius: '6px' }}>
                                          <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{JSON.stringify(log.childObjects, null, 2)}</pre>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}



          </div>

          {/* -------------------------------------------------------------
            5. PAGINATION & DATASET FOOTER
            ------------------------------------------------------------- */}
          {(activeReportId === 'ROLE_HIERARCHY' && selectedRolePrivilegeCode) || (activeReportId === 'AUDIT_HISTORY' && (!auditHasSearched || auditLogs.length === 0)) ? null : (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Showing {totalRows === 0 ? 0 : (currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, totalRows)} of <strong>{totalRows.toLocaleString()}</strong> applicable records
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.78rem' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Rows per page:</span>
                  <select
                    className="form-select"
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(parseInt(e.target.value, 10));
                      setCurrentPage(1);
                    }}
                    style={{
                      width: '78px',
                      minWidth: '78px',
                      height: '28px',
                      padding: '0.15rem 1.6rem 0.15rem 0.6rem',
                      fontSize: '0.78rem',
                      lineHeight: 1.2,
                      backgroundPosition: 'right 0.45rem center',
                      backgroundSize: '0.75rem',
                      borderRadius: '6px',
                      cursor: 'pointer'
                    }}
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                    disabled={currentPage === 1}
                    style={{ padding: '0.25rem 0.55rem', height: '28px' }}
                  >
                    <ChevronLeft size={14} />
                  </button>

                  <span style={{ fontSize: '0.78rem', color: 'var(--text-primary)', padding: '0 0.35rem' }}>
                    Page {currentPage} of {totalPages}
                  </span>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                    disabled={currentPage === totalPages || totalRows === 0}
                    style={{ padding: '0.25rem 0.55rem', height: '28px' }}
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            </div>
          )}

        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
          <div style={{ textAlign: 'left', marginBottom: '0.25rem' }}>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 700, fontFamily: 'var(--font-header)', color: 'var(--text-primary)', margin: '0 0 0.35rem 0' }}>
              Available Reports Catalog
            </h2>
            <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', margin: 0 }}>
              Select a report suite below or use the selector dropdown above to review live Oracle Fusion data.
            </p>
          </div>

          {REPORT_DOMAIN_ORDER.map((domain) => {
            const domainReports = REPORT_DEFINITIONS.filter(r => REPORT_DOMAIN_LABELS[r.section] === domain);
            return (
              <div key={domain} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
                    {domain}
                  </span>
                  <div style={{ height: '1px', flex: 1, backgroundColor: 'var(--border-color)' }} />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '1.25rem' }}>
                  {domainReports.map((report) => {
                    const ReportIcon = report.icon;
                    return (
                      <div
                        key={report.id}
                        className="glass-panel stat-card"
                        onClick={() => handleSelectReport(report.id)}
                        style={{
                          cursor: 'pointer',
                          padding: '1.5rem',
                          borderRadius: '12px',
                          border: '1px solid var(--border-color)',
                          transition: 'all 0.2s ease',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: '1rem',
                          backgroundColor: 'var(--bg-secondary)'
                        }}
                      >
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.85rem' }}>
                            <div style={{
                              width: '42px',
                              height: '42px',
                              borderRadius: '10px',
                              backgroundColor: 'rgba(37, 99, 235, 0.1)',
                              color: '#2563EB',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center'
                            }}>
                              <ReportIcon size={20} />
                            </div>
                            <span className="badge badge-gold" style={{ fontSize: '0.7rem', fontWeight: 600 }}>
                              {report.badge}
                            </span>
                          </div>

                          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 0.35rem 0', fontFamily: 'var(--font-header)' }}>
                            {REPORT_SELECTOR_NAMES[report.id] || report.title}
                          </h3>
                          <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                            {report.subtitle}
                          </p>
                        </div>

                        <div style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          paddingTop: '0.85rem',
                          borderTop: '1px solid var(--border-color)',
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          color: 'var(--accent-blue)'
                        }}>
                          <span>Generate & View Report</span>
                          <ArrowRight size={15} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* -------------------------------------------------------------
          6. INCIDENT DETAIL SLIDE-OVER DRAWER (PART 6)
          ------------------------------------------------------------- */}
      {selectedIncidentDetail && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.45)',
          backdropFilter: 'blur(3px)',
          zIndex: 1000,
          display: 'flex',
          justifyContent: 'flex-end',
          animation: 'fadeIn 0.2s ease-out'
        }}>
          <div style={{
            width: '100%',
            maxWidth: '560px',
            height: '100%',
            backgroundColor: 'var(--bg-primary)',
            boxShadow: '-4px 0 25px rgba(0,0,0,0.18)',
            display: 'flex',
            flexDirection: 'column',
            animation: 'slideInRight 0.25s ease-out',
            overflowY: 'auto'
          }}>

            {/* Drawer Header */}
            <div style={{
              padding: '1.25rem 1.5rem',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              backgroundColor: 'var(--bg-secondary)'
            }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                  <span className="badge badge-danger" style={{ fontSize: '0.72rem', fontWeight: 700 }}>
                    Incident {String(selectedIncidentDetail.id || '').replace(/^#/, '')}
                  </span>
                  <span className="badge badge-gold" style={{ fontSize: '0.72rem' }}>
                    {selectedIncidentDetail.state || 'IN_INVESTIGATION'}
                  </span>
                </div>
                <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, fontFamily: 'var(--font-header)', color: 'var(--text-primary)' }}>
                  Continuous Monitoring Incident Details
                </h3>
              </div>

              <button
                type="button"
                onClick={() => setSelectedIncidentDetail(null)}
                className="btn btn-secondary"
                style={{ padding: '0.35rem', borderRadius: '50%' }}
              >
                <X size={16} />
              </button>
            </div>

            {/* Drawer Content */}
            <div style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

              {/* Card 1: Control Identification */}
              <div className="glass-panel" style={{ padding: '1.15rem', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--accent-blue)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Scale size={14} />
                  <span>Control Context</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Control ID</span>
                    <strong style={{ fontSize: '0.85rem', color: 'var(--text-primary)' }}>{String(selectedIncidentDetail.controlId || '').replace(/^#/, '')}</strong>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Control Name</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{resolveIncidentControlName(selectedIncidentDetail)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Control Type</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'controlType'))}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Result ID</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'resultId'))}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Status</span>
                    <span className="badge badge-active" style={{ fontSize: '0.68rem' }}>{renderFieldVal(selectedIncidentDetail.status)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>State</span>
                    <span className="badge badge-gold" style={{ fontSize: '0.68rem' }}>{renderFieldVal(selectedIncidentDetail.state)}</span>
                  </div>
                </div>
              </div>

              {/* Card 2: User & Identity Context */}
              <div className="glass-panel" style={{ padding: '1.15rem', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--accent-gold)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <User size={14} />
                  <span>User & Identity Context</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Global User Name</span>
                    <strong style={{ fontSize: '0.85rem', color: 'var(--text-primary)' }}>{renderFieldVal(selectedIncidentDetail.globalUserName)}</strong>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>User ID</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.globalUserId)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>First Name</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.userFirstName)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Last Name</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.userLastName)}</span>
                  </div>
                </div>
              </div>

              {/* Card 3: Security & Access Context */}
              <div className="glass-panel" style={{ padding: '1.15rem', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#F59E0B', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <ShieldCheck size={14} />
                  <span>Security & Access Context</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Role</span>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                      {renderFieldVal(selectedIncidentDetail.role)}
                    </div>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Conflicting Roles</span>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                      {renderFieldVal(selectedIncidentDetail.conflictingRoles)}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Entitlement</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.entitlement)}</span>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Access Point Type</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.accessPointType)}</span>
                    </div>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Access Point Name</span>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                      {renderFieldVal(selectedIncidentDetail.accessPointName)}
                    </div>
                  </div>
                  {selectedIncidentDetail.conflictingAccPointName && (
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Conflicting Access Point</span>
                      <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                        {renderFieldVal(selectedIncidentDetail.conflictingAccPointName)}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Card 4: Incident Information */}
              <div className="glass-panel" style={{ padding: '1.15rem', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--accent-red)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <ShieldAlert size={14} />
                  <span>Violation & Incident Details</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Incident Information</span>
                    <div style={{ backgroundColor: 'var(--bg-secondary)', padding: '0.65rem 0.85rem', borderRadius: '6px', fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600, border: '1px solid var(--border-color)', lineHeight: '1.4' }}>
                      {renderPersonOrInfo(selectedIncidentDetail.incidentInformation)}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem', marginTop: '0.25rem' }}>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Grouping Value</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'groupingValue'))}</span>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Data Source</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'dataSource'))}</span>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Group</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'group'))}</span>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Attachments</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'attachments'))}</span>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Comments</span>
                      <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'comments'))}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Card 5: Audit Lifecycle Dates & Users */}
              <div className="glass-panel" style={{ padding: '1.15rem', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Clock size={14} />
                  <span>Audit Lifecycle</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Created By</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.createdBy)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Created Date</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{formatOracleDate(selectedIncidentDetail.creationDate)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Last Updated By</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.lastUpdatedBy)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Last Update Date</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{formatOracleDate(selectedIncidentDetail.lastUpdateDate)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Closed By</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(selectedIncidentDetail.closedBy)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Closed Date</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{formatOracleDate(selectedIncidentDetail.closedDate)}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Last Run Date</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{formatOracleDate(getIncidentAttr(selectedIncidentDetail, 'lastRunDate'))}</span>
                  </div>
                  <div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block' }}>Investigator</span>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(selectedIncidentDetail, 'investigator'))}</span>
                  </div>
                </div>
              </div>

            </div>

          </div>
        </div>
      )}

      {/* -------------------------------------------------------------
          7. ROLE HIERARCHY TREE MODAL
          ------------------------------------------------------------- */}
      {rhTreeModalOpen && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.6)',
          backdropFilter: 'blur(4px)',
          zIndex: 1100,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1.5rem',
          animation: 'fadeIn 0.2s ease-out'
        }}>
          <div style={{
            width: '100%',
            maxWidth: '920px',
            maxHeight: '90vh',
            backgroundColor: 'var(--bg-primary)',
            borderRadius: '12px',
            border: '1px solid var(--border-color)',
            boxShadow: '0 20px 45px rgba(0,0,0,0.3)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}>
            {/* Modal Header */}
            <div style={{
              padding: '1.1rem 1.4rem',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              backgroundColor: 'var(--bg-secondary)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <div style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(37, 99, 235, 0.1)',
                  color: '#2563EB',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <FolderTree size={18} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, fontFamily: 'var(--font-header)', color: 'var(--text-primary)' }}>
                    Role Hierarchy Explorer
                  </h3>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    Job Role &rarr; Duty Role &rarr; Granted Privileges Tree
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setRhTreeModalOpen(false)}
                  className="btn btn-secondary"
                  style={{ padding: '0.35rem 0.65rem' }}
                  title="Close modal"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.25rem', overflowY: 'auto', flex: 1 }}>
              {renderHierarchyTreeContent(true)}
            </div>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------
          8. ROLE FUNCTIONAL PRIVILEGES MODAL
          ------------------------------------------------------------- */}
      {rhPrivModalOpen && rhSelectedPrivItem && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(4px)',
          zIndex: 1100,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1.5rem',
          animation: 'fadeIn 0.2s ease-out'
        }}>
          <div style={{
            width: '100%',
            maxWidth: '1050px',
            maxHeight: '88vh',
            backgroundColor: 'var(--bg-primary)',
            borderRadius: '12px',
            border: '1px solid var(--border-color)',
            boxShadow: '0 25px 50px rgba(0,0,0,0.35)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}>
            {/* Modal Header */}
            <div style={{
              padding: '1.15rem 1.4rem',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              backgroundColor: 'var(--bg-secondary)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(37, 99, 235, 0.1)',
                  color: 'var(--accent-blue)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <Key size={20} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                      {rhSelectedPrivItem.roleName || rhSelectedPrivItem.childRole}
                    </h3>
                    <code style={{ fontSize: '0.78rem', padding: '2px 8px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px', color: 'var(--accent-blue)' }}>
                      {rhSelectedPrivItem.roleCode}
                    </code>
                    <span className={`badge ${rhSelectedPrivItem.category === 'Job' ? 'badge-primary' : rhSelectedPrivItem.category === 'Duty' ? 'badge-gold' : 'badge-neutral'}`} style={{ fontSize: '0.68rem' }}>
                      {rhSelectedPrivItem.category}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    {rhSelectedPrivItem.parentRole?.startsWith('User:') ? 'Context: ' : 'Parent Duty Role: '}
                    <strong style={{ color: 'var(--text-primary)' }}>{rhSelectedPrivItem.parentRole}</strong>
                    {' '}&bull; Relationship: <span style={{ color: 'var(--text-muted)' }}>{rhSelectedPrivItem.relationshipType}</span>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setRhPrivModalOpen(false)}
                  className="btn btn-secondary"
                  style={{ padding: '0.35rem 0.65rem' }}
                  title="Close modal"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.25rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {/* Direct / Indirect Tabs + Search Bar */}
              {(() => {
                const allPrivs = rhSelectedPrivItem.privileges || [];
                const directCnt = allPrivs.filter((p: any) => String(p.type || '').toUpperCase() === 'DIRECT').length;
                const indirectCnt = allPrivs.filter((p: any) => String(p.type || '').toUpperCase() === 'INDIRECT').length;
                const hasTyped = directCnt > 0 || indirectCnt > 0;
                return hasTyped ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {([
                      { key: 'all', label: `All (${allPrivs.length})` },
                      { key: 'direct', label: `Direct (${directCnt})` },
                      { key: 'indirect', label: `Indirect (${indirectCnt})` },
                    ] as const).map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setRhPrivTab(tab.key)}
                        className={rhPrivTab === tab.key ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{ padding: '0.35rem 0.8rem', fontSize: '0.78rem', fontWeight: 600 }}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                ) : null;
              })()}

              {/* Search and Counts Filter Bar */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', flex: 1, minWidth: '280px', maxWidth: '460px' }}>
                  <Search size={14} style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    type="text"
                    placeholder="Search privileges by name, code, or description..."
                    value={rhPrivSearch}
                    onChange={(e) => setRhPrivSearch(e.target.value)}
                    className="form-control"
                    style={{ paddingLeft: '2.2rem', fontSize: '0.82rem', width: '100%' }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                    Showing <strong style={{ color: 'var(--text-primary)' }}>{filteredRolePrivileges.length}</strong> of{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>{(rhSelectedPrivItem.privileges || []).length}</strong> granted privileges
                  </div>
                  <EnterpriseExportControl
                    filename={`privileges_${(rhSelectedPrivItem.roleCode || 'role').replace(/[^a-zA-Z0-9_]/g, '_')}`}
                    sheetName="Privileges"
                    reportTitle={`Functional Privileges — ${rhSelectedPrivItem.roleName || rhSelectedPrivItem.roleCode}`}
                    dataSource="Oracle Fusion Security Cloud"
                    entityName="Privileges"
                    buttonText="Export Excel"
                    currentPageData={filteredRolePrivileges}
                    filteredCount={filteredRolePrivileges.length}
                    totalCount={(rhSelectedPrivItem.privileges || []).length}
                    appliedFilters={rhPrivSearch ? [{ label: 'Search', value: rhPrivSearch }] : []}
                    availableColumns={[
                      { key: 'name', label: 'Privilege Display Name', defaultSelected: true, getValue: (p: any) => p.name || p.code },
                      { key: 'code', label: 'Privilege Code', defaultSelected: true },
                      { key: 'description', label: 'Privilege Description', defaultSelected: true, getValue: (p: any) => p.description || '' }
                    ]}
                    onFetchScopeData={async (scope) => {
                      if (scope === 'PAGE') return filteredRolePrivileges;
                      if (scope === 'FILTERED') return filteredRolePrivileges;
                      return rhSelectedPrivItem.privileges || [];
                    }}
                  />
                </div>
              </div>

              {/* Privileges Table */}
              <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: '8px', backgroundColor: 'var(--bg-primary)' }}>
                <table className="enterprise-table" style={{ margin: 0 }}>
                  <thead>
                    <tr>
                      <th style={{ width: '28%' }}>Privilege Display Name</th>
                      <th style={{ width: '28%' }}>Privilege Code</th>
                      <th style={{ width: '44%' }}>Privilege Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRolePrivileges.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-muted)' }}>
                          {rhPrivSearch ? `No privileges match "${rhPrivSearch}"` : 'No functional privileges found for this role.'}
                        </td>
                      </tr>
                    ) : (
                      filteredRolePrivileges.map((p: any, idx: number) => (
                        <tr key={`priv-${idx}`}>
                          <td style={{ fontWeight: 600, color: 'var(--text-primary)', verticalAlign: 'top' }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem' }}>
                              <Key size={13} style={{ color: 'var(--accent-blue)', marginTop: '3px', flexShrink: 0 }} />
                              <span style={{ fontSize: '0.82rem' }}>{p.name || p.code}</span>
                            </div>
                          </td>
                          <td style={{ verticalAlign: 'top' }}>
                            <code style={{ fontSize: '0.76rem', color: 'var(--accent-purple)', wordBreak: 'break-all' }}>
                              {p.code}
                            </code>
                          </td>
                          <td style={{ verticalAlign: 'top', fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                            {p.description ? (
                              <span>{p.description}</span>
                            ) : (
                              <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
                                Operational privilege granted directly through role assignment.
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Footer */}
            <div style={{
              padding: '0.85rem 1.4rem',
              borderTop: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              backgroundColor: 'var(--bg-secondary)'
            }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setRhPrivModalOpen(false)}
                style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem' }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
