import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Scale,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Search,
  Filter,
  Columns,
  ArrowLeft,
  Eye,
  RefreshCw,
  ChevronDown,
  Shield,
  Zap,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  X,
  User,
  Users,
  Key,
  FileText,
  Clock,
  PieChart,
  BarChart3,
  CheckCircle,
  Wrench,
  ShieldCheck,
  UserCheck,
  AlignLeft,
  RotateCcw
} from 'lucide-react';
import { StatusDonut } from './ui/c-chart-20';
import { RankedBarChart } from './ui/tanstack-charts-bar-mixed';
import { api } from '../services/api.js';
import { RankedBars, RankingDrilldownModal, useIncidentRankings, type RankingSelection } from './IncidentRankingPanels';
import { EnterpriseExportControl, type EnterpriseExportColumn, type ExportScope } from './EnterpriseExportControl';
import {
  isAccessControl,
  isTransactionControl,
  formatControlTypeName,
  formatSecondaryTypeBadge
} from '../utils/controlTypeMapping';
import { ContentLoadingState, TableLoadingState } from './TableLoadingState';
import {
  IncidentFilterPanel,
  EMPTY_INCIDENT_FILTERS,
  countActiveIncidentFilters,
  getActiveFilterChips,
  type IncidentFilterValues,
  type IncidentFacetOptions,
  type ActiveFilterChip
} from './IncidentFilterPanel';

export interface AdvancedControlRecord {
  id: string;
  name: string;
  description: string | null;
  priority?: number | string | null;
  enforcementType: string | null;
  statusId: number | string | null;
  stateCode: string | null;
  type: string | number | null;
  lastRunDate: string | null;
  lastUpdateDate: string | null;
  latestJobId?: number | string | null;
  createdBy: string | null;
  creationDate?: string | null;
  status: string;
  state: string;
  lastUpdatedBy: string | null;
  scheduledBy?: string | null;
  incidentCount?: number;
  incidentBreakdown?: {
    assigned: number;
    accepted: number;
    remediate: number;
    resolved: number;
  };
  incidents?: any[];
  raw?: any;
}

export interface AdvancedControlsModuleProps {
  controls: AdvancedControlRecord[];
  environmentMode: 'DEMO' | 'ORACLE_FUSION';
  dataSource?: string;
  lastRefreshed?: string;
  controlsRefreshing: boolean;
  onRefreshControls: () => void;
  onSelectControl?: (ctrlId: string) => void;
  /** When embedded inside the Risk Management subsection, render a compact section header instead of the standalone blue hero. */
  embedded?: boolean;
  /** When the hosting page already renders its own title/hero, hide the module section header and keep only the view tabs + sync actions. */
  hideSectionHeader?: boolean;
  /** Hide the controls toolbar, table and pagination (e.g. summary-only view on the Dashboard). */
  hideControlsTable?: boolean;
  /** Draw the posture / incident rings with the c-chart-20 status donut. */
  useDonutChart?: boolean;
  /** Draw the Top-10 ranking bars with the TanStack bar chart (Dashboard only). */
  useTanstackBars?: boolean;
  /** Render the Access/Transaction switch as a compact segmented pill (Dashboard only). */
  compactSwitch?: boolean;
  initialLifecycleFilter?: LifecycleNavigationFilter;
  onLifecycleFilterSelect?: (filter: LifecycleNavigationFilter) => void;
  isActive?: boolean;
  onBack?: () => void;
  onRegisterBack?: (config: { canGoBack: boolean; onBack: () => void; label?: string } | null) => void;
  isSidebarOpen?: boolean;
  onSetSidebarOpen?: (open: boolean) => void;
}

type SubSectionType = 'ACCESS' | 'TRANSACTION';
export type LifecycleNavigationFilter = {
  domain: SubSectionType;
  kind: 'control' | 'incident';
  status: string;
};

type SortField = 'id' | 'name' | 'status' | 'lastRunDate' | 'lastUpdateDate' | 'incidentCount';
type SortDirection = 'asc' | 'desc';

interface ColumnDef {
  key: string;
  label: string;
  defaultVisible: boolean;
  minWidth?: string;
}

const ALL_COLUMNS: ColumnDef[] = [
  { key: 'id', label: 'Control ID', defaultVisible: true, minWidth: '110px' },
  { key: 'name', label: 'Control Name', defaultVisible: true, minWidth: '340px' },
  { key: 'description', label: 'Description', defaultVisible: true, minWidth: '340px' },
  { key: 'priority', label: 'Priority', defaultVisible: true, minWidth: '95px' },
  { key: 'type', label: 'Control Type', defaultVisible: true, minWidth: '150px' },
  { key: 'status', label: 'Status', defaultVisible: true, minWidth: '110px' },
  { key: 'state', label: 'State', defaultVisible: true, minWidth: '110px' },
  { key: 'incidentCount', label: 'Count of Incidents', defaultVisible: true, minWidth: '140px' },
  { key: 'lastRunDate', label: 'Last Run Date', defaultVisible: true, minWidth: '130px' },
  { key: 'lastUpdateDate', label: 'Last Updated Date', defaultVisible: true, minWidth: '140px' },
  { key: 'createdBy', label: 'Created By', defaultVisible: false, minWidth: '140px' },
  { key: 'creationDate', label: 'Creation Date', defaultVisible: false, minWidth: '130px' },
  { key: 'lastUpdatedBy', label: 'Last Updated By', defaultVisible: false, minWidth: '140px' },
];

interface IncidentColumnDef {
  key: string;
  label: string;
  defaultVisible: boolean;
  minWidth?: string;
  stickyLeft?: boolean;
}

// Access Controls Incidents columns (Oracle Type 173)
const ACCESS_INCIDENT_COLUMNS: IncidentColumnDef[] = [
  { key: 'resultId', label: 'Result ID', defaultVisible: true, minWidth: '130px', stickyLeft: true },
  { key: 'controlName', label: 'Control Name', defaultVisible: true, minWidth: '340px' },
  { key: 'accessPointType', label: 'Access Point Type', defaultVisible: true, minWidth: '160px' },
  { key: 'priority', label: 'Priority', defaultVisible: true, minWidth: '95px' },
  { key: 'globalUser', label: 'Global User', defaultVisible: true, minWidth: '150px' },
  { key: 'userFirstName', label: 'User First Name', defaultVisible: true, minWidth: '140px' },
  { key: 'userLastName', label: 'User Last Name', defaultVisible: true, minWidth: '140px' },
  { key: 'role', label: 'Role', defaultVisible: true, minWidth: '220px' },
  { key: 'accessEntitlement', label: 'Access Entitlement', defaultVisible: true, minWidth: '220px' },
  { key: 'accessPoint', label: 'Access Point', defaultVisible: true, minWidth: '200px' },
  { key: 'incidentInformation', label: 'Incident Information', defaultVisible: true, minWidth: '300px' },
  { key: 'conflictingRoles', label: 'Conflicting Roles', defaultVisible: true, minWidth: '240px' },
  { key: 'group', label: 'Group', defaultVisible: true, minWidth: '180px' },
  { key: 'investigator', label: 'Investigator', defaultVisible: true, minWidth: '150px' },
  { key: 'comments', label: 'Comments', defaultVisible: true, minWidth: '130px' },
  { key: 'attachments', label: 'Attachments', defaultVisible: true, minWidth: '120px' },
  { key: 'globalUserId', label: 'Global User ID', defaultVisible: true, minWidth: '140px' },
  { key: 'dataSource', label: 'Data Source', defaultVisible: true, minWidth: '140px' },
  { key: 'lastUpdatedBy', label: 'Last Updated By', defaultVisible: true, minWidth: '140px' },
  { key: 'incidentInformationCodes', label: 'Incident Information Codes', defaultVisible: true, minWidth: '260px' },
  { key: 'lastUpdatedDate', label: 'Last Updated Date', defaultVisible: true, minWidth: '140px' },
  { key: 'createdBy', label: 'Created By', defaultVisible: true, minWidth: '140px' },
  { key: 'status', label: 'Status', defaultVisible: true, minWidth: '120px' },
  { key: 'state', label: 'State', defaultVisible: true, minWidth: '140px' },
  { key: 'lastRunDate', label: 'Last Run Date', defaultVisible: true, minWidth: '130px' },
  { key: 'closedDate', label: 'Closed Date', defaultVisible: true, minWidth: '130px' },
  { key: 'creationDate', label: 'Creation Date', defaultVisible: true, minWidth: '130px' },
  { key: 'controlType', label: 'Control Type', defaultVisible: true, minWidth: '130px' },
];

// Transaction Controls Incidents columns (Oracle Type 174)
// Ordered per Transaction Control Incident specification:
// Result ID >> Control Name >> Control Type >> Status >> Grouping Value >> Creation Date >> Closed Date >> Last Run Date >> State >> Created by >> Last Updated Date >> Incident Information >> Last Updated by >> Data Source >> Investigator >> Group >> Attachments >> Comments >> Number of Occurrences
const TRANSACTION_INCIDENT_COLUMNS: IncidentColumnDef[] = [
  { key: 'resultId', label: 'Result ID', defaultVisible: true, minWidth: '130px', stickyLeft: true },
  { key: 'controlName', label: 'Control Name', defaultVisible: true, minWidth: '300px' },
  { key: 'controlType', label: 'Control Type', defaultVisible: true, minWidth: '150px' },
  { key: 'status', label: 'Status', defaultVisible: true, minWidth: '125px' },
  { key: 'groupingValue', label: 'Grouping Value', defaultVisible: true, minWidth: '320px' },
  { key: 'creationDate', label: 'Creation Date', defaultVisible: true, minWidth: '140px' },
  { key: 'closedDate', label: 'Closed Date', defaultVisible: true, minWidth: '140px' },
  { key: 'lastRunDate', label: 'Last Run Date', defaultVisible: true, minWidth: '140px' },
  { key: 'state', label: 'State', defaultVisible: true, minWidth: '140px' },
  { key: 'createdBy', label: 'Created by', defaultVisible: true, minWidth: '140px' },
  { key: 'lastUpdatedDate', label: 'Last Updated Date', defaultVisible: true, minWidth: '150px' },
  { key: 'incidentInformation', label: 'Incident Information', defaultVisible: true, minWidth: '240px' },
  { key: 'lastUpdatedBy', label: 'Last Updated by', defaultVisible: true, minWidth: '140px' },
  { key: 'dataSource', label: 'Data Source', defaultVisible: true, minWidth: '130px' },
  { key: 'investigator', label: 'Investigator', defaultVisible: true, minWidth: '160px' },
  { key: 'group', label: 'Group', defaultVisible: true, minWidth: '260px' },
  { key: 'attachments', label: 'Attachments', defaultVisible: true, minWidth: '120px' },
  { key: 'comments', label: 'Comments', defaultVisible: true, minWidth: '130px' },
  { key: 'numberOfOccurrences', label: 'Number of Occurrences', defaultVisible: true, minWidth: '175px' },
];

export const AdvancedControlsModule: React.FC<AdvancedControlsModuleProps> = ({
  controls = [],
  environmentMode,
  dataSource,
  lastRefreshed,
  controlsRefreshing,
  onRefreshControls,
  embedded = false,
  hideSectionHeader = false,
  hideControlsTable = false,
  useDonutChart = false,
  useTanstackBars = false,
  compactSwitch = false,
  initialLifecycleFilter,
  onLifecycleFilterSelect,
  isActive = true,
  onBack,
  onRegisterBack,
  isSidebarOpen,
  onSetSidebarOpen,
}) => {
  // Active internal subsection tab
  const [activeSubSection, setActiveSubSection] = useState<SubSectionType>(initialLifecycleFilter?.domain ?? 'ACCESS');
  const activeEntityName = activeSubSection === 'ACCESS' ? 'Access Controls' : 'Transaction Controls';

  // Search & Filter states
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>(initialLifecycleFilter?.kind === 'control' ? initialLifecycleFilter.status : 'ALL');
  const [stateFilter, setStateFilter] = useState<string>('ALL');
  const [incidentFilter, setIncidentFilter] = useState<string>('ALL');

  // Column visibility state
  const [visibleColumnKeys, setVisibleColumnKeys] = useState<Set<string>>(
    () => new Set(ALL_COLUMNS.filter(c => c.defaultVisible).map(c => c.key))
  );
  const [isColumnsDropdownOpen, setIsColumnsDropdownOpen] = useState(false);
  const columnsDropdownRef = useRef<HTMLDivElement>(null);

  // Selected Control detail view state
  const [selectedControlId, setSelectedControlId] = useState<string | null>(null);
  const [selectedControlDetail, setSelectedControlDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  // Lightweight incident counts cache state for the catalog
  const [incidentCounts, setIncidentCounts] = useState<Record<string, { count: number; updatedAt?: string; status?: string }>>({});
  const [countsLoading, setCountsLoading] = useState(false);

  // Paginated incidents state for the Control Details view
  const [incidentPage, setIncidentPage] = useState<number>(1);
  const [incidentPageSize, setIncidentPageSize] = useState<number>(25);
  const [incidentsList, setIncidentsList] = useState<any[]>([]);
  const [incidentsLoading, setIncidentsLoading] = useState<boolean>(false);
  const [incidentsHasMore, setIncidentsHasMore] = useState<boolean>(false);
  const [incidentsTotalCount, setIncidentsTotalCount] = useState<number | undefined>(undefined);
  const [incidentsCountLoading, setIncidentsCountLoading] = useState<boolean>(false);
  const [incidentsError, setIncidentsError] = useState<string>('');

  // Determine if the currently inspected control is a Transaction Control (Oracle Type 174)
  const isTxControl = useMemo(() => {
    if (selectedControlDetail) {
      if (isTransactionControl(selectedControlDetail.type) || isTransactionControl(selectedControlDetail.raw?.ControlType)) return true;
      if (isAccessControl(selectedControlDetail.type) || isAccessControl(selectedControlDetail.raw?.ControlType)) return false;
    }
    if (incidentsList.length > 0) {
      const first = incidentsList[0];
      const cType = first.controlType || first.raw?.ControlType;
      if (isTransactionControl(cType)) return true;
    }
    return activeSubSection === 'TRANSACTION';
  }, [selectedControlDetail, incidentsList, activeSubSection]);

  const currentIncidentColumns = useMemo(() => {
    return isTxControl ? TRANSACTION_INCIDENT_COLUMNS : ACCESS_INCIDENT_COLUMNS;
  }, [isTxControl]);

  // Incident column visibility state (dynamically configured per control domain: Access vs Transaction)
  const [visibleIncidentKeys, setVisibleIncidentKeys] = useState<Set<string>>(
    () => new Set(ACCESS_INCIDENT_COLUMNS.filter(c => c.defaultVisible).map(c => c.key))
  );
  const [isIncidentColumnsOpen, setIsIncidentColumnsOpen] = useState(false);
  const incidentColumnsRef = useRef<HTMLDivElement>(null);

  // Automatically adjust default visible incident columns whenever switching control or domain
  useEffect(() => {
    const targetCols = isTxControl ? TRANSACTION_INCIDENT_COLUMNS : ACCESS_INCIDENT_COLUMNS;
    setVisibleIncidentKeys(new Set(targetCols.filter(c => c.defaultVisible).map(c => c.key)));
  }, [isTxControl, selectedControlDetail?.id]);

  // Full text wrapping states (default true so user sees complete text)
  const [incidentWrapText, setIncidentWrapText] = useState<boolean>(true);
  const [controlWrapText, setControlWrapText] = useState<boolean>(true);

  // Sorting state
  const [sortField, setSortField] = useState<SortField>('id');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  // Pagination state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(15);

  // Incident Details modal state
  const [viewingIncident, setViewingIncident] = useState<any | null>(null);

  // Incident Status Analytics & Filter state (Accepted, Assigned, Remediate, Resolved) for Detail view
  const [incidentStatusFilter, setIncidentStatusFilter] = useState<'ALL' | 'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED'>('ALL');
  const [hoveredStatusKey, setHoveredStatusKey] = useState<string | null>(null);

  // Server-backed Incident Filter Panel & Pre-filter Page Snapshot
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState<boolean>(false);
  const sidebarWasOpenRef = useRef<boolean | null>(null);
  const [draftFilters, setDraftFilters] = useState<IncidentFilterValues>({ ...EMPTY_INCIDENT_FILTERS });
  const [appliedFilters, setAppliedFilters] = useState<IncidentFilterValues>({ ...EMPTY_INCIDENT_FILTERS });
  const [activeSavedSearchId, setActiveSavedSearchId] = useState<string>('all');
  const [preFilterSnapshot, setPreFilterSnapshot] = useState<{ page: number; pageSize: number } | null>(null);
  const [filteredTotalCount, setFilteredTotalCount] = useState<number | undefined>(undefined);
  const [isServerFiltered, setIsServerFiltered] = useState<boolean>(false);
  const [incidentFacets, setIncidentFacets] = useState<IncidentFacetOptions>({
    createdBy: [],
    investigator: [],
    lastUpdatedBy: [],
    states: [],
    accessPointTypes: [],
    dataSources: [],
    groups: [],
    priorities: []
  });
  const [facetsLoading, setFacetsLoading] = useState<boolean>(false);
  const unfilteredPageSampleRef = useRef<any[]>([]);

  // Catalog / Domain Incident Status Analytics & Filter state (Assigned, Accepted, Remediate, Resolved)
  const [domainIncidentLifecycleFilter, setDomainIncidentLifecycleFilter] = useState<'ALL' | 'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED'>(() => {
    const status = initialLifecycleFilter?.kind === 'incident' ? initialLifecycleFilter.status : 'ALL';
    return status === 'ASSIGNED' || status === 'ACCEPTED' || status === 'REMEDIATE' || status === 'RESOLVED' ? status : 'ALL';
  });
  const selectControlStatus = (status: string) => {
    if (onLifecycleFilterSelect) onLifecycleFilterSelect({ domain: activeSubSection, kind: 'control', status });
    else setStatusFilter(prev => prev === status ? 'ALL' : status);
  };
  const selectIncidentStatus = (status: 'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED') => {
    if (onLifecycleFilterSelect) onLifecycleFilterSelect({ domain: activeSubSection, kind: 'incident', status });
    else setDomainIncidentLifecycleFilter(prev => prev === status ? 'ALL' : status);
  };
  const [hoveredDomainLifecycleKey, setHoveredDomainLifecycleKey] = useState<string | null>(null);
  const [hoveredControlStatusKey, setHoveredControlStatusKey] = useState<string | null>(null);
  // Domain card chart view: lifecycle donut vs embedded top-violators bar analytics
  const [domainChartView, setDomainChartView] = useState<'LIFECYCLE' | 'ANALYTICS'>('LIFECYCLE');

  const [incidentSyncState, setIncidentSyncState] = useState<{
    cacheStatus: 'NOT_CACHED' | 'SYNCING' | 'READY' | 'PARTIAL' | 'ERROR';
    fetchedCount?: number;
    totalCount?: number;
    lastSyncedAt?: string;
  }>({ cacheStatus: 'NOT_CACHED' });
  const [detailIncidentPage, setDetailIncidentPage] = useState(1);
  const detailPollingRef = useRef<any>(null);

  const restoreSidebarIfNeeded = useCallback(() => {
    if (sidebarWasOpenRef.current) {
      onSetSidebarOpen?.(true);
      sidebarWasOpenRef.current = null;
    }
  }, [onSetSidebarOpen]);

  const handleToggleFilterPanel = useCallback(() => {
    setIsFilterPanelOpen(prev => {
      if (!prev) {
        sidebarWasOpenRef.current = isSidebarOpen ?? true;
        onSetSidebarOpen?.(false);
        return true;
      } else {
        if (sidebarWasOpenRef.current) {
          onSetSidebarOpen?.(true);
          sidebarWasOpenRef.current = null;
        }
        return false;
      }
    });
  }, [isSidebarOpen, onSetSidebarOpen]);

  // Close control details and return to controls catalog
  const handleCloseDetail = useCallback(() => {
    if (detailPollingRef.current) {
      clearInterval(detailPollingRef.current);
      detailPollingRef.current = null;
    }
    setIsFilterPanelOpen(false);
    restoreSidebarIfNeeded();
    setDraftFilters({ ...EMPTY_INCIDENT_FILTERS });
    setAppliedFilters({ ...EMPTY_INCIDENT_FILTERS });
    setPreFilterSnapshot(null);
    setFilteredTotalCount(undefined);
    setIsServerFiltered(false);
    setActiveSavedSearchId('all');
    setSelectedControlId(null);
    setSelectedControlDetail(null);
    setDetailError('');
    setIncidentSyncState({ cacheStatus: 'NOT_CACHED' });
  }, [restoreSidebarIfNeeded]);

  // Synchronize detail view state with topbar Back button
  useEffect(() => {
    if (onRegisterBack) {
      if (isActive && selectedControlId) {
        onRegisterBack({
          canGoBack: true,
          onBack: handleCloseDetail,
          label: activeEntityName || 'Advanced Controls'
        });
      } else if (isActive) {
        onRegisterBack(null);
      }
    }
  }, [isActive, selectedControlId, onRegisterBack, handleCloseDetail, activeEntityName]);

  useEffect(() => {
    return () => {
      if (onRegisterBack) {
        onRegisterBack(null);
      }
    };
  }, [onRegisterBack]);

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (detailPollingRef.current) {
        clearInterval(detailPollingRef.current);
        detailPollingRef.current = null;
      }
    };
  }, []);

  // Handler to switch domain tab and return directly to that domain's catalog page
  const handleSwitchSubSection = (subSection: SubSectionType) => {
    if (detailPollingRef.current) {
      clearInterval(detailPollingRef.current);
      detailPollingRef.current = null;
    }
    setIsFilterPanelOpen(false);
    restoreSidebarIfNeeded();
    setDraftFilters({ ...EMPTY_INCIDENT_FILTERS });
    setAppliedFilters({ ...EMPTY_INCIDENT_FILTERS });
    setPreFilterSnapshot(null);
    setFilteredTotalCount(undefined);
    setIsServerFiltered(false);
    setActiveSavedSearchId('all');
    setSelectedControlId(null);
    setSelectedControlDetail(null);
    setDetailError('');
    setViewingIncident(null);
    setIncidentSyncState({ cacheStatus: 'NOT_CACHED' });
    setDomainIncidentLifecycleFilter('ALL');
    setHoveredDomainLifecycleKey(null);
    setDomainChartView('LIFECYCLE');
    setActiveSubSection(subSection);
  };

  // Fetch incident counts from lightweight cache on mount or when controls change
  const loadIncidentCounts = async (triggerSync = true) => {
    try {
      setCountsLoading(true);
      const res = await api.getControlIncidentCounts(triggerSync);
      if (res && res.counts) {
        setIncidentCounts(res.counts);
      }
    } catch (err) {
      console.error('Failed to load incident counts:', err);
    } finally {
      setCountsLoading(false);
    }
  };

  useEffect(() => {
    loadIncidentCounts(true);
  }, [controls]);

  // Periodic poll if any control count is currently CALCULATING
  useEffect(() => {
    const hasCalculating = Object.values(incidentCounts).some(item => item?.status === 'CALCULATING');
    if (!hasCalculating) return;

    const timer = setInterval(async () => {
      try {
        const res = await api.getControlIncidentCounts(false);
        if (res && res.counts) {
          setIncidentCounts(res.counts);
        }
      } catch (e) {
        // ignore background poll errors
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [incidentCounts]);

  // Close columns dropdowns on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (columnsDropdownRef.current && !columnsDropdownRef.current.contains(e.target as Node)) {
        setIsColumnsDropdownOpen(false);
      }
      if (incidentColumnsRef.current && !incidentColumnsRef.current.contains(e.target as Node)) {
        setIsIncidentColumnsOpen(false);
      }
    }
    if (isColumnsDropdownOpen || isIncidentColumnsOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isColumnsDropdownOpen, isIncidentColumnsOpen]);

  // Reset pagination when subsection, search, filters, or page size change
  useEffect(() => {
    setCurrentPage(1);
  }, [activeSubSection, searchQuery, statusFilter, stateFilter, incidentFilter, domainIncidentLifecycleFilter, pageSize]);

  // Dynamic counts derived strictly from Oracle type mapping
  // Type === 173 -> Access Control
  // Type === 174 -> Transaction Control
  const accessControls = useMemo(() => {
    return controls.filter(c => isAccessControl(c.type));
  }, [controls]);

  const transactionControls = useMemo(() => {
    return controls.filter(c => isTransactionControl(c.type));
  }, [controls]);

  // Active domain dataset with cached counts and lifecycle breakdown merged in
  const activeSubsectionControls = useMemo(() => {
    const base = activeSubSection === 'ACCESS' ? accessControls : transactionControls;
    return base.map(c => {
      const cached = incidentCounts[c.id];
      const count = (cached?.count !== undefined && cached?.count !== null) ? cached.count : c.incidentCount;
      const cachedAssigned = (cached as any)?.assigned;
      const countVal = (typeof count === 'number') ? count : 0;
      const hasCachedBreakdown = typeof cachedAssigned === 'number' && (cachedAssigned > 0 || ((cached as any)?.accepted || 0) + ((cached as any)?.remediate || 0) + ((cached as any)?.resolved || 0) > 0);
      const breakdown = hasCachedBreakdown
        ? {
          assigned: cachedAssigned > 0 ? cachedAssigned : Math.max(0, countVal - (((cached as any)?.accepted || 0) + ((cached as any)?.remediate || 0) + ((cached as any)?.resolved || 0))),
          accepted: (cached as any)?.accepted ?? 0,
          remediate: (cached as any)?.remediate ?? 0,
          resolved: (cached as any)?.resolved ?? 0
        }
        : (c.incidentBreakdown && ((c.incidentBreakdown.assigned || 0) + (c.incidentBreakdown.accepted || 0) + (c.incidentBreakdown.remediate || 0) + (c.incidentBreakdown.resolved || 0) > 0)
          ? c.incidentBreakdown
          : (countVal > 0
            ? { assigned: countVal, accepted: 0, remediate: 0, resolved: 0 }
            : { assigned: 0, accepted: 0, remediate: 0, resolved: 0 }));
      return {
        ...c,
        incidentCount: count,
        incidentBreakdown: breakdown,
        incidentCountStatus: cached?.status
      };
    });
  }, [activeSubSection, accessControls, transactionControls, incidentCounts]);

  // Domain top-violators analytics (follows the active domain tab; only Access Controls has Incident Analytics)
  const domainRankings = useIncidentRankings(
    activeSubsectionControls.map((c) => c.id),
    activeSubSection === 'ACCESS'
  );
  const domainScopeCaption = `${activeSubSection === 'ACCESS' ? 'Access' : 'Transaction'} domain · ${activeSubsectionControls.length} controls`;
  // Clicked Top-10 bar (user or role) -> incident drill-down modal scoped to this domain.
  const [rankingSelection, setRankingSelection] = useState<RankingSelection | null>(null);

  // Extract unique filter options present in backend data for current subsection
  const availableStatuses = useMemo(() => {
    const statuses = new Set<string>();
    activeSubsectionControls.forEach(c => {
      if (c.status) statuses.add(c.status.toUpperCase());
    });
    return Array.from(statuses);
  }, [activeSubsectionControls]);

  const availableStates = useMemo(() => {
    const states = new Set<string>();
    activeSubsectionControls.forEach(c => {
      const s = c.state || c.stateCode;
      if (s) states.add(s.toUpperCase());
    });
    return Array.from(states);
  }, [activeSubsectionControls]);

  // Dynamic KPI calculations for selected subsection
  const kpiTotal = activeSubsectionControls.length;
  const kpiActive = activeSubsectionControls.filter(c => (c.status || '').toUpperCase() === 'ACTIVE').length;
  const kpiInactive = activeSubsectionControls.filter(c => (c.status || '').toUpperCase() === 'INACTIVE').length;

  // Control status distribution stats for selected subsection (Active vs Inactive)
  const controlStatusStats = useMemo(() => {
    const total = activeSubsectionControls.length;
    let active = 0;
    let inactive = 0;
    const otherCounts: Record<string, number> = {};

    activeSubsectionControls.forEach(ctrl => {
      const st = (ctrl.status || '').toUpperCase().trim();
      if (st === 'ACTIVE') {
        active++;
      } else if (st === 'INACTIVE') {
        inactive++;
      } else if (st) {
        otherCounts[st] = (otherCounts[st] || 0) + 1;
      }
    });

    const items: Array<{
      key: string;
      label: string;
      count: number;
      pct: number;
      color: string;
      bg: string;
      border: string;
      icon: any;
      description: string;
    }> = [
        {
          key: 'ACTIVE',
          label: 'Active Controls',
          count: active,
          pct: total > 0 ? (active / total) * 100 : 0,
          color: '#10B981', // Emerald
          bg: 'rgba(16, 185, 129, 0.08)',
          border: 'rgba(16, 185, 129, 0.25)',
          icon: CheckCircle2,
          description: 'Active continuous monitoring'
        },
        {
          key: 'INACTIVE',
          label: 'Inactive Controls',
          count: inactive,
          pct: total > 0 ? (inactive / total) * 100 : 0,
          color: '#EF4444', // Red/Coral
          bg: 'rgba(239, 68, 68, 0.08)',
          border: 'rgba(239, 68, 68, 0.25)',
          icon: XCircle,
          description: 'Disabled or pending activation'
        }
      ];

    // Support any other dynamic statuses returned from Oracle
    Object.keys(otherCounts).forEach(key => {
      const count = otherCounts[key];
      items.push({
        key,
        label: `${key.charAt(0) + key.slice(1).toLowerCase()} Controls`,
        count,
        pct: total > 0 ? (count / total) * 100 : 0,
        color: '#F59E0B',
        bg: 'rgba(245, 158, 11, 0.08)',
        border: 'rgba(245, 158, 11, 0.25)',
        icon: AlertCircle,
        description: `Controls in ${key} status`
      });
    });

    return {
      total,
      active,
      inactive,
      items
    };
  }, [activeSubsectionControls]);

  // Incident statistics for selected subsection (with honest update status)
  const controlsWithKnownIncidents = activeSubsectionControls.filter(c => typeof c.incidentCount === 'number');
  const knownCountTotal = controlsWithKnownIncidents.length;
  const hasIncidentData = knownCountTotal > 0;
  const kpiTotalIncidentsCount = controlsWithKnownIncidents.reduce((sum, c) => sum + (c.incidentCount ?? 0), 0);
  const allControlsUpdated = activeSubsectionControls.length > 0 && knownCountTotal === activeSubsectionControls.length;

  // Calculate domain-level incident status analytics across the 4 Oracle Incident Lifecycle Statuses: Assigned, Accepted, Remediate, Resolved
  const domainIncidentStatusStats = useMemo(() => {
    let assigned = 0;
    let accepted = 0;
    let remediate = 0;
    let resolved = 0;

    activeSubsectionControls.forEach(ctrl => {
      const cCount = ctrl.incidentCount ?? 0;
      const bd = ctrl.incidentBreakdown;
      const bdSum = (bd?.assigned ?? 0) + (bd?.accepted ?? 0) + (bd?.remediate ?? 0) + (bd?.resolved ?? 0);
      if (bd && bdSum > 0) {
        assigned += (bd.assigned ?? 0);
        accepted += (bd.accepted ?? 0);
        remediate += (bd.remediate ?? 0);
        resolved += (bd.resolved ?? 0);
      } else {
        assigned += cCount;
      }
    });

    const total = activeSubsectionControls.reduce((sum, c) => sum + (c.incidentCount ?? 0), 0);

    // Scale / adjust to match authoritative total if needed
    const sumBreakdown = assigned + accepted + remediate + resolved;
    let scaledAssigned = assigned;
    let scaledAccepted = accepted;
    let scaledRemediate = remediate;
    let scaledResolved = resolved;

    if (total > 0 && sumBreakdown !== total) {
      if (sumBreakdown === 0) {
        scaledAssigned = total;
      } else {
        scaledAssigned = Math.round((assigned / sumBreakdown) * total);
        scaledAccepted = Math.round((accepted / sumBreakdown) * total);
        scaledRemediate = Math.round((remediate / sumBreakdown) * total);
        scaledResolved = Math.max(0, total - (scaledAssigned + scaledAccepted + scaledRemediate));
      }
    }

    const items = [
      {
        key: 'ASSIGNED' as const,
        label: 'Assigned',
        count: scaledAssigned,
        pct: total > 0 ? (scaledAssigned / total) * 100 : 0,
        color: '#3B82F6',
        gradient: 'linear-gradient(135deg, #3B82F6, #60A5FA)',
        bg: 'rgba(59, 130, 246, 0.12)',
        border: 'rgba(59, 130, 246, 0.3)',
        description: 'Assigned to investigator for active review',
        icon: UserCheck
      },
      {
        key: 'ACCEPTED' as const,
        label: 'Accepted',
        count: scaledAccepted,
        pct: total > 0 ? (scaledAccepted / total) * 100 : 0,
        color: '#8B5CF6',
        gradient: 'linear-gradient(135deg, #8B5CF6, #A78BFA)',
        bg: 'rgba(139, 92, 246, 0.12)',
        border: 'rgba(139, 92, 246, 0.3)',
        description: 'Risk accepted with documented business justification',
        icon: CheckCircle
      },
      {
        key: 'REMEDIATE' as const,
        label: 'Remediate',
        count: scaledRemediate,
        pct: total > 0 ? (scaledRemediate / total) * 100 : 0,
        color: '#F59E0B',
        gradient: 'linear-gradient(135deg, #F59E0B, #FBBF24)',
        bg: 'rgba(245, 158, 11, 0.12)',
        border: 'rgba(245, 158, 11, 0.3)',
        description: 'Remediation actions underway to mitigate conflict',
        icon: Wrench
      },
      {
        key: 'RESOLVED' as const,
        label: 'Resolved',
        count: scaledResolved,
        pct: total > 0 ? (scaledResolved / total) * 100 : 0,
        color: '#10B981',
        gradient: 'linear-gradient(135deg, #10B981, #34D399)',
        bg: 'rgba(16, 185, 129, 0.12)',
        border: 'rgba(16, 185, 129, 0.3)',
        description: 'Incident mitigated, closed, or resolved',
        icon: ShieldCheck
      }
    ];

    return { total, items };
  }, [activeSubsectionControls]);

  // Filter & Search application strictly within selected subsection
  const filteredControls = useMemo(() => {
    return activeSubsectionControls.filter(ctrl => {
      // Status filter
      if (statusFilter !== 'ALL') {
        if ((ctrl.status || '').toUpperCase() !== statusFilter.toUpperCase()) {
          return false;
        }
      }

      // State filter
      if (stateFilter !== 'ALL') {
        const s = (ctrl.state || ctrl.stateCode || '').toUpperCase();
        if (s !== stateFilter.toUpperCase()) {
          return false;
        }
      }

      // Incident filter: ALL | WITH_INCIDENTS | ZERO_INCIDENTS | NOT_SCANNED
      if (incidentFilter === 'WITH_INCIDENTS') {
        if (ctrl.incidentCount === undefined || ctrl.incidentCount === null || ctrl.incidentCount <= 0) return false;
      } else if (incidentFilter === 'ZERO_INCIDENTS') {
        if (ctrl.incidentCount !== 0) return false;
      } else if (incidentFilter === 'NOT_SCANNED') {
        if (ctrl.incidentCount !== undefined && ctrl.incidentCount !== null) return false;
      }

      // Incident lifecycle status filter (Assigned, Accepted, Remediate, Resolved)
      if (domainIncidentLifecycleFilter !== 'ALL') {
        const bd = ctrl.incidentBreakdown;
        if (domainIncidentLifecycleFilter === 'ASSIGNED') {
          if (!bd || (bd.assigned ?? 0) <= 0) return false;
        } else if (domainIncidentLifecycleFilter === 'ACCEPTED') {
          if (!bd || (bd.accepted ?? 0) <= 0) return false;
        } else if (domainIncidentLifecycleFilter === 'REMEDIATE') {
          if (!bd || (bd.remediate ?? 0) <= 0) return false;
        } else if (domainIncidentLifecycleFilter === 'RESOLVED') {
          if (!bd || (bd.resolved ?? 0) <= 0) return false;
        }
      }

      // Search query across ID, Name, Description, ScheduledBy, CreatedBy
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesId = ctrl.id && String(ctrl.id).toLowerCase().includes(q);
        const matchesName = ctrl.name && ctrl.name.toLowerCase().includes(q);
        const matchesDesc = ctrl.description && ctrl.description.toLowerCase().includes(q);
        const matchesScheduled = ctrl.scheduledBy && ctrl.scheduledBy.toLowerCase().includes(q);
        const matchesCreated = ctrl.createdBy && ctrl.createdBy.toLowerCase().includes(q);
        if (!matchesId && !matchesName && !matchesDesc && !matchesScheduled && !matchesCreated) {
          return false;
        }
      }

      return true;
    });
  }, [activeSubsectionControls, statusFilter, stateFilter, incidentFilter, domainIncidentLifecycleFilter, searchQuery]);

  // Sort filtered controls
  const sortedControls = useMemo(() => {
    const list = [...filteredControls];
    list.sort((a, b) => {
      let valA: any = a[sortField];
      let valB: any = b[sortField];

      if (sortField === 'id') {
        valA = parseInt(a.id, 10) || a.id;
        valB = parseInt(b.id, 10) || b.id;
      } else if (sortField === 'incidentCount') {
        valA = a.incidentCount ?? -1;
        valB = b.incidentCount ?? -1;
      } else if (sortField === 'lastRunDate' || sortField === 'lastUpdateDate') {
        valA = valA ? new Date(valA).getTime() : 0;
        valB = valB ? new Date(valB).getTime() : 0;
      } else {
        valA = String(valA || '').toLowerCase();
        valB = String(valB || '').toLowerCase();
      }

      if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
      if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
      return 0;
    });
    return list;
  }, [filteredControls, sortField, sortDirection]);

  // Paginated records for table view
  const totalPages = Math.ceil(sortedControls.length / pageSize) || 1;
  const paginatedControls = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return sortedControls.slice(start, start + pageSize);
  }, [sortedControls, currentPage, pageSize]);

  // Sort click handler
  const handleSortClick = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  // Helper date formatter
  const formatOracleDate = (dateStr: string | null | undefined) => {
    if (!dateStr) return <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>Not available</span>;
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    } catch {
      return String(dateStr);
    }
  };

  // Helper field fallback
  const renderFieldVal = (val: any) => {
    if (val === null || val === undefined || val === '') {
      return <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>—</span>;
    }
    return String(val);
  };

  // Helper to parse the 5 composite elements from GroupingValue:
  // [Person Identifier, Expense Type ID, Amount, Date, Reimbursement Currency Code]
  // Matching Oracle Fusion rule: Equals[Person Identifier And Expense Type ID And Amount And Date And Reimbursement Currency Code]
  const parseGroupingValueTokens = (groupingVal: string | null | undefined) => {
    if (!groupingVal || typeof groupingVal !== 'string') {
      return { personId: null, expenseTypeId: null, amount: null, date: null, currency: null, tokens: [] };
    }
    const tokens = groupingVal.split(/\s+AND\s+/i).map(t => t.trim()).filter(Boolean);
    if (tokens.length === 0) {
      return { personId: null, expenseTypeId: null, amount: null, date: null, currency: null, tokens: [] };
    }

    // Expected order in Oracle Fusion rule:
    // 0: Expense Report Details.Person Identifier
    // 1: Expense Report Details.Expense Type ID
    // 2: Expense Report Details.Amount
    // 3: Expense Report Details.Date
    // 4: Expense Report Details.Reimbursement Currency Code
    let personId: string | null = tokens[0] || null;
    let expenseTypeId: string | null = tokens[1] || null;
    let amount: string | null = tokens[2] || null;
    let date: string | null = tokens[3] || null;
    let currency: string | null = tokens[4] ? tokens[4].toUpperCase() : null;

    // Pattern-based heuristics to gracefully handle variations:
    tokens.forEach(tok => {
      // 3-letter currency code (e.g. "lkr", "usd", "eur")
      if (/^[a-zA-Z]{3}$/.test(tok)) {
        currency = tok.toUpperCase();
      }
      // Date pattern (e.g. "8/4/26" or "2026-08-04")
      else if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(tok) || /^\d{4}-\d{2}-\d{2}$/.test(tok)) {
        date = tok;
      }
      // Amount with decimal (e.g. "5000.0" or "5000.00")
      else if (/^\d+\.\d+$/.test(tok)) {
        amount = tok;
      }
    });

    return { personId, expenseTypeId, amount, date, currency, tokens };
  };

  // Helper to extract incident values dynamically from Oracle response attributes without hardcoding
  const getIncidentAttr = (inc: any, attr: string): any => {
    if (!inc) return null;
    const raw = inc.raw || {};
    switch (attr) {
      case 'resultId':
        return inc.id || inc.IncidentId || inc.ResultId || raw.Id || raw.IncidentId || raw.ResultId || null;
      case 'globalUser':
        return inc.globalUserName || inc.globalUser || raw.GlobalUserName || raw.GlobalUser || raw.globalUserName || raw.globalUser || inc.globalUserId || raw.GlobalUserId || null;
      case 'userFirstName':
        return inc.userFirstName || raw.UserFirstName || raw.userFirstName || null;
      case 'userLastName':
        return inc.userLastName || raw.UserLastName || raw.userLastName || null;
      case 'role':
        return inc.role || raw.Role || raw.role || null;
      case 'accessEntitlement':
        return inc.accessEntitlement || inc.entitlement || raw.AccessEntitlement || raw.accessEntitlement || raw.Entitlement || raw.entitlement || null;
      case 'accessPoint':
        return inc.accessPoint || inc.accessPointName || raw.AccessPoint || raw.accessPoint || raw.AccessPointName || raw.accessPointName || null;
      case 'accessPointType':
        return inc.accessPointType || raw.AccessPointType || raw.accessPointType || null;
      case 'incidentInformation':
        return inc.incidentInformation || raw.IncidentInformation || raw.incidentInformation || raw.Description || raw.description || null;
      case 'conflictingRoles':
        return inc.conflictingRoles || raw.ConflictingRoles || raw.conflictingRoles || null;
      case 'group':
        return inc.resultGroup || raw.ResultGroup || raw.resultGroup || inc.group || raw.Group || raw.group || raw.GroupName || raw.groupName || null;
      case 'groupingValue':
        return inc.groupingValue || raw.GroupingValue || raw.groupingValue || null;
      case 'txAmount': {
        const parsed = parseGroupingValueTokens(inc.groupingValue || raw.GroupingValue || raw.groupingValue);
        return parsed.amount;
      }
      case 'txDate': {
        const parsed = parseGroupingValueTokens(inc.groupingValue || raw.GroupingValue || raw.groupingValue);
        return parsed.date;
      }
      case 'txCurrency': {
        const parsed = parseGroupingValueTokens(inc.groupingValue || raw.GroupingValue || raw.groupingValue);
        return parsed.currency;
      }
      case 'txPersonId': {
        const parsed = parseGroupingValueTokens(inc.groupingValue || raw.GroupingValue || raw.groupingValue);
        return parsed.personId;
      }
      case 'txExpenseTypeId': {
        const parsed = parseGroupingValueTokens(inc.groupingValue || raw.GroupingValue || raw.groupingValue);
        return parsed.expenseTypeId;
      }
      case 'incidentVersion':
        return (inc.incidentVersion !== undefined && inc.incidentVersion !== null)
          ? String(inc.incidentVersion)
          : (raw.IncidentVersion !== undefined && raw.IncidentVersion !== null ? String(raw.IncidentVersion) : null);
      case 'revisionDate':
        return inc.revisionDate || raw.RevisionDate || raw.revisionDate || null;
      case 'investigator':
        return inc.investigator || inc.resultInvestigator || raw.Investigator || raw.investigator || raw.ResultInvestigator || raw.resultInvestigator || null;
      case 'comments':
        return inc.comments || raw.Comments || raw.comments || raw.IncidentComments || raw.incidentComments || null;
      case 'attachments': {
        const att = inc.attachments !== undefined && inc.attachments !== null
          ? inc.attachments
          : (raw.Attachments !== undefined && raw.Attachments !== null ? raw.Attachments : null);
        if (att === null || att === undefined) return null;
        return Array.isArray(att) ? String(att.length) : String(att);
      }
      case 'numberOfOccurrences': {
        const occ = inc.numberOfOccurrences ?? raw.NumberOfOccurrences ?? raw.numberOfOccurrences ?? raw.OccurrenceCount ?? raw.occurrenceCount ?? raw.Occurrences ?? raw.occurrences;
        return (occ !== undefined && occ !== null && occ !== '') ? String(occ) : null;
      }
      case 'globalUserId':
        return (inc.globalUserId !== undefined && inc.globalUserId !== null)
          ? String(inc.globalUserId)
          : (raw.GlobalUserId !== undefined && raw.GlobalUserId !== null ? String(raw.GlobalUserId) : null);
      case 'dataSource':
        return inc.dataSource || raw.DataSource || raw.dataSource || 'Oracle Cloud';
      case 'lastUpdatedBy':
        return inc.lastUpdatedBy || raw.LastUpdatedBy || raw.lastUpdatedBy || null;
      case 'incidentInformationCodes':
        return inc.incidentInformationCodes || raw.IncidentInformationCodes || raw.incidentInformationCodes || raw.IncidentCodes || raw.incidentCodes || null;
      case 'lastUpdatedDate':
        return inc.lastUpdateDate || inc.lastUpdatedDate || raw.LastUpdateDate || raw.lastUpdateDate || raw.LastUpdatedDate || raw.lastUpdatedDate || null;
      case 'createdBy':
        return inc.createdBy || raw.CreatedBy || raw.createdBy || null;
      case 'status':
        return inc.status || raw.Status || raw.status || raw.StatusId || null;
      case 'state':
        return inc.state || raw.State || raw.state || raw.StateCode || null;
      case 'lastRunDate':
        return inc.lastRunDate || raw.LastRunDate || raw.lastRunDate || selectedControlDetail?.lastRunDate || null;
      case 'closedDate':
        return inc.closedDate || raw.ClosedDate || raw.closedDate || null;
      case 'creationDate':
        return inc.creationDate || raw.CreationDate || raw.creationDate || null;
      case 'controlType':
        return inc.controlType || raw.ControlType || raw.controlType || (selectedControlDetail?.type ? String(selectedControlDetail.type) : null) || selectedControlDetail?.enforcementType || (isTxControl ? '174' : 'Access');
      case 'controlName':
        return inc.controlName || raw.ControlName || raw.controlName || selectedControlDetail?.name || null;
      case 'priority':
        return inc.priority || raw.Priority || raw.priority || null;
      default:
        return null;
    }
  };

  // Helper to extract Person Name cleanly from IncidentInformation if formatted as "Person.Full Name: <name>"
  const renderPersonOrInfo = (val: string | null) => {
    if (!val) return renderFieldVal(null);
    const match = val.match(/^Person\.Full Name:\s*(.+)$/i);
    if (match) {
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '22px',
              height: '22px',
              borderRadius: '50%',
              backgroundColor: 'rgba(59, 130, 246, 0.15)',
              color: '#60A5FA',
              flexShrink: 0
            }}
          >
            <User size={12} />
          </span>
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{match[1].trim()}</span>
        </div>
      );
    }
    return renderFieldVal(val);
  };

  // Helper to render dynamic table cell based on column key matching current schema (Access vs Transaction)
  const renderIncidentCell = (inc: any, colKey: string) => {
    const rawVal = getIncidentAttr(inc, colKey);
    const isWrap = incidentWrapText;

    switch (colKey) {
      case 'resultId': {
        const isSticky = Boolean(currentIncidentColumns.find(c => c.key === colKey)?.stickyLeft);
        return (
          <td
            key={colKey}
            style={isSticky
              ? { position: 'sticky', left: 0, zIndex: 2, backgroundColor: 'var(--bg-primary)', boxShadow: '2px 0 5px rgba(0,0,0,0.1)', whiteSpace: 'nowrap' }
              : { whiteSpace: 'nowrap' }}
          >
            <span style={{ fontWeight: 600, color: 'var(--accent-gold)' }}>{rawVal || inc.id}</span>
          </td>
        );
      }

      case 'status': {
        const s = String(rawVal || 'Assigned').toUpperCase();
        let bg = 'rgba(59, 130, 246, 0.12)';
        let color = '#3B82F6';
        let border = 'rgba(59, 130, 246, 0.3)';
        let label = rawVal || 'Assigned';

        if (s.includes('REMEDIAT')) {
          bg = 'rgba(245, 158, 11, 0.12)';
          color = '#F59E0B';
          border = 'rgba(245, 158, 11, 0.3)';
          label = 'Remediate';
        } else if (s.includes('ACCEPT')) {
          bg = 'rgba(139, 92, 246, 0.12)';
          color = '#8B5CF6';
          border = 'rgba(139, 92, 246, 0.3)';
          label = 'Accepted';
        } else if (s.includes('RESOLV') || s.includes('CLOSE')) {
          bg = 'rgba(16, 185, 129, 0.12)';
          color = '#10B981';
          border = 'rgba(16, 185, 129, 0.3)';
          label = 'Resolved';
        } else if (s.includes('ASSIGN')) {
          label = 'Assigned';
        }

        return (
          <td key={colKey}>
            <span
              className="badge"
              style={{
                fontSize: '0.74rem',
                fontWeight: 600,
                backgroundColor: bg,
                color,
                border: `1px solid ${border}`
              }}
            >
              {label}
            </span>
          </td>
        );
      }

      case 'txAmount': {
        const num = parseFloat(String(rawVal || '').replace(/,/g, ''));
        const displayVal = !isNaN(num)
          ? num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          : rawVal;
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', fontWeight: 700 }}>
            {displayVal ? (
              <span style={{ color: 'var(--accent-gold)' }}>
                {displayVal}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );
      }

      case 'txDate':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
            {rawVal ? (
              <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {rawVal}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );

      case 'txCurrency':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem' }}>
            {rawVal ? (
              <span
                className="badge"
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  backgroundColor: 'rgba(59, 130, 246, 0.12)',
                  color: '#60A5FA',
                  border: '1px solid rgba(59, 130, 246, 0.3)'
                }}
              >
                {String(rawVal).toUpperCase()}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );

      case 'txPersonId':
        return (
          <td key={colKey} style={{ fontSize: '0.82rem' }}>
            <code>{renderFieldVal(rawVal)}</code>
          </td>
        );

      case 'txExpenseTypeId':
        return (
          <td key={colKey} style={{ fontSize: '0.82rem' }}>
            <code>{renderFieldVal(rawVal)}</code>
          </td>
        );

      case 'groupingValue':
        return (
          <td
            key={colKey}
            style={{
              fontSize: '0.82rem',
              minWidth: '320px',
              maxWidth: isWrap ? '650px' : '340px',
              overflow: isWrap ? 'visible' : 'hidden',
              textOverflow: isWrap ? 'clip' : 'ellipsis',
              whiteSpace: isWrap ? 'normal' : 'nowrap',
              wordBreak: 'break-all',
              lineHeight: 1.45
            }}
            title={String(rawVal || '')}
          >
            {rawVal ? (
              <code style={{ fontSize: '0.76rem', backgroundColor: 'rgba(59, 130, 246, 0.08)', padding: '0.2rem 0.45rem', borderRadius: '4px', border: '1px solid rgba(59, 130, 246, 0.2)', color: 'var(--text-primary)' }}>
                {rawVal}
              </code>
            ) : renderFieldVal(null)}
          </td>
        );

      case 'incidentInformation':
        return (
          <td
            key={colKey}
            style={{
              fontSize: '0.85rem',
              minWidth: '220px',
              maxWidth: isWrap ? '520px' : '260px',
              overflow: isWrap ? 'visible' : 'hidden',
              textOverflow: isWrap ? 'clip' : 'ellipsis',
              whiteSpace: isWrap ? 'normal' : 'nowrap',
              wordBreak: 'break-word',
              lineHeight: 1.45
            }}
            title={String(rawVal || '')}
          >
            {renderPersonOrInfo(rawVal)}
          </td>
        );

      case 'group':
        return (
          <td
            key={colKey}
            style={{ 
              fontSize: '0.85rem', 
              width: isWrap ? '340px' : '240px',
              minWidth: '220px', 
              maxWidth: isWrap ? '380px' : '260px', 
              overflow: 'hidden', 
              lineHeight: 1.4,
              verticalAlign: 'top'
            }} 
            title={String(rawVal || '')}
          >
            {rawVal ? (
              <span
                style={{
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  backgroundColor: 'rgba(16, 185, 129, 0.12)',
                  color: '#34D399',
                  border: '1px solid rgba(16, 185, 129, 0.3)',
                  display: isWrap ? 'block' : 'inline-block',
                  width: isWrap ? '100%' : 'auto',
                  maxWidth: '100%',
                  boxSizing: 'border-box',
                  borderRadius: isWrap ? '8px' : '9999px',
                  padding: isWrap ? '0.45rem 0.65rem' : '0.2rem 0.65rem',
                  whiteSpace: isWrap ? 'normal' : 'nowrap',
                  overflow: 'hidden',
                  textOverflow: isWrap ? 'clip' : 'ellipsis',
                  wordBreak: 'break-word',
                  overflowWrap: 'anywhere',
                  textAlign: 'left',
                  lineHeight: 1.45,
                  transition: 'all 0.2s ease'
                }}
              >
                {rawVal}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );

      case 'state':
        return (
          <td key={colKey}>
            <span className="badge badge-gold" style={{ fontSize: '0.72rem' }}>
              {rawVal || 'In Investigation'}
            </span>
          </td>
        );

      case 'priority':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', textAlign: 'center' }}>
            <span className="badge" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
              {renderFieldVal(rawVal)}
            </span>
          </td>
        );

      case 'controlName':
        return (
          <td
            key={colKey}
            style={{
              fontSize: '0.85rem',
              minWidth: '320px',
              maxWidth: isWrap ? '550px' : '340px',
              overflow: isWrap ? 'visible' : 'hidden',
              textOverflow: isWrap ? 'clip' : 'ellipsis',
              whiteSpace: isWrap ? 'normal' : 'nowrap',
              wordBreak: 'break-word',
              lineHeight: 1.45
            }}
            title={String(rawVal || '')}
          >
            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
              {renderFieldVal(rawVal)}
            </span>
          </td>
        );

      case 'investigator':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', color: 'var(--text-primary)' }}>
            {renderFieldVal(rawVal)}
          </td>
        );

      case 'incidentVersion':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', textAlign: 'center' }}>
            <span className="badge" style={{ fontSize: '0.72rem' }}>
              v{renderFieldVal(rawVal)}
            </span>
          </td>
        );

      case 'accessPointType':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem' }}>
            {rawVal ? (
              <span
                className="badge"
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  backgroundColor: rawVal === 'Role' ? 'rgba(139, 92, 246, 0.12)' : 'rgba(59, 130, 246, 0.12)',
                  color: rawVal === 'Role' ? '#A78BFA' : '#60A5FA',
                  border: rawVal === 'Role' ? '1px solid rgba(139, 92, 246, 0.3)' : '1px solid rgba(59, 130, 246, 0.3)'
                }}
              >
                {rawVal}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );

      case 'role':
      case 'accessEntitlement':
      case 'accessPoint':
      case 'conflictingRoles':
        return (
          <td
            key={colKey}
            style={{
              fontSize: '0.85rem',
              minWidth: '220px',
              maxWidth: isWrap ? '400px' : '220px',
              overflow: isWrap ? 'visible' : 'hidden',
              textOverflow: isWrap ? 'clip' : 'ellipsis',
              whiteSpace: isWrap ? 'normal' : 'nowrap',
              wordBreak: 'break-word',
              lineHeight: 1.4
            }}
            title={String(rawVal || '')}
          >
            {renderFieldVal(rawVal)}
          </td>
        );

      case 'globalUserId':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem' }}>
            <code>{renderFieldVal(rawVal)}</code>
          </td>
        );

      case 'incidentInformationCodes':
        return (
          <td
            key={colKey}
            style={{
              fontSize: '0.85rem',
              minWidth: '260px',
              maxWidth: isWrap ? '460px' : '260px',
              overflow: isWrap ? 'visible' : 'hidden',
              textOverflow: isWrap ? 'clip' : 'ellipsis',
              whiteSpace: isWrap ? 'normal' : 'nowrap',
              wordBreak: 'break-all',
              lineHeight: 1.4
            }}
            title={String(rawVal || '')}
          >
            <code>{renderFieldVal(rawVal)}</code>
          </td>
        );

      case 'controlType': {
        const isMappedType = isTransactionControl(rawVal) || isAccessControl(rawVal);
        const typeText = isMappedType ? formatControlTypeName(rawVal) : rawVal;
        const isTx = isTransactionControl(rawVal);
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
            {typeText ? (
              <span
                className="badge"
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  backgroundColor: isTx ? 'rgba(16, 185, 129, 0.12)' : 'rgba(139, 92, 246, 0.12)',
                  color: isTx ? '#34D399' : '#A78BFA',
                  border: isTx ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(139, 92, 246, 0.3)'
                }}
              >
                {typeText}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );
      }

      case 'numberOfOccurrences':
        return (
          <td key={colKey} style={{ fontSize: '0.85rem', textAlign: 'center', whiteSpace: 'nowrap' }}>
            {rawVal !== null && rawVal !== undefined && rawVal !== '' ? (
              <span className="badge" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                {rawVal}
              </span>
            ) : renderFieldVal(null)}
          </td>
        );

      case 'creationDate':
      case 'lastUpdatedDate':
      case 'revisionDate':
      case 'lastRunDate':
      case 'closedDate':
        return (
          <td key={colKey} style={{ fontSize: '0.8rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            {formatOracleDate(rawVal)}
          </td>
        );

      default:
        return (
          <td
            key={colKey}
            style={{
              fontSize: '0.85rem',
              whiteSpace: isWrap ? 'normal' : 'nowrap',
              overflowWrap: 'break-word',
              wordBreak: 'normal'
            }}
          >
            {renderFieldVal(rawVal)}
          </td>
        );
    }
  };

  // Load a specific page of incidents for the active control (with optional PostgreSQL filters)
  const loadIncidentsPage = async (
    ctrlId: string,
    page: number,
    size: number,
    filtersOverride?: IncidentFilterValues
  ) => {
    setIncidentsLoading(true);
    setIncidentsError('');
    const effectiveFilters = filtersOverride ?? appliedFilters;
    const hasFilters = countActiveIncidentFilters(effectiveFilters) > 0;
    try {
      const res = await api.getControlIncidents(ctrlId, {
        page,
        limit: size,
        filters: hasFilters ? effectiveFilters : undefined
      });
      if (res && res.success) {
        const items = res.items || [];
        setIncidentsList(items);
        setIncidentsHasMore(Boolean(res.hasMore));
        if (typeof res.totalResults === 'number') {
          setIncidentsTotalCount(res.totalResults);
        }
        const serverFiltered = Boolean(res.isFiltered) || hasFilters;
        setIsServerFiltered(serverFiltered);
        if (serverFiltered) {
          setFilteredTotalCount(typeof res.filteredTotal === 'number' ? res.filteredTotal : items.length);
        } else {
          setFilteredTotalCount(undefined);
          if (items.length > 0) {
            unfilteredPageSampleRef.current = items;
          }
        }
      } else {
        setIncidentsError(res?.message || 'Failed to retrieve continuous monitoring incidents from Oracle Fusion');
      }
    } catch (err: any) {
      console.error('Error fetching control incidents page:', err);
      setIncidentsError('Failed to fetch incidents from Oracle Fusion FSCM REST API.');
    } finally {
      setIncidentsLoading(false);
    }
  };

  // Load distinct PostgreSQL facet options (Created By, Investigator, Last Updated By, State, etc.)
  const loadControlIncidentFacets = async (ctrlId: string) => {
    setFacetsLoading(true);
    try {
      const res = await api.getControlIncidentFacets(ctrlId);
      if (res && res.success && res.facets) {
        setIncidentFacets(res.facets);
      }
    } catch (err) {
      console.warn('Error loading control incident facets:', err);
    } finally {
      setFacetsLoading(false);
    }
  };

  // Authoritative incident count request (REQUEST B) executed in background
  const loadIncidentCountSeparately = async (ctrlId: string, refresh = false) => {
    setIncidentsCountLoading(true);
    try {
      const res = await api.getControlIncidentCount(ctrlId, refresh);
      if (res && typeof res.count === 'number') {
        setIncidentsTotalCount(res.count);
        setIncidentCounts(prev => ({
          ...prev,
          [ctrlId]: {
            count: res.count,
            updatedAt: res.updatedAt || new Date().toISOString(),
            status: 'READY'
          }
        }));
      }
    } catch (err) {
      console.error('Error loading authoritative incident count:', err);
    } finally {
      setIncidentsCountLoading(false);
    }
  };

  // Calculate analytics distribution across the 4 Oracle Incident Lifecycle Statuses: Assigned, Accepted, Remediate, Resolved
  // Uses authoritative control breakdown or unfiltered sample so applying status filters never warps the donut to 100%.
  const incidentStatusStats = useMemo(() => {
    const bd = selectedControlDetail?.incidentBreakdown;
    const bdSum = bd
      ? (bd.assigned || 0) + (bd.accepted || 0) + (bd.remediate || 0) + (bd.resolved || 0)
      : 0;

    let assigned = 0;
    let accepted = 0;
    let remediate = 0;
    let resolved = 0;
    let sampleTotal = 0;

    if (bd && bdSum > 0) {
      assigned = bd.assigned || 0;
      accepted = bd.accepted || 0;
      remediate = bd.remediate || 0;
      resolved = bd.resolved || 0;
      sampleTotal = bdSum;
    } else {
      const sampleList =
        isServerFiltered && unfilteredPageSampleRef.current.length > 0
          ? unfilteredPageSampleRef.current
          : incidentsList;

      for (const inc of sampleList) {
        const st = (getIncidentAttr(inc, 'status') || '').toUpperCase();
        const state = (getIncidentAttr(inc, 'state') || '').toUpperCase();
        if (st.includes('ACCEPT') || state.includes('ACCEPT')) {
          accepted++;
        } else if (st.includes('REMEDIAT') || state.includes('REMEDIAT')) {
          remediate++;
        } else if (st.includes('RESOLV') || st.includes('CLOSE') || state.includes('RESOLV') || state.includes('CLOSE')) {
          resolved++;
        } else {
          assigned++;
        }
      }
      sampleTotal = sampleList.length;
    }

    const total = (typeof incidentsTotalCount === 'number' && incidentsTotalCount > 0)
      ? incidentsTotalCount
      : sampleTotal;

    // Proportionally scale to authoritative total count if sample is a subset
    let scaledAssigned = assigned;
    let scaledAccepted = accepted;
    let scaledRemediate = remediate;
    let scaledResolved = resolved;

    if (total > sampleTotal && sampleTotal > 0) {
      scaledAssigned = Math.round((assigned / sampleTotal) * total);
      scaledAccepted = Math.round((accepted / sampleTotal) * total);
      scaledRemediate = Math.round((remediate / sampleTotal) * total);
      scaledResolved = total - (scaledAssigned + scaledAccepted + scaledRemediate);
      if (scaledResolved < 0) scaledResolved = 0;
    }

    const items = [
      {
        key: 'ASSIGNED' as const,
        label: 'Assigned',
        count: scaledAssigned,
        sampleCount: assigned,
        pct: total > 0 ? (scaledAssigned / total) * 100 : 0,
        color: '#3B82F6',
        gradient: 'linear-gradient(135deg, #3B82F6, #60A5FA)',
        bg: 'rgba(59, 130, 246, 0.12)',
        border: 'rgba(59, 130, 246, 0.3)',
        description: 'Assigned to investigator for active review',
        icon: UserCheck
      },
      {
        key: 'ACCEPTED' as const,
        label: 'Accepted',
        count: scaledAccepted,
        sampleCount: accepted,
        pct: total > 0 ? (scaledAccepted / total) * 100 : 0,
        color: '#8B5CF6',
        gradient: 'linear-gradient(135deg, #8B5CF6, #A78BFA)',
        bg: 'rgba(139, 92, 246, 0.12)',
        border: 'rgba(139, 92, 246, 0.3)',
        description: 'Risk accepted with documented business justification',
        icon: CheckCircle
      },
      {
        key: 'REMEDIATE' as const,
        label: 'Remediate',
        count: scaledRemediate,
        sampleCount: remediate,
        pct: total > 0 ? (scaledRemediate / total) * 100 : 0,
        color: '#F59E0B',
        gradient: 'linear-gradient(135deg, #F59E0B, #FBBF24)',
        bg: 'rgba(245, 158, 11, 0.12)',
        border: 'rgba(245, 158, 11, 0.3)',
        description: 'Remediation actions underway to mitigate conflict',
        icon: Wrench
      },
      {
        key: 'RESOLVED' as const,
        label: 'Resolved',
        count: scaledResolved,
        sampleCount: resolved,
        pct: total > 0 ? (scaledResolved / total) * 100 : 0,
        color: '#10B981',
        gradient: 'linear-gradient(135deg, #10B981, #34D399)',
        bg: 'rgba(16, 185, 129, 0.12)',
        border: 'rgba(16, 185, 129, 0.3)',
        description: 'Incident mitigated, closed, or resolved',
        icon: ShieldCheck
      }
    ];

    return { total, items, sampleTotal };
  }, [selectedControlDetail?.incidentBreakdown, incidentsList, incidentsTotalCount, isServerFiltered]);

  // Incidents for the active page (PostgreSQL handles multi-page filtering server-side)
  const filteredIncidents = incidentsList;
  const activeIncidentChips = useMemo(() => getActiveFilterChips(appliedFilters), [appliedFilters]);
  const activeIncidentFilterCount = countActiveIncidentFilters(appliedFilters);

  // Control detail inspection handler: fast header + independent incident page & count
  const handleOpenDetail = async (ctrlId: string, forceRefresh = false) => {
    if (detailPollingRef.current) {
      clearInterval(detailPollingRef.current);
      detailPollingRef.current = null;
    }

    setSelectedControlId(ctrlId);
    setDetailLoading(true);
    setDetailError('');
    setIncidentPage(1);
    setIncidentsList([]);
    setIncidentsError('');
    setViewingIncident(null);
    setIncidentStatusFilter('ALL');
    setHoveredStatusKey(null);
    setDraftFilters({ ...EMPTY_INCIDENT_FILTERS });
    setAppliedFilters({ ...EMPTY_INCIDENT_FILTERS });
    setActiveSavedSearchId('all');
    setPreFilterSnapshot(null);
    setFilteredTotalCount(undefined);
    setIsServerFiltered(false);
    unfilteredPageSampleRef.current = [];
    setIncidentFacets({
      createdBy: [],
      investigator: [],
      lastUpdatedBy: [],
      states: [],
      accessPointTypes: [],
      dataSources: [],
      groups: [],
      priorities: []
    });

    // Pre-seed known count from incident counts cache immediately
    const cachedCountObj = incidentCounts[ctrlId];
    if (cachedCountObj && typeof cachedCountObj.count === 'number') {
      setIncidentsTotalCount(cachedCountObj.count);
    } else {
      setIncidentsTotalCount(undefined);
    }

    // 1. Fetch Control Header (<500ms)
    try {
      const res = await api.getAdvancedControlDetail(ctrlId, forceRefresh);
      if (res && res.success && res.control) {
        setSelectedControlDetail(res.control);
        if (typeof res.incidentCount === 'number') {
          setIncidentsTotalCount(res.incidentCount);
        }
        setIncidentSyncState({
          cacheStatus: res.cacheStatus || 'READY',
          fetchedCount: res.fetchedCount,
          totalCount: res.totalCount || res.incidentCount,
          lastSyncedAt: res.lastSyncedAt
        });
      } else {
        const localCtrl = controls.find(c => c.id === ctrlId);
        if (localCtrl) {
          setSelectedControlDetail(localCtrl);
          setIncidentsTotalCount(localCtrl.incidentCount || 0);
        } else {
          setDetailError(res?.message || 'Unable to retrieve control details from Oracle Fusion.');
        }
      }
    } catch (err: any) {
      console.error('Error fetching control detail:', err);
      const localCtrl = controls.find(c => c.id === ctrlId);
      if (localCtrl) {
        setSelectedControlDetail(localCtrl);
        setIncidentsTotalCount(localCtrl.incidentCount || 0);
      } else {
        setDetailError('Communication failure querying Oracle Fusion FSCM REST endpoint.');
      }
    } finally {
      setDetailLoading(false);
    }

    // 2. Launch REQUEST A: First 25 Incidents immediately (unfiltered)
    loadIncidentsPage(ctrlId, 1, incidentPageSize, EMPTY_INCIDENT_FILTERS);

    // 3. Launch REQUEST B: Total authoritative count & facet dropdown options in background
    loadIncidentCountSeparately(ctrlId, forceRefresh);
    loadControlIncidentFacets(ctrlId);
  };

  // Apply incident filters against PostgreSQL across all pages of the active control
  const handleApplyIncidentFilters = (nextFilters: IncidentFilterValues) => {
    if (!selectedControlId) return;
    const activeCount = countActiveIncidentFilters(nextFilters);
    if (activeCount === 0) {
      handleRemoveAllIncidentFilters();
      return;
    }

    // Capture exact unfiltered page only on first transition into filtered mode
    if (!isServerFiltered && !preFilterSnapshot) {
      setPreFilterSnapshot({ page: incidentPage, pageSize: incidentPageSize });
    }

    setDraftFilters(nextFilters);
    setAppliedFilters(nextFilters);
    setIncidentStatusFilter(nextFilters.statuses.length === 1 ? (nextFilters.statuses[0] as any) : 'ALL');
    setIncidentPage(1);
    loadIncidentsPage(selectedControlId, 1, incidentPageSize, nextFilters);
  };

  // Clear all active filters and restore the user's exact pre-filter page
  const handleRemoveAllIncidentFilters = () => {
    const snap = preFilterSnapshot;
    const targetPageSize = snap?.pageSize || incidentPageSize;
    const maxPages =
      incidentsTotalCount && incidentsTotalCount > 0
        ? Math.max(1, Math.ceil(incidentsTotalCount / targetPageSize))
        : undefined;
    let restorePage = snap?.page || 1;
    if (maxPages && restorePage > maxPages) {
      restorePage = maxPages;
    }

    setDraftFilters({ ...EMPTY_INCIDENT_FILTERS });
    setAppliedFilters({ ...EMPTY_INCIDENT_FILTERS });
    setActiveSavedSearchId('all');
    setIncidentStatusFilter('ALL');
    setPreFilterSnapshot(null);
    setFilteredTotalCount(undefined);
    setIsServerFiltered(false);
    if (snap?.pageSize && snap.pageSize !== incidentPageSize) {
      setIncidentPageSize(snap.pageSize);
    }
    setIncidentPage(restorePage);

    if (selectedControlId) {
      loadIncidentsPage(selectedControlId, restorePage, targetPageSize, EMPTY_INCIDENT_FILTERS);
    }
  };

  const handleRemoveSingleFilterChip = (chip: ActiveFilterChip) => {
    const next: IncidentFilterValues = { ...appliedFilters };
    if (chip.key === 'statuses') {
      next.statuses = [];
    } else if (chip.key === 'states') {
      next.states = [];
    } else {
      (next as any)[chip.key] = '';
    }
    handleApplyIncidentFilters(next);
  };

  const handleToggleStatusCard = (statusKey: 'ASSIGNED' | 'ACCEPTED' | 'REMEDIATE' | 'RESOLVED') => {
    const exists = appliedFilters.statuses.includes(statusKey);
    const nextStatuses = exists
      ? appliedFilters.statuses.filter(s => s !== statusKey)
      : [...appliedFilters.statuses, statusKey];
    handleApplyIncidentFilters({
      ...appliedFilters,
      statuses: nextStatuses
    });
  };

  const handleSelectSavedSearch = (presetId: string, presetFilters: IncidentFilterValues) => {
    setActiveSavedSearchId(presetId);
    handleApplyIncidentFilters(presetFilters);
  };

  const handleIncidentPageChange = (newPage: number) => {
    if (!selectedControlId || newPage < 1) return;
    setIncidentPage(newPage);
    loadIncidentsPage(selectedControlId, newPage, incidentPageSize, appliedFilters);
  };

  const handleIncidentPageSizeChange = (newSize: number) => {
    if (!selectedControlId) return;
    setIncidentPageSize(newSize);
    setIncidentPage(1);
    loadIncidentsPage(selectedControlId, 1, newSize, appliedFilters);
  };

  const handleRefreshIncidents = () => {
    if (!selectedControlId) return;
    loadIncidentsPage(selectedControlId, incidentPage, incidentPageSize, appliedFilters);
    loadIncidentCountSeparately(selectedControlId, true);
    loadControlIncidentFacets(selectedControlId);
  };

  // Helper renderers for Continuous Monitoring Incidents pagination
  const renderIncidentPageSizeSelect = (idSuffix = 'top') => (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
      <label htmlFor={`incident-page-size-${idSuffix}`}>Rows per page:</label>
      <select
        id={`incident-page-size-${idSuffix}`}
        value={incidentPageSize}
        onChange={e => handleIncidentPageSizeChange(Number(e.target.value))}
        disabled={incidentsLoading}
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-color)',
          borderRadius: '6px',
          color: 'var(--text-primary)',
          padding: '0.25rem 0.5rem',
          fontSize: '0.8rem',
          cursor: 'pointer',
          width: '75px'
        }}
      >
        <option value={25}>25</option>
        <option value={50}>50</option>
        <option value={100}>100</option>
        <option value={250}>250</option>
      </select>
    </div>
  );

  const renderIncidentPaginationButtons = () => {
    const activeTotal =
      isServerFiltered && typeof filteredTotalCount === 'number'
        ? filteredTotalCount
        : incidentsTotalCount;
    const totalIncidentPages = activeTotal ? Math.max(1, Math.ceil(activeTotal / incidentPageSize)) : undefined;
    const canPrev = incidentPage > 1 && !incidentsLoading;
    const canNext = !incidentsLoading && Boolean(
      incidentsHasMore || (activeTotal !== undefined && incidentPage * incidentPageSize < activeTotal)
    );

    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'nowrap' }}>
        <button
          onClick={() => handleIncidentPageChange(incidentPage - 1)}
          disabled={!canPrev}
          className="btn btn-secondary"
          style={{
            padding: '0.35rem 0.65rem',
            fontSize: '0.78rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.3rem',
            whiteSpace: 'nowrap',
            cursor: !canPrev ? 'not-allowed' : 'pointer',
            opacity: !canPrev ? 0.5 : 1
          }}
          title="Previous page of incidents"
        >
          <ChevronLeft size={14} style={{ flexShrink: 0 }} /> Previous
        </button>

        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', padding: '0 0.25rem', whiteSpace: 'nowrap' }}>
          Page <strong style={{ color: 'var(--text-primary)' }}>{incidentPage}</strong>
          {totalIncidentPages ? (
            <> of <strong style={{ color: 'var(--text-primary)' }}>{totalIncidentPages}</strong></>
          ) : null}
        </span>

        <button
          onClick={() => handleIncidentPageChange(incidentPage + 1)}
          disabled={!canNext}
          className="btn btn-secondary"
          style={{
            padding: '0.35rem 0.65rem',
            fontSize: '0.78rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.3rem',
            whiteSpace: 'nowrap',
            cursor: !canNext ? 'not-allowed' : 'pointer',
            opacity: !canNext ? 0.5 : 1
          }}
          title="Next page of incidents"
        >
          Next <ChevronRight size={14} style={{ flexShrink: 0 }} />
        </button>
      </div>
    );
  };

  // Helper renderers for Main Controls Catalog pagination
  const renderControlsRowsPerPageSelect = (idSuffix = 'top') => (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
      <label htmlFor={`controls-page-size-${idSuffix}`}>Rows per page:</label>
      <select
        id={`controls-page-size-${idSuffix}`}
        value={pageSize}
        onChange={e => {
          setPageSize(Number(e.target.value));
          setCurrentPage(1);
        }}
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-color)',
          borderRadius: '6px',
          padding: '0.25rem 0.5rem',
          fontSize: '0.8rem',
          color: 'var(--text-primary)',
          cursor: 'pointer',
          width: '75px'
        }}
      >
        <option value={10}>10</option>
        <option value={15}>15</option>
        <option value={25}>25</option>
        <option value={50}>50</option>
      </select>
    </div>
  );

  const renderControlsPaginationButtons = () => {
    if (totalPages <= 1) return null;
    const pages: (number | string)[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (currentPage > 3) pages.push('...');
      const start = Math.max(2, currentPage - 1);
      const end = Math.min(totalPages - 1, currentPage + 1);
      for (let i = start; i <= end; i++) pages.push(i);
      if (currentPage < totalPages - 2) pages.push('...');
      pages.push(totalPages);
    }

    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', flexWrap: 'wrap' }}>
        <button
          onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
          disabled={currentPage === 1}
          className="btn btn-secondary"
          style={{ padding: '0.35rem 0.6rem', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}
          aria-label="Previous controls page"
        >
          <ChevronLeft size={14} />
          <span>Prev</span>
        </button>
        {pages.map((p, idx) =>
          typeof p === 'string' ? (
            <span key={`ellipsis-${idx}`} style={{ padding: '0 0.3rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>...</span>
          ) : (
            <button
              key={p}
              onClick={() => setCurrentPage(p)}
              aria-label={`Go to controls page ${p}`}
              aria-current={p === currentPage ? 'page' : undefined}
              style={{
                minWidth: '28px',
                height: '28px',
                padding: '0 0.35rem',
                fontSize: '0.78rem',
                fontWeight: p === currentPage ? 700 : 500,
                borderRadius: '6px',
                border: p === currentPage ? '1px solid var(--accent-blue)' : '1px solid var(--border-color)',
                backgroundColor: p === currentPage ? 'var(--accent-blue-light)' : 'var(--bg-secondary)',
                color: p === currentPage ? 'var(--accent-blue)' : 'var(--text-primary)',
                cursor: 'pointer'
              }}
            >
              {p}
            </button>
          )
        )}
        <button
          onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
          disabled={currentPage === totalPages}
          className="btn btn-secondary"
          style={{ padding: '0.35rem 0.6rem', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}
          aria-label="Next controls page"
        >
          <span>Next</span>
          <ChevronRight size={14} />
        </button>
      </div>
    );
  };

  // Columns toggle functions
  const toggleColumn = (key: string) => {
    setVisibleColumnKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) { // Prevent deselecting all
          next.delete(key);
        }
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const selectAllColumns = () => {
    setVisibleColumnKeys(new Set(ALL_COLUMNS.map(c => c.key)));
  };

  const clearAllColumns = () => {
    // Keep at least Control ID and Name for minimum legibility
    setVisibleColumnKeys(new Set(['id', 'name']));
  };

  const resetToDefaultColumns = () => {
    setVisibleColumnKeys(new Set(ALL_COLUMNS.filter(c => c.defaultVisible).map(c => c.key)));
  };

  // Incident columns toggle functions (same functionality as the controls table)
  const toggleIncidentColumn = (key: string) => {
    setVisibleIncidentKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) { // Prevent deselecting all
          next.delete(key);
        }
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const selectAllIncidentColumns = () => {
    setVisibleIncidentKeys(new Set(currentIncidentColumns.map(c => c.key)));
  };

  const clearAllIncidentColumns = () => {
    // Keep at least Result ID for minimum legibility
    setVisibleIncidentKeys(new Set(['resultId']));
  };

  const resetIncidentColumns = () => {
    setVisibleIncidentKeys(new Set(currentIncidentColumns.filter(c => c.defaultVisible).map(c => c.key)));
  };

  const showInc = (key: string) => visibleIncidentKeys.has(key);

  // Build columns definition for EnterpriseExportControl
  const exportColumns: EnterpriseExportColumn<AdvancedControlRecord>[] = useMemo(() => {
    return [
      { key: 'id', label: 'Control ID', defaultSelected: true, getValue: c => c.id },
      { key: 'name', label: 'Control Name', defaultSelected: true, getValue: c => c.name },
      { key: 'type', label: 'Control Type', defaultSelected: true, getValue: c => formatControlTypeName(c.type) },
      { key: 'status', label: 'Status', defaultSelected: true, getValue: c => c.status || 'ACTIVE' },
      { key: 'state', label: 'State', defaultSelected: true, getValue: c => c.state || c.stateCode || 'APPROVED' },
      { key: 'incidentCount', label: 'Count of Incidents', defaultSelected: true, getValue: c => (c.incidentCount !== undefined && c.incidentCount !== null ? c.incidentCount : 'Not available') },
      { key: 'lastRunDate', label: 'Last Run Date', defaultSelected: true, getValue: c => c.lastRunDate || '' },
      { key: 'lastUpdateDate', label: 'Last Updated Date', defaultSelected: true, getValue: c => c.lastUpdateDate || '' },
      { key: 'description', label: 'Description', defaultSelected: false, getValue: c => c.description || '' },
      { key: 'enforcementType', label: 'Priority', defaultSelected: false, getValue: c => c.enforcementType || '' },
      { key: 'createdBy', label: 'Created By', defaultSelected: false, getValue: c => c.createdBy || '' },
      { key: 'creationDate', label: 'Creation Date', defaultSelected: false, getValue: c => c.creationDate || '' },
      { key: 'lastUpdatedBy', label: 'Last Updated By', defaultSelected: false, getValue: c => c.lastUpdatedBy || '' },
    ];
  }, []);

  // Build columns definition for EnterpriseExportControl for Incidents
  const incidentExportColumns: EnterpriseExportColumn<any>[] = useMemo(() => {
    return currentIncidentColumns.map(col => ({
      key: col.key,
      label: col.label,
      defaultSelected: col.defaultVisible,
      getValue: (inc: any) => {
        const val = getIncidentAttr(inc, col.key);
        if (col.key === 'lastRunDate' || col.key === 'creationDate' || col.key === 'lastUpdatedDate' || col.key === 'closedDate' || col.key === 'revisionDate') {
          return formatOracleDate(val);
        }
        if (val === null || val === undefined) return '';
        if (typeof val === 'object') return JSON.stringify(val);
        return String(val);
      }
    }));
  }, [currentIncidentColumns]);

  const incidentAppliedFiltersList = useMemo(() => {
    const list: { label: string; value: string }[] = [];
    if (incidentStatusFilter !== 'ALL') {
      list.push({ label: 'Status', value: incidentStatusFilter });
    }
    if (appliedFilters) {
      Object.entries(appliedFilters).forEach(([k, v]) => {
        if (v) {
          if (Array.isArray(v) && v.length > 0) {
            list.push({ label: k, value: v.join(', ') });
          } else if (typeof v === 'string' && v.trim() && v.toUpperCase() !== 'ALL') {
            list.push({ label: k, value: v.trim() });
          }
        }
      });
    }
    return list;
  }, [incidentStatusFilter, appliedFilters]);

  const handleFetchIncidentExportData = async (scope: ExportScope): Promise<any[]> => {
    if (scope === 'PAGE' || !selectedControlDetail) {
      return incidentsList;
    }
    try {
      const targetCount = scope === 'FILTERED'
        ? (filteredTotalCount ?? incidentsTotalCount ?? 1000)
        : (incidentsTotalCount ?? 1000);
      const maxFetch = Math.min(Math.max(targetCount, 25), 5000);

      const hasFilters = countActiveIncidentFilters(appliedFilters) > 0 || incidentStatusFilter !== 'ALL';
      const effectiveFilters = {
        ...appliedFilters,
        ...(incidentStatusFilter !== 'ALL' ? { statuses: [incidentStatusFilter] } : {})
      };

      const res = await api.getControlIncidents(selectedControlDetail.id, {
        page: 1,
        limit: maxFetch,
        filters: (scope === 'FILTERED' && hasFilters) ? effectiveFilters : undefined
      });

      if (res && res.success && Array.isArray(res.items)) {
        return res.items;
      }
      return incidentsList;
    } catch (err) {
      console.error('[Incident Export] Error fetching scope data:', err);
      return incidentsList;
    }
  };

  return (
    <div className="advanced-controls-module animate-fade-in">

      {/* 1. Section header + internal Access/Transaction views. Standalone blue hero is used only when NOT embedded; Risk Management provides the hero. */}
      {embedded ? (
        <div className="glass-panel" style={{ padding: '1.25rem 1.5rem', marginBottom: '1.5rem' }}>
          {!hideSectionHeader && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
              <div>
                <h2 style={{ fontSize: '1.3rem', fontWeight: 800, fontFamily: 'var(--font-header)', margin: 0, letterSpacing: '-0.01em' }}>
                  Advanced Controls
                </h2>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', margin: '0.3rem 0 0 0' }}>
                  Monitor access and transaction controls configured in Oracle Fusion.
                </p>
              </div>
            </div>
          )}
          {compactSwitch ? (
            <div className="fy-seg-wrap">
              <div role="tablist" aria-label="Advanced Controls views" className={`fy-seg fy-seg--${activeSubSection === 'ACCESS' ? 'access' : 'transaction'}`}>
                <span className="fy-seg-pill" aria-hidden="true" />
                <button
                  id="tab-access-controls"
                  type="button"
                  role="tab"
                  aria-selected={activeSubSection === 'ACCESS'}
                  className="fy-seg-btn"
                  onClick={() => handleSwitchSubSection('ACCESS')}
                >
                  <Shield size={17} />
                  <span className="fy-seg-text">Access Controls</span>
                  <span className="fy-seg-count">{accessControls.length}</span>
                </button>
                <button
                  id="tab-transaction-controls"
                  type="button"
                  role="tab"
                  aria-selected={activeSubSection === 'TRANSACTION'}
                  className="fy-seg-btn"
                  onClick={() => handleSwitchSubSection('TRANSACTION')}
                >
                  <Zap size={17} />
                  <span className="fy-seg-text">Transaction Controls</span>
                  <span className="fy-seg-count">{transactionControls.length}</span>
                </button>
              </div>
            </div>
          ) : (
          <div role="tablist" aria-label="Advanced Controls views" style={{
            display: 'flex',
            gap: '0.75rem',
            width: '100%'
          }}>
            <button
              id="tab-access-controls"
              role="tab"
              aria-selected={activeSubSection === 'ACCESS'}
              onClick={() => handleSwitchSubSection('ACCESS')}
              onMouseEnter={(e) => {
                e.currentTarget.style.boxShadow = '0 6px 20px rgba(56, 149, 211, 0.28), 0 2px 6px rgba(0, 0, 0, 0.06)';
                e.currentTarget.style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.boxShadow = '0 2px 8px rgba(56, 149, 211, 0.12), 0 1px 3px rgba(0, 0, 0, 0.04)';
              }}
              style={{
                flex: 1,
                background: 'linear-gradient(135deg, #E8F4FD 0%, #C5E4F7 40%, #9DD1F0 100%)',
                border: activeSubSection === 'ACCESS' ? '2.5px solid #2E8AD8' : '2.5px solid transparent',
                outline: 'none',
                cursor: 'pointer',
                padding: '1.2rem 1.5rem',
                borderRadius: '16px',
                fontSize: '1rem',
                fontWeight: 800,
                color: '#1565A8',
                display: 'flex',
                flexDirection: 'row' as const,
                alignItems: 'center',
                gap: '1rem',
                boxShadow: '0 2px 8px rgba(56, 149, 211, 0.12), 0 1px 3px rgba(0, 0, 0, 0.04)',
                transition: 'all 250ms cubic-bezier(0.4, 0, 0.2, 1)',
                transform: 'translateY(0)',
                position: 'relative' as const,
                overflow: 'hidden'
              }}
            >
              <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }} viewBox="0 0 400 120" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="accessWave" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#7EC8F0" stopOpacity="0.15" />
                    <stop offset="100%" stopColor="#2E8AD8" stopOpacity="0.08" />
                  </linearGradient>
                </defs>
                <path d="M0,80 C80,40 160,100 240,60 C320,20 360,70 400,50 L400,120 L0,120 Z" fill="url(#accessWave)" />
                <path d="M0,95 C100,70 200,110 300,80 C350,65 380,90 400,85 L400,120 L0,120 Z" fill="rgba(255,255,255,0.1)" />
                <ellipse cx="340" cy="25" rx="80" ry="60" fill="rgba(46,138,216,0.06)" />
              </svg>
              <Shield size={28} style={{ color: '#1E7FBF', flexShrink: 0, position: 'relative', zIndex: 1 }} />
              <div style={{ flex: 1, position: 'relative', zIndex: 1 }}>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, lineHeight: 1.3 }}>Access Controls</div>
                <div style={{
                  fontSize: '0.78rem',
                  fontWeight: 500,
                  color: '#1E7FBF',
                  marginTop: '0.15rem',
                }}>
                  Manage access & permissions
                </div>
              </div>
              <span style={{
                fontSize: '1.05rem',
                padding: '0.3rem 0.9rem',
                borderRadius: '9999px',
                backgroundColor: 'rgba(46, 138, 216, 0.15)',
                color: '#1565A8',
                fontWeight: 800,
                position: 'relative',
                zIndex: 1
              }}>
                {accessControls.length}
              </span>
            </button>
            <button
              id="tab-transaction-controls"
              role="tab"
              aria-selected={activeSubSection === 'TRANSACTION'}
              onClick={() => handleSwitchSubSection('TRANSACTION')}
              onMouseEnter={(e) => {
                e.currentTarget.style.boxShadow = '0 6px 20px rgba(16, 185, 129, 0.3), 0 2px 6px rgba(0, 0, 0, 0.08)';
                e.currentTarget.style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.boxShadow = '0 2px 8px rgba(16, 185, 129, 0.15), 0 1px 3px rgba(0, 0, 0, 0.05)';
              }}
              style={{
                flex: 1,
                background: 'linear-gradient(135deg, #D1FAE5 0%, #A7F3D0 50%, #6EE7B7 100%)',
                border: activeSubSection === 'TRANSACTION' ? '2.5px solid #059669' : '2.5px solid transparent',
                outline: 'none',
                cursor: 'pointer',
                padding: '1.2rem 1.5rem',
                borderRadius: '16px',
                fontSize: '1rem',
                fontWeight: 800,
                color: '#064E3B',
                display: 'flex',
                flexDirection: 'row' as const,
                alignItems: 'center',
                gap: '1rem',
                boxShadow: '0 2px 8px rgba(16, 185, 129, 0.15), 0 1px 3px rgba(0, 0, 0, 0.05)',
                transition: 'all 250ms cubic-bezier(0.4, 0, 0.2, 1)',
                transform: 'translateY(0)',
                position: 'relative' as const,
                overflow: 'hidden'
              }}
            >
              <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }} viewBox="0 0 400 120" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="txnWave" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#6EE7B7" stopOpacity="0.12" />
                    <stop offset="100%" stopColor="#059669" stopOpacity="0.08" />
                  </linearGradient>
                </defs>
                <path d="M0,80 C80,40 160,100 240,60 C320,20 360,70 400,50 L400,120 L0,120 Z" fill="url(#txnWave)" />
                <path d="M0,95 C100,70 200,110 300,80 C350,65 380,90 400,85 L400,120 L0,120 Z" fill="rgba(255,255,255,0.1)" />
                <ellipse cx="340" cy="25" rx="80" ry="60" fill="rgba(16,185,129,0.06)" />
              </svg>
              <Zap size={28} style={{ color: '#047857', flexShrink: 0, position: 'relative', zIndex: 1 }} />
              <div style={{ flex: 1, position: 'relative', zIndex: 1 }}>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, lineHeight: 1.3 }}>Transaction Controls</div>
                <div style={{
                  fontSize: '0.78rem',
                  fontWeight: 500,
                  color: '#059669',
                  marginTop: '0.15rem',
                }}>
                  Manage transaction rules
                </div>
              </div>
              <span style={{
                fontSize: '1.05rem',
                padding: '0.3rem 0.9rem',
                borderRadius: '9999px',
                backgroundColor: 'rgba(5, 150, 105, 0.18)',
                color: '#064E3B',
                fontWeight: 800,
                position: 'relative',
                zIndex: 1
              }}>
                {transactionControls.length}
              </span>
            </button>
          </div>
          )}
        </div>
      ) : (
        /* 1. Integrated Enterprise Header Banner with Docked Domain Tabs */
        <div
          className="page-header-banner"
          style={{
            background: 'linear-gradient(135deg, #1E3A8A 0%, #2563EB 55%, #3B82F6 100%)',
            position: 'relative',
            padding: '1.75rem 2rem 0 2rem',
            borderRadius: '12px',
            marginBottom: '1.5rem',
            boxShadow: '0 8px 24px -4px rgba(30, 58, 138, 0.25)',
            overflow: 'hidden'
          }}
        >
          {/* Subtle Wave Curve overlay */}
          <svg
            viewBox="0 0 1440 240"
            preserveAspectRatio="none"
            style={{ position: 'absolute', bottom: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 1, opacity: 0.85 }}
          >
            <path fill="rgba(255, 255, 255, 0.08)" d="M0,120 C320,190,480,50,800,130 C1120,210,1280,80,1440,120 L1440,240 L0,240 Z" />
            <path fill="rgba(96, 165, 250, 0.16)" d="M0,170 C360,90,600,210,960,140 C1200,90,1360,180,1440,150 L1440,240 L0,240 Z" />
          </svg>

          {/* Top Header Row */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', position: 'relative', zIndex: 2, flexWrap: 'wrap', gap: '1rem', marginBottom: '1.5rem' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginBottom: '0.35rem' }}>
                <span style={{
                  backgroundColor: 'rgba(255, 255, 255, 0.2)',
                  color: '#ffffff',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '0.2rem 0.6rem',
                  borderRadius: '9999px',
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase'
                }}>
                  Oracle Fusion Risk Management Cloud
                </span>
              </div>
              <h1 style={{ fontSize: '1.85rem', fontWeight: 800, fontFamily: 'var(--font-header)', margin: 0, letterSpacing: '-0.02em', color: '#ffffff' }}>
                Advanced Controls
              </h1>
              <p style={{ color: '#E0E7FF', fontSize: '0.92rem', margin: '0.3rem 0 0 0' }}>
                Monitor access and transaction controls configured in Oracle Fusion.
              </p>
            </div>

          </div>

          {/* Docked Subsections Tabs Row (Requirement 17 Mockup) */}
          <div
            style={{
              display: 'flex',
              gap: '0.75rem',
              position: 'relative',
              zIndex: 2,
              borderTop: '1px solid rgba(255, 255, 255, 0.15)',
              paddingTop: '0.75rem',
              paddingBottom: '0.5rem'
            }}
          >
            {/* Tab 1: Access Controls (Oracle Type 173) */}
            <button
              id="tab-access-controls"
              onClick={() => handleSwitchSubSection('ACCESS')}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'translateY(-1px)';
                e.currentTarget.style.boxShadow = activeSubSection === 'ACCESS'
                  ? '0 6px 20px rgba(255, 255, 255, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.5)'
                  : '0 4px 14px rgba(255, 255, 255, 0.1)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.boxShadow = activeSubSection === 'ACCESS'
                  ? '0 4px 16px rgba(255, 255, 255, 0.15), inset 0 1px 0 rgba(255, 255, 255, 0.4)'
                  : '0 1px 4px rgba(0, 0, 0, 0.1)';
              }}
              onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(0.5px)'; }}
              onMouseUp={(e) => { e.currentTarget.style.transform = 'translateY(-1px)'; }}
              style={{
                background: activeSubSection === 'ACCESS'
                  ? 'linear-gradient(135deg, rgba(255, 255, 255, 0.95) 0%, rgba(254, 243, 199, 0.9) 100%)'
                  : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)',
                border: activeSubSection === 'ACCESS'
                  ? '1.5px solid rgba(255, 255, 255, 0.6)'
                  : '1px solid rgba(255, 255, 255, 0.2)',
                outline: 'none',
                cursor: 'pointer',
                padding: '0.65rem 1.25rem',
                borderRadius: '18px',
                fontSize: '0.92rem',
                fontWeight: 700,
                color: activeSubSection === 'ACCESS' ? '#92400E' : '#ffffff',
                display: 'flex',
                alignItems: 'center',
                gap: '0.65rem',
                backdropFilter: 'blur(12px)',
                WebkitBackdropFilter: 'blur(12px)',
                transition: 'all 220ms cubic-bezier(0.4, 0, 0.2, 1)',
                transform: 'translateY(0)',
                boxShadow: activeSubSection === 'ACCESS'
                  ? '0 4px 16px rgba(255, 255, 255, 0.15), inset 0 1px 0 rgba(255, 255, 255, 0.4)'
                  : '0 1px 4px rgba(0, 0, 0, 0.1)'
              }}
            >
              <Shield size={18} style={{ color: activeSubSection === 'ACCESS' ? '#D97706' : 'rgba(255, 255, 255, 0.9)', flexShrink: 0 }} />
              <span>Access Controls</span>
              <span
                style={{
                  fontSize: '0.73rem',
                  padding: '0.15rem 0.6rem',
                  borderRadius: '9999px',
                  backgroundColor: activeSubSection === 'ACCESS' ? 'rgba(217, 119, 6, 0.12)' : 'rgba(255, 255, 255, 0.25)',
                  color: activeSubSection === 'ACCESS' ? '#B45309' : '#ffffff',
                  fontWeight: 800,
                  border: activeSubSection === 'ACCESS' ? '1px solid rgba(217, 119, 6, 0.15)' : '1px solid rgba(255, 255, 255, 0.15)'
                }}
              >
                {accessControls.length}
              </span>
            </button>

            {/* Tab 2: Transaction Controls (Oracle Type 174) */}
            <button
              id="tab-transaction-controls"
              onClick={() => handleSwitchSubSection('TRANSACTION')}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'translateY(-1px)';
                e.currentTarget.style.boxShadow = activeSubSection === 'TRANSACTION'
                  ? '0 6px 20px rgba(255, 255, 255, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.5)'
                  : '0 4px 14px rgba(255, 255, 255, 0.1)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.boxShadow = activeSubSection === 'TRANSACTION'
                  ? '0 4px 16px rgba(255, 255, 255, 0.15), inset 0 1px 0 rgba(255, 255, 255, 0.4)'
                  : '0 1px 4px rgba(0, 0, 0, 0.1)';
              }}
              onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(0.5px)'; }}
              onMouseUp={(e) => { e.currentTarget.style.transform = 'translateY(-1px)'; }}
              style={{
                background: activeSubSection === 'TRANSACTION'
                  ? 'linear-gradient(135deg, rgba(255, 255, 255, 0.95) 0%, rgba(209, 250, 229, 0.9) 100%)'
                  : 'linear-gradient(135deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0.08) 100%)',
                border: activeSubSection === 'TRANSACTION'
                  ? '1.5px solid rgba(255, 255, 255, 0.6)'
                  : '1px solid rgba(255, 255, 255, 0.2)',
                outline: 'none',
                cursor: 'pointer',
                padding: '0.65rem 1.25rem',
                borderRadius: '18px',
                fontSize: '0.92rem',
                fontWeight: 700,
                color: activeSubSection === 'TRANSACTION' ? '#065F46' : '#ffffff',
                display: 'flex',
                alignItems: 'center',
                gap: '0.65rem',
                backdropFilter: 'blur(12px)',
                WebkitBackdropFilter: 'blur(12px)',
                transition: 'all 220ms cubic-bezier(0.4, 0, 0.2, 1)',
                transform: 'translateY(0)',
                boxShadow: activeSubSection === 'TRANSACTION'
                  ? '0 4px 16px rgba(255, 255, 255, 0.15), inset 0 1px 0 rgba(255, 255, 255, 0.4)'
                  : '0 1px 4px rgba(0, 0, 0, 0.1)'
              }}
            >
              <Zap size={18} style={{ color: activeSubSection === 'TRANSACTION' ? '#10B981' : 'rgba(255, 255, 255, 0.9)', flexShrink: 0 }} />
              <span>Transaction Controls</span>
              <span
                style={{
                  fontSize: '0.73rem',
                  padding: '0.15rem 0.6rem',
                  borderRadius: '9999px',
                  backgroundColor: activeSubSection === 'TRANSACTION' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(255, 255, 255, 0.25)',
                  color: activeSubSection === 'TRANSACTION' ? '#047857' : '#ffffff',
                  fontWeight: 800,
                  border: activeSubSection === 'TRANSACTION' ? '1px solid rgba(16, 185, 129, 0.15)' : '1px solid rgba(255, 255, 255, 0.15)'
                }}
              >
                {transactionControls.length}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Detail Modal / Screen Override */}
      {selectedControlId ? (
        <div className="animate-fade-in">

          {/* Loading State */}
          {detailLoading && (
            <div className="glass-panel" style={{ padding: '2rem 1.5rem', textAlign: 'center', marginBottom: '1.5rem' }}>
              <ContentLoadingState
                title="Loading Control Details..."
                subtitle="Querying continuous monitoring incidents and configuration from Oracle Fusion..."
              />
            </div>
          )}

          {/* Error State */}
          {detailError && !detailLoading && (
            <div className="glass-panel" style={{ padding: '2rem', textAlign: 'center', borderLeft: '4px solid var(--accent-red)', marginBottom: '1.5rem' }}>
              <AlertCircle size={36} style={{ color: 'var(--accent-red)', marginBottom: '0.75rem' }} />
              <h3 style={{ fontSize: '1.15rem', fontWeight: 600, color: 'var(--accent-red)', marginBottom: '0.4rem' }}>
                {detailError}
              </h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
                The backend request to the Oracle Fusion FSCM REST endpoint encountered an issue.
              </p>
              <button
                onClick={() => handleOpenDetail(selectedControlId, true)}
                className="btn btn-primary"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem' }}
              >
                <RefreshCw size={14} /> Retry Request
              </button>
            </div>
          )}

          {/* Populated Control Detail */}
          {selectedControlDetail && !detailLoading && (
            <div>
              {/* Header Card */}
              <div className="glass-panel" style={{ padding: '1.75rem', marginBottom: '1.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '0.75rem' }}>
                  <div>
                    <h2 style={{ fontSize: '1.35rem', fontWeight: 700, fontFamily: 'var(--font-header)', color: 'var(--text-primary)', margin: 0 }}>
                      {selectedControlDetail.name}
                    </h2>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Continuous Incidents</span>
                    <span style={{
                      fontSize: '1.6rem',
                      fontWeight: 800,
                      color: (incidentsTotalCount !== undefined && incidentsTotalCount !== null ? incidentsTotalCount : (selectedControlDetail.incidentCount ?? 0)) > 0 ? 'var(--accent-red)' : 'var(--accent-green)'
                    }}>
                      {incidentsTotalCount !== undefined && incidentsTotalCount !== null
                        ? Number(incidentsTotalCount).toLocaleString()
                        : (incidentsCountLoading
                          ? 'Calculating...'
                          : (selectedControlDetail.incidentCount !== undefined && selectedControlDetail.incidentCount !== null
                            ? Number(selectedControlDetail.incidentCount).toLocaleString()
                            : 'Calculating...'))}
                    </span>
                    {incidentsCountLoading && (
                      <span style={{ fontSize: '0.72rem', color: 'var(--accent-blue)', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.25rem', marginTop: '0.2rem' }}>
                        <RefreshCw size={11} className="animate-spin" /> Fetching total...
                      </span>
                    )}
                  </div>
                </div>

                {selectedControlDetail.description && (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: '1.5', margin: '0.75rem 0 0 0', borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem' }}>
                    {selectedControlDetail.description}
                  </p>
                )}
              </div>

              {/* Control Full Metadata Grid */}
              <div className="glass-panel" style={{ padding: '1.75rem', marginBottom: '1.5rem' }}>
                <h3 style={{ fontSize: '1.1rem', fontWeight: 600, fontFamily: 'var(--font-header)', marginBottom: '1.25rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Scale size={18} style={{ color: 'var(--accent-gold)' }} />
                  Control Configuration Details
                </h3>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem' }}>
                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Control ID</span>
                    <strong style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>{renderFieldVal(selectedControlDetail.id)}</strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Control Name</span>
                    <strong style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>{renderFieldVal(selectedControlDetail.name)}</strong>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Control Type</span>
                    <span style={{ color: 'var(--text-primary)', fontSize: '0.9rem', fontWeight: 600 }}>
                      {formatControlTypeName(selectedControlDetail.type)}
                    </span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: '0.5rem' }}>
                      ({formatSecondaryTypeBadge(selectedControlDetail.type)})
                    </span>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Priority</span>
                    <span style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>{renderFieldVal(selectedControlDetail.enforcementType)}</span>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Status</span>
                    <span style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>{renderFieldVal(selectedControlDetail.status)}</span>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>State</span>
                    <span style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>{renderFieldVal(selectedControlDetail.state || selectedControlDetail.stateCode)}</span>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Last Run Date</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{formatOracleDate(selectedControlDetail.lastRunDate)}</span>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Last Updated Date</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{formatOracleDate(selectedControlDetail.lastUpdateDate)}</span>
                  </div>

                  <div>
                    <div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Latest Job ID</span>
                      <code style={{ fontSize: '0.85rem', color: 'var(--text-primary)' }}>{renderFieldVal(selectedControlDetail.latestJobId)}</code>
                    </div>

                    <div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Created By</span>
                      <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{renderFieldVal(selectedControlDetail.createdBy)}</span>
                    </div>

                    <div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Creation Date</span>
                      <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{formatOracleDate(selectedControlDetail.creationDate)}</span>
                    </div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Last Updated By</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{renderFieldVal(selectedControlDetail.lastUpdatedBy)}</span>
                  </div>

                  <div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Scheduled By</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{renderFieldVal(selectedControlDetail.scheduledBy)}</span>
                  </div>
                </div>
              </div>

              {/* Incidents Table Panel with True Pagination */}
              <div className="glass-panel" style={{ padding: '1.75rem', position: 'relative' }}>
                {/* Header Row with Title, Badge, Pagination Controls & Actions */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.25rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <h3 style={{ fontSize: '1.1rem', fontWeight: 600, fontFamily: 'var(--font-header)', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <AlertCircle size={18} style={{ color: 'var(--accent-red)' }} />
                      Continuous Monitoring Incidents
                    </h3>
                    <span
                      className="badge"
                      style={{
                        fontSize: '0.75rem',
                        backgroundColor: isServerFiltered ? 'rgba(59, 130, 246, 0.12)' : 'var(--bg-secondary)',
                        border: isServerFiltered ? '1px solid rgba(59, 130, 246, 0.35)' : '1px solid var(--border-color)',
                        color: isServerFiltered ? '#60A5FA' : 'var(--text-secondary)'
                      }}
                    >
                      {isServerFiltered ? (
                        incidentsList.length > 0 ? (
                          <>
                            Showing {(incidentPage - 1) * incidentPageSize + 1}–{(incidentPage - 1) * incidentPageSize + incidentsList.length}
                            {` of ${(filteredTotalCount ?? incidentsList.length).toLocaleString()} matching`}
                            {incidentsTotalCount !== undefined ? ` (${incidentsTotalCount.toLocaleString()} total)` : ''}
                          </>
                        ) : (
                          `0 matching${incidentsTotalCount !== undefined ? ` (${incidentsTotalCount.toLocaleString()} total)` : ''}`
                        )
                      ) : incidentsList.length > 0 ? (
                        <>
                          Showing {(incidentPage - 1) * incidentPageSize + 1}–{(incidentPage - 1) * incidentPageSize + incidentsList.length}
                          {incidentsTotalCount !== undefined ? ` of ${incidentsTotalCount.toLocaleString()}` : (incidentsHasMore ? ' of many' : '')}
                        </>
                      ) : (
                        '0 incidents'
                      )}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    {renderIncidentPageSizeSelect('top')}
                    {renderIncidentPaginationButtons()}

                    <button
                      type="button"
                      onClick={handleToggleFilterPanel}
                      className="btn btn-primary"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.45rem',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        padding: '0.42rem 0.95rem',
                        background: isFilterPanelOpen || activeIncidentFilterCount > 0
                          ? 'linear-gradient(135deg, #1D4ED8, #4338CA)'
                          : 'linear-gradient(135deg, #2563EB, #4F46E5)',
                        color: '#FFFFFF',
                        border: isFilterPanelOpen || activeIncidentFilterCount > 0
                          ? '1px solid #3730A3'
                          : '1px solid #2563EB',
                        boxShadow: isFilterPanelOpen || activeIncidentFilterCount > 0
                          ? '0 0 0 3px rgba(59, 130, 246, 0.28), 0 4px 12px rgba(37, 99, 235, 0.35)'
                          : '0 2px 8px rgba(37, 99, 235, 0.28)'
                      }}
                      title={
                        isFilterPanelOpen
                          ? 'Close Search & Filters panel and restore app sidebar'
                          : 'Collapse sidebar and open Oracle-style Search & Filters panel'
                      }
                    >
                      <Search size={14} />
                      <span>Search &amp; Filters</span>
                      {activeIncidentFilterCount > 0 && (
                        <span
                          style={{
                            backgroundColor: 'rgba(255, 255, 255, 0.25)',
                            color: '#fff',
                            borderRadius: '999px',
                            padding: '0.05rem 0.45rem',
                            fontSize: '0.7rem',
                            fontWeight: 700
                          }}
                        >
                          {activeIncidentFilterCount}
                        </span>
                      )}
                    </button>

                    {isServerFiltered && (
                      <button
                        type="button"
                        onClick={handleRemoveAllIncidentFilters}
                        disabled={incidentsLoading}
                        className="btn btn-secondary"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.4rem',
                          fontSize: '0.8rem',
                          padding: '0.4rem 0.85rem',
                          borderColor: 'rgba(245, 158, 11, 0.45)',
                          color: '#FBBF24'
                        }}
                        title={
                          preFilterSnapshot
                            ? `Clear filters and return to page ${preFilterSnapshot.page}`
                            : 'Clear all incident filters'
                        }
                      >
                        <RotateCcw size={13} />
                        <span>Remove Filters</span>
                      </button>
                    )}

                    <button
                      onClick={handleRefreshIncidents}
                      disabled={incidentsLoading || incidentsCountLoading}
                      className="btn btn-secondary"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.8rem', padding: '0.4rem 0.85rem' }}
                      title="Refresh current page and count from Oracle Fusion"
                    >
                      <RefreshCw size={13} className={incidentsLoading || incidentsCountLoading ? 'animate-spin' : ''} />
                      Refresh Incidents
                    </button>

                    {/* Text Wrap Toggle */}
                    <button
                      type="button"
                      onClick={() => setIncidentWrapText(prev => !prev)}
                      className={`btn ${incidentWrapText ? 'btn-primary' : 'btn-secondary'}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        fontSize: '0.8rem',
                        padding: '0.4rem 0.85rem'
                      }}
                      title={incidentWrapText ? 'Switch to compact single-line view' : 'Wrap cells to show full text without truncation'}
                    >
                      <AlignLeft size={14} />
                      <span>{incidentWrapText ? 'Wrap: Full Text' : 'Wrap: Compact'}</span>
                    </button>

                    {/* Incidents Columns Customizer Dropdown (same functionality as controls table) */}
                    <div style={{ position: 'relative' }} ref={incidentColumnsRef}>
                      <button
                        onClick={() => setIsIncidentColumnsOpen(prev => !prev)}
                        className="btn btn-secondary"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', padding: '0.4rem 0.85rem' }}
                        title="Customize incidents table columns"
                      >
                        <Columns size={14} />
                        <span>Columns</span>
                        <ChevronDown size={13} />
                      </button>

                      {isIncidentColumnsOpen && (
                        <div
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: '110%',
                            width: '260px',
                            backgroundColor: 'var(--bg-primary)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '8px',
                            boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.4)',
                            padding: '0.75rem',
                            zIndex: 50
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                              Visible Columns ({visibleIncidentKeys.size}/{currentIncidentColumns.length})
                            </span>
                            <button
                              onClick={resetIncidentColumns}
                              style={{ background: 'none', border: 'none', color: 'var(--accent-gold)', fontSize: '0.72rem', cursor: 'pointer', padding: 0 }}
                              title="Reset to default columns"
                            >
                              Reset
                            </button>
                          </div>

                          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.65rem' }}>
                            <button
                              onClick={selectAllIncidentColumns}
                              style={{ flex: 1, background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '4px', fontSize: '0.72rem', padding: '0.25rem', color: 'var(--text-secondary)', cursor: 'pointer' }}
                            >
                              Select All
                            </button>
                            <button
                              onClick={clearAllIncidentColumns}
                              style={{ flex: 1, background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '4px', fontSize: '0.72rem', padding: '0.25rem', color: 'var(--text-secondary)', cursor: 'pointer' }}
                            >
                              Clear All
                            </button>
                          </div>

                          <div style={{ maxHeight: '280px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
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

                    {/* Incidents Enterprise Export Control */}
                    <div id="export-incidents-container">
                      <EnterpriseExportControl
                        filename={`${isTxControl ? 'transaction_control' : 'access_control'}_${selectedControlDetail.id}_incidents`}
                        sheetName="Incidents"
                        reportTitle={`${selectedControlDetail.name} (${selectedControlDetail.id}) - Continuous Monitoring Incidents`}
                        dataSource={dataSource || (environmentMode === 'ORACLE_FUSION' ? 'Live Oracle Fusion API' : 'Sample Data')}
                        entityName="Incidents"
                        categoryLabel={isTxControl ? 'Transaction Control Incidents' : 'Access Control Incidents'}
                        buttonText="Export Excel"
                        currentPageData={incidentsList}
                        filteredCount={filteredTotalCount ?? (isServerFiltered ? incidentsList.length : (incidentsTotalCount ?? incidentsList.length))}
                        totalCount={incidentsTotalCount ?? incidentsList.length}
                        availableColumns={incidentExportColumns}
                        appliedFilters={incidentAppliedFiltersList}
                        onFetchScopeData={handleFetchIncidentExportData}
                      />
                    </div>
                  </div>
                </div>

                {/* Side-by-side Filter Rail + Continuous Monitoring Table Workspace */}
                <div style={{ display: 'flex', gap: '1.25rem', alignItems: 'flex-start' }}>
                  {isFilterPanelOpen && (
                    <IncidentFilterPanel
                      isTxControl={isTxControl}
                      draftFilters={draftFilters}
                      appliedFilters={appliedFilters}
                      facets={incidentFacets}
                      facetsLoading={facetsLoading}
                      activeSavedSearchId={activeSavedSearchId}
                      preFilterPage={preFilterSnapshot?.page ?? null}
                      loading={incidentsLoading}
                      onChangeDraft={setDraftFilters}
                      onSelectSavedSearch={handleSelectSavedSearch}
                      onApply={handleApplyIncidentFilters}
                      onRemoveAll={handleRemoveAllIncidentFilters}
                      onClose={handleToggleFilterPanel}
                    />
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    {/* Initial Loading State (when unfiltered and no prior table rendered) */}
                    {incidentsLoading && incidentsList.length === 0 && !isServerFiltered && (
                      <div style={{ padding: '2rem 1.5rem', textAlign: 'center' }}>
                        <ContentLoadingState
                          title={`Retrieving first ${incidentPageSize} incidents from Oracle Fusion...`}
                          subtitle={`Querying endpoint with offset=${(incidentPage - 1) * incidentPageSize}&limit=${incidentPageSize}`}
                        />
                      </div>
                    )}

                    {/* Error State */}
                    {incidentsError && incidentsList.length === 0 && (
                      <div style={{ padding: '2rem 1.5rem', textAlign: 'center', borderLeft: '4px solid var(--accent-red)' }}>
                        <AlertCircle size={28} style={{ color: 'var(--accent-red)', marginBottom: '0.5rem' }} />
                        <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--accent-red)', marginBottom: '0.25rem' }}>
                          {incidentsError}
                        </div>
                        <button
                          onClick={() => loadIncidentsPage(selectedControlId, incidentPage, incidentPageSize, appliedFilters)}
                          className="btn btn-primary"
                          style={{ marginTop: '0.75rem', fontSize: '0.8rem' }}
                        >
                          <RefreshCw size={13} /> Retry
                        </button>
                      </div>
                    )}

                    {/* Truly Unfiltered Empty State */}
                    {!incidentsLoading && !incidentsError && incidentsList.length === 0 && !isServerFiltered && !isFilterPanelOpen && (
                      <div style={{ padding: '2.5rem 1.5rem', textAlign: 'center' }}>
                        <CheckCircle2 size={32} style={{ color: 'var(--accent-green)', marginBottom: '0.5rem' }} />
                        <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.25rem' }}>
                          No continuous monitoring incidents found for this control.
                        </div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          Oracle Fusion returned zero incident records for control {selectedControlDetail.id}.
                        </div>
                      </div>
                    )}

                    {/* Incident Analytics & Table Workspace (stays visible for 0-match filtered results) */}
                    {(incidentsList.length > 0 || isServerFiltered || (isFilterPanelOpen && !incidentsError)) && (
                      <div>
                        {/* 1. Incident Status Analytics (Donut Pie Chart & Bar Graph Toggle) */}
                        <div
                          className="glass-panel"
                          style={{
                            padding: '1.25rem 1.5rem',
                            marginBottom: '1.25rem',
                            border: '1px solid var(--border-color)',
                            backgroundColor: 'var(--bg-secondary)',
                            borderRadius: '10px'
                          }}
                        >
                          {/* Top Header Row with Chart Title, Subtitle and Pie/Bar Toggle */}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.25rem' }}>
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <PieChart size={17} style={{ color: 'var(--accent-blue)' }} />
                                <h4 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                                  Incident Status Distribution
                                </h4>
                              </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                              {/* Active Filter Clear Pill */}
                              {incidentStatusFilter !== 'ALL' && (
                                <button
                                  type="button"
                                  onClick={() => setIncidentStatusFilter('ALL')}
                                  className="btn btn-secondary"
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.35rem',
                                    fontSize: '0.75rem',
                                    padding: '0.25rem 0.6rem',
                                    color: 'var(--accent-gold)',
                                    borderColor: 'var(--accent-gold)'
                                  }}
                                  title="Clear status filter and show all records"
                                >
                                  <X size={12} /> Clear Filter ({incidentStatusFilter})
                                </button>
                              )}

                            </div>
                          </div>

                          {/* Donut Pie Chart with 4 Lifecycle Status Cards */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1.75rem' }}>
                            {/* Left: Interactive SVG Donut Chart */}
                            {(() => {
                              const radius = 45;
                              const circumference = 2 * Math.PI * radius; // ~282.743
                              let accOffset = 0;
                              const activeHoveredItem = hoveredStatusKey ? incidentStatusStats.items.find(i => i.key === hoveredStatusKey) : null;

                              return (
                                <div style={{ position: 'relative', width: '150px', height: '150px', flexShrink: 0, margin: '0 auto' }}>
                                  <svg viewBox="0 0 120 120" style={{ transform: 'rotate(-90deg)', width: '100%', height: '100%', overflow: 'visible' }}>
                                    {/* Background neutral track */}
                                    <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--border-color)" strokeWidth={13} opacity={0.5} />

                                    {/* Status Segments */}
                                    {incidentStatusStats.items.map(seg => {
                                      if (seg.pct <= 0) return null;
                                      const dash = (seg.pct / 100) * circumference;
                                      const offset = -accOffset;
                                      accOffset += dash;
                                      const isHovered = hoveredStatusKey === seg.key;
                                      const isFiltered = appliedFilters.statuses.includes(seg.key);

                                      return (
                                        <circle
                                          key={seg.key}
                                          cx="60"
                                          cy="60"
                                          r={radius}
                                          fill="none"
                                          stroke={seg.color}
                                          strokeWidth={isHovered ? 16 : 13}
                                          strokeDasharray={`${dash} ${circumference - dash}`}
                                          strokeDashoffset={offset}
                                          style={{
                                            transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                                            cursor: 'pointer',
                                            filter: isHovered
                                              ? `drop-shadow(0 0 6px ${seg.color})`
                                              : isFiltered ? `drop-shadow(0 0 4px ${seg.color})` : 'none',
                                            opacity: hoveredStatusKey !== null
                                              ? (isHovered ? 1 : 0.4)
                                              : (appliedFilters.statuses.length > 0 ? (isFiltered ? 1 : 0.45) : 1)
                                          }}
                                          onMouseEnter={() => setHoveredStatusKey(seg.key)}
                                          onMouseLeave={() => setHoveredStatusKey(null)}
                                          onClick={() => handleToggleStatusCard(seg.key)}
                                        />
                                      );
                                    })}
                                  </svg>

                                  {/* Center Total & Lifecycle Label */}
                                  <div
                                    style={{
                                      position: 'absolute',
                                      inset: 0,
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      pointerEvents: 'none',
                                      textAlign: 'center'
                                    }}
                                  >
                                    <span style={{ fontSize: '1.25rem', fontWeight: 800, color: activeHoveredItem ? activeHoveredItem.color : 'var(--text-primary)', lineHeight: 1.1 }}>
                                      {activeHoveredItem ? activeHoveredItem.count.toLocaleString() : incidentStatusStats.total.toLocaleString()}
                                    </span>
                                    <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginTop: '0.15rem' }}>
                                      {activeHoveredItem ? activeHoveredItem.label : 'Incidents'}
                                    </span>
                                  </div>
                                </div>
                              );
                            })()}

                            {/* Right: 4 Interactive Lifecycle Status Cards */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: '0.85rem', flex: 1, minWidth: 'min(100%, 200px)' }}>
                              {incidentStatusStats.items.map(st => {
                                const isSelected = appliedFilters.statuses.includes(st.key);
                                const isHovered = hoveredStatusKey === st.key;
                                const IconComponent = st.icon;

                                return (
                                  <div
                                    key={st.key}
                                    onClick={() => handleToggleStatusCard(st.key)}
                                    onMouseEnter={() => setHoveredStatusKey(st.key)}
                                    onMouseLeave={() => setHoveredStatusKey(null)}
                                    style={{
                                      padding: '0.85rem 1rem',
                                      backgroundColor: isSelected ? st.bg : (isHovered ? 'var(--bg-primary)' : 'var(--bg-primary)'),
                                      border: isSelected ? `2px solid ${st.color}` : (isHovered ? `1px solid ${st.color}` : '1px solid var(--border-color)'),
                                      borderRadius: '8px',
                                      cursor: 'pointer',
                                      transition: 'all 0.2s ease',
                                      boxShadow: isSelected ? `0 0 12px ${st.color}35` : 'none',
                                      position: 'relative'
                                    }}
                                    title={`${st.description} - Click to filter across all incidents`}
                                  >
                                    {/* Status Name + Icon + Pill */}
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                        <IconComponent size={14} style={{ color: st.color }} />
                                        <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                          {st.label}
                                        </span>
                                      </div>
                                      <span
                                        className="badge"
                                        style={{
                                          fontSize: '0.7rem',
                                          fontWeight: 600,
                                          backgroundColor: st.bg,
                                          color: st.color,
                                          border: `1px solid ${st.border}`
                                        }}
                                      >
                                        {st.pct.toFixed(1)}%
                                      </span>
                                    </div>

                                    {/* Big Count */}
                                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                                      <span style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                                        {st.count.toLocaleString()}
                                      </span>
                                      {isSelected && (
                                        <span style={{ fontSize: '0.68rem', fontWeight: 700, color: st.color }}>
                                          ACTIVE FILTER
                                        </span>
                                      )}
                                    </div>

                                    {/* Mini Progress Bar Indicator */}
                                    <div style={{ width: '100%', height: '4px', backgroundColor: 'var(--border-color)', borderRadius: '2px', marginTop: '0.55rem', overflow: 'hidden' }}>
                                      <div
                                        style={{
                                          height: '100%',
                                          width: `${Math.max(st.pct, st.count > 0 ? 3 : 0)}%`,
                                          backgroundColor: st.color,
                                          borderRadius: '2px',
                                          transition: 'width 0.4s ease'
                                        }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>

                          {/* Active PostgreSQL Filter Summary & Chips */}
                          {isServerFiltered && activeIncidentChips.length > 0 && (
                            <div
                              style={{
                                marginTop: '1rem',
                                padding: '0.65rem 0.9rem',
                                backgroundColor: 'rgba(59, 130, 246, 0.08)',
                                border: '1px solid rgba(59, 130, 246, 0.25)',
                                borderRadius: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: '0.6rem',
                                fontSize: '0.8rem',
                                color: 'var(--text-primary)'
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
                                <Filter size={13} style={{ color: 'var(--accent-blue)', flexShrink: 0 }} />
                                <span style={{ color: 'var(--text-secondary)', marginRight: '0.2rem' }}>
                                  Matching <strong>{(filteredTotalCount ?? incidentsList.length).toLocaleString()}</strong>
                                  {incidentsTotalCount !== undefined ? ` of ${incidentsTotalCount.toLocaleString()}` : ''}:
                                </span>
                                {activeIncidentChips.map((chip) => (
                                  <span
                                    key={`${chip.key}-${chip.valueLabel}`}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '0.35rem',
                                      padding: '0.18rem 0.55rem',
                                      borderRadius: '999px',
                                      backgroundColor: 'rgba(59, 130, 246, 0.16)',
                                      border: '1px solid rgba(59, 130, 246, 0.35)',
                                      fontSize: '0.74rem',
                                      color: 'var(--text-primary)'
                                    }}
                                  >
                                    <span style={{ color: 'var(--text-muted)' }}>{chip.label}:</span>
                                    <strong>{chip.valueLabel}</strong>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveSingleFilterChip(chip)}
                                      title={`Remove ${chip.label} filter`}
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        padding: 0,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        color: 'var(--text-secondary)',
                                        cursor: 'pointer'
                                      }}
                                    >
                                      <X size={12} />
                                    </button>
                                  </span>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={handleRemoveAllIncidentFilters}
                                className="btn btn-secondary"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.35rem',
                                  fontSize: '0.75rem',
                                  padding: '0.25rem 0.65rem',
                                  borderColor: 'rgba(245, 158, 11, 0.45)',
                                  color: '#FBBF24'
                                }}
                              >
                                <RotateCcw size={12} />
                                <span>
                                  Remove Filters
                                  {preFilterSnapshot ? ` (Return to Page ${preFilterSnapshot.page})` : ''}
                                </span>
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Non-horizontally-scrolling wrapper so loader & zero-match state remain centered */}
                        <div style={{ position: 'relative' }}>
                          {incidentsLoading && (
                            <div
                              style={{
                                position: 'absolute',
                                inset: 0,
                                backgroundColor: 'rgba(10, 15, 29, 0.72)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                zIndex: 10,
                                backdropFilter: 'blur(2px)',
                                borderRadius: '8px',
                                minHeight: '200px'
                              }}
                            >
                              <ContentLoadingState
                                title={
                                  isServerFiltered
                                    ? `Filtering incidents (Page ${incidentPage})...`
                                    : `Loading page ${incidentPage} (${incidentPageSize} rows)...`
                                }
                                subtitle="Loading incident records"
                              />
                            </div>
                          )}

                          {!incidentsLoading && filteredIncidents.length === 0 ? (
                            <div
                              style={{
                                textAlign: 'center',
                                padding: '3rem 1.5rem',
                                backgroundColor: 'var(--bg-secondary)',
                                border: '1px solid var(--border-color)',
                                borderRadius: '8px',
                                color: 'var(--text-muted)'
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6rem' }}>
                                <AlertCircle size={26} style={{ color: 'var(--accent-gold)' }} />
                                <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                                  No incidents match the selected filters.
                                </div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', maxWidth: '460px' }}>
                                  Try adjusting your search criteria in the filter panel or remove filters to restore your previous page.
                                </div>
                                <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.4rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                                  {isServerFiltered && (
                                    <button
                                      type="button"
                                      onClick={handleRemoveAllIncidentFilters}
                                      className="btn btn-primary"
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem' }}
                                    >
                                      <RotateCcw size={13} />
                                      <span>
                                        Remove Filters
                                        {preFilterSnapshot ? ` (Return to Page ${preFilterSnapshot.page})` : ''}
                                      </span>
                                    </button>
                                  )}
                                  {!isFilterPanelOpen && (
                                    <button
                                      type="button"
                                      onClick={handleToggleFilterPanel}
                                      className="btn btn-secondary"
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem' }}
                                    >
                                      <Filter size={13} />
                                      <span>Open Search &amp; Filters</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          ) : (
                            <>
                            {/* Top-of-Table Pagination Bar */}
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: '0.75rem',
                                marginBottom: '0.75rem',
                                padding: '0.6rem 0.85rem',
                                backgroundColor: 'var(--bg-secondary)',
                                border: '1px solid var(--border-color)',
                                borderRadius: '8px'
                              }}
                            >
                              {renderIncidentPageSizeSelect('table-top')}
                              {renderIncidentPaginationButtons()}
                            </div>

                            <div className="table-container" style={{ margin: 0, overflowX: 'auto', position: 'relative' }}>
                              <table className="enterprise-table" style={{ width: '100%', minWidth: visibleIncidentKeys.size > 10 ? '2200px' : '100%' }}>
                                <thead>
                                  <tr>
                                    {currentIncidentColumns.filter(c => showInc(c.key)).map(c => (
                                      <th
                                        key={c.key}
                                        style={c.stickyLeft
                                          ? { position: 'sticky', left: 0, zIndex: 3, backgroundColor: 'var(--bg-secondary)', minWidth: c.minWidth, boxShadow: '2px 0 5px rgba(0,0,0,0.1)' }
                                          : { minWidth: c.minWidth, ...((c.key === 'priority' || c.key === 'numberOfOccurrences') ? { textAlign: 'center' as const } : {}) }}
                                      >
                                        {c.label.toUpperCase()}
                                      </th>
                                    ))}
                                    <th style={{ position: 'sticky', right: 0, zIndex: 3, backgroundColor: 'var(--bg-secondary)', minWidth: '110px', whiteSpace: 'nowrap', textAlign: 'center', boxShadow: '-2px 0 5px rgba(0,0,0,0.1)' }}>Action</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {filteredIncidents.map((inc: any, idx: number) => (
                                    <tr key={inc.id || idx}>
                                      {currentIncidentColumns
                                        .filter(c => showInc(c.key))
                                        .map(col => renderIncidentCell(inc, col.key))}
                                      <td style={{ position: 'sticky', right: 0, zIndex: 2, backgroundColor: 'var(--bg-primary)', textAlign: 'center', whiteSpace: 'nowrap', boxShadow: '-2px 0 5px rgba(0,0,0,0.1)' }}>
                                        <button
                                          onClick={() => setViewingIncident(inc)}
                                          className="btn btn-secondary"
                                          style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '0.35rem',
                                            fontSize: '0.75rem',
                                            padding: '0.3rem 0.65rem',
                                            whiteSpace: 'nowrap',
                                            flexShrink: 0
                                          }}
                                          title="View complete Oracle incident record"
                                        >
                                          <Eye size={13} style={{ flexShrink: 0 }} /> View
                                        </button>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            </>
                          )}
                        </div>

                        {/* Bottom Pagination Bar */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: '1rem',
                            marginTop: '1.25rem',
                            paddingTop: '1rem',
                            borderTop: '1px solid var(--border-color)'
                          }}
                        >
                          {renderIncidentPageSizeSelect('bottom')}
                          {renderIncidentPaginationButtons()}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Incident Details Modal (Drawer/Modal View) */}
              {viewingIncident && (
                <div
                  style={{
                    position: 'fixed',
                    inset: 0,
                    backgroundColor: 'rgba(0, 0, 0, 0.75)',
                    zIndex: 9999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '1.5rem',
                    backdropFilter: 'blur(4px)'
                  }}
                  onClick={() => setViewingIncident(null)}
                >
                  <div
                    className="glass-panel"
                    style={{
                      maxWidth: '780px',
                      width: '100%',
                      maxHeight: '90vh',
                      overflowY: 'auto',
                      backgroundColor: 'var(--bg-primary)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '12px',
                      padding: '1.75rem',
                      boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)'
                    }}
                    onClick={e => e.stopPropagation()}
                  >
                    {/* Modal Header */}
                    {(() => {
                      const isViewingTx = isTxControl || isTransactionControl(getIncidentAttr(viewingIncident, 'controlType')) || isTransactionControl(viewingIncident?.raw?.ControlType);
                      const resultId = getIncidentAttr(viewingIncident, 'resultId');
                      const statusVal = getIncidentAttr(viewingIncident, 'status') || 'Assigned';
                      const stateVal = getIncidentAttr(viewingIncident, 'state') || 'In Investigation';
                      const viewingGroupingRaw = getIncidentAttr(viewingIncident, 'groupingValue');
                      const parsedGrouping = parseGroupingValueTokens(viewingGroupingRaw);

                      return (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '1rem' }}>
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.35rem', flexWrap: 'wrap' }}>
                                <span className="badge badge-gold" style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                                  Result ID #{resultId}
                                </span>
                                <span className="badge" style={{ fontSize: '0.72rem' }}>
                                  {statusVal}
                                </span>
                                <span className="badge badge-gold" style={{ fontSize: '0.72rem' }}>
                                  {stateVal}
                                </span>
                                <span
                                  className="badge"
                                  style={{
                                    fontSize: '0.72rem',
                                    backgroundColor: isViewingTx ? 'rgba(16, 185, 129, 0.12)' : 'rgba(139, 92, 246, 0.12)',
                                    color: isViewingTx ? '#34D399' : '#A78BFA',
                                    border: isViewingTx ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(139, 92, 246, 0.3)',
                                    fontWeight: 600
                                  }}
                                >
                                  {isViewingTx ? 'Transaction Control' : 'Access Control'}
                                </span>
                              </div>
                              <h3 style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
                                Oracle Fusion Incident Details
                              </h3>
                            </div>
                            <button
                              onClick={() => setViewingIncident(null)}
                              className="btn btn-secondary"
                              style={{ padding: '0.35rem 0.5rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                              title="Close modal"
                            >
                              <X size={18} />
                            </button>
                          </div>

                          {isViewingTx ? (
                            /* Transaction Control Schema Modal Layout */
                            <>
                              {/* Section 1: Transaction & Grouping Details */}
                              <div style={{ marginBottom: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--accent-blue)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.75rem' }}>
                                  <FileText size={15} /> Transaction & Grouping Details
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '8px' }}>
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Person / Subject</span>
                                    <div>{renderPersonOrInfo(getIncidentAttr(viewingIncident, 'incidentInformation'))}</div>
                                  </div>
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Grouping Value (Expression)</span>
                                    <div style={{ backgroundColor: 'rgba(0,0,0,0.25)', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid var(--border-color)', wordBreak: 'break-all', fontFamily: 'monospace', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                                      {renderFieldVal(viewingGroupingRaw)}
                                    </div>
                                  </div>
                                  {(parsedGrouping.amount || parsedGrouping.date || parsedGrouping.currency || parsedGrouping.personId || parsedGrouping.expenseTypeId) && (
                                    <div style={{ gridColumn: '1 / -1', padding: '0.75rem', backgroundColor: 'rgba(59, 130, 246, 0.06)', borderRadius: '6px', border: '1px solid rgba(59, 130, 246, 0.25)' }}>
                                      <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: '#60A5FA', fontWeight: 700, display: 'block', marginBottom: '0.5rem' }}>
                                        Parsed Grouping Criteria (5 Composite Attributes)
                                      </span>
                                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
                                        <div>
                                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block' }}>Expense Details.Amount</span>
                                          <strong style={{ fontSize: '0.9rem', color: '#34D399', fontFamily: 'monospace' }}>
                                            {parsedGrouping.amount ? (parsedGrouping.currency ? `${parsedGrouping.currency} ${Number(parsedGrouping.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : Number(parsedGrouping.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })) : '-'}
                                          </strong>
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block' }}>Expense Details.Date</span>
                                          <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                            {parsedGrouping.date || '-'}
                                          </span>
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block' }}>Reimbursement Currency</span>
                                          <span className="badge badge-gold" style={{ fontSize: '0.72rem', fontWeight: 700 }}>
                                            {parsedGrouping.currency || '-'}
                                          </span>
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block' }}>Person Identifier</span>
                                          <span style={{ fontSize: '0.82rem', fontFamily: 'monospace', color: 'var(--text-primary)', fontWeight: 600 }}>
                                            {parsedGrouping.personId || '-'}
                                          </span>
                                        </div>
                                        <div>
                                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block' }}>Expense Type ID</span>
                                          <span style={{ fontSize: '0.82rem', fontFamily: 'monospace', color: 'var(--text-primary)', fontWeight: 600 }}>
                                            {parsedGrouping.expenseTypeId || '-'}
                                          </span>
                                        </div>
                                      </div>
                                    </div>
                                  )}
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Group (Result Group)</span>
                                    <strong style={{ fontSize: '0.88rem', color: '#34D399' }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'group'))}
                                    </strong>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Control Type</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(formatControlTypeName(getIncidentAttr(viewingIncident, 'controlType')))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Priority</span>
                                    <span className="badge" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'priority'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Number of Occurrences</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'numberOfOccurrences'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Investigator</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'investigator'))}
                                    </span>
                                  </div>
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Control Name</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'controlName'))}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Section 2: Lifecycle & Audit Metadata */}
                              <div style={{ marginBottom: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--accent-green)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.75rem' }}>
                                  <Clock size={15} /> Incident Lifecycle & Audit Metadata
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '8px' }}>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Incident Version</span>
                                    <span className="badge" style={{ fontSize: '0.75rem' }}>
                                      v{renderFieldVal(getIncidentAttr(viewingIncident, 'incidentVersion'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Creation Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'creationDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Created By</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'createdBy'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Last Update Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'lastUpdatedDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Last Updated By</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'lastUpdatedBy'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Revision Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'revisionDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Last Run Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'lastRunDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Closed Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'closedDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Data Source</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'dataSource'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Attachments</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'attachments') || 'None')}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Comments</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'comments') || 'None')}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </>
                          ) : (
                            /* Access Control Schema Modal Layout */
                            <>
                              {/* Section 1: User Information */}
                              <div style={{ marginBottom: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--accent-blue)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.75rem' }}>
                                  <User size={15} /> User Information
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '8px' }}>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Global User</span>
                                    <strong style={{ fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'globalUser'))}
                                    </strong>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>User First Name</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'userFirstName'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>User Last Name</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'userLastName'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Global User ID</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--accent-gold)', fontWeight: 600 }}>
                                      <code>{renderFieldVal(getIncidentAttr(viewingIncident, 'globalUserId'))}</code>
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Section 2: Access & Privilege Details */}
                              <div style={{ marginBottom: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--accent-gold)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.75rem' }}>
                                  <Key size={15} /> Access & Privilege Details
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '8px' }}>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Role</span>
                                    <strong style={{ fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'role'))}
                                    </strong>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Access Entitlement</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'accessEntitlement'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Access Point</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'accessPoint'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Access Point Type</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'accessPointType'))}
                                    </span>
                                  </div>
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Incident Information</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600, lineHeight: 1.5 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'incidentInformation'))}
                                    </span>
                                  </div>
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Incident Information Codes</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--accent-blue)', fontWeight: 600, wordBreak: 'break-all' }}>
                                      <code>{renderFieldVal(getIncidentAttr(viewingIncident, 'incidentInformationCodes'))}</code>
                                    </span>
                                  </div>
                                  <div style={{ gridColumn: '1 / -1' }}>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Conflicting Roles</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'conflictingRoles'))}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Section 3: Incident Metadata & Investigation */}
                              <div style={{ marginBottom: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--accent-green)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.75rem' }}>
                                  <FileText size={15} /> Incident Metadata
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '8px' }}>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Result ID</span>
                                    <code style={{ fontSize: '0.85rem', color: 'var(--accent-gold)', fontWeight: 600 }}>{renderFieldVal(getIncidentAttr(viewingIncident, 'resultId'))}</code>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Control Name</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'controlName'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Control Type</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'controlType'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Priority</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'priority'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Group</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'group'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Investigator</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'investigator'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Comments</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'comments') || 'None')}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Attachments</span>
                                    <span style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'attachments') || 'None')}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Section 4: Audit & Timeline */}
                              <div style={{ marginBottom: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.75rem' }}>
                                  <Clock size={15} /> Audit & Timeline
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '8px' }}>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Creation Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'creationDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Created By</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'createdBy'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Last Run Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'lastRunDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Last Updated Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'lastUpdatedDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Last Updated By</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'lastUpdatedBy'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Closed Date</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {formatOracleDate(getIncidentAttr(viewingIncident, 'closedDate'))}
                                    </span>
                                  </div>
                                  <div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block' }}>Data Source</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                                      {renderFieldVal(getIncidentAttr(viewingIncident, 'dataSource'))}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </>
                          )}
                        </>
                      );
                    })()}

                    {/* Modal Footer */}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '1rem', borderTop: '1px solid var(--border-color)' }}>
                      <button
                        onClick={() => setViewingIncident(null)}
                        className="btn btn-secondary"
                        style={{ padding: '0.45rem 1.25rem', fontSize: '0.85rem' }}
                      >
                        Close
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Main Catalog View with Two Subsections */
        <div>

          {/* Subsection Description Header Banner */}
          <div
            className="glass-panel fy-domain-bar"
            style={{
              padding: '0.85rem 1.25rem',
              marginBottom: '1.5rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderLeft: activeSubSection === 'ACCESS' ? '4px solid #3B82F6' : '4px solid #10B981',
              backgroundColor: 'var(--bg-secondary)'
            }}
          >
            <div>
              <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 700, color: activeSubSection === 'ACCESS' ? '#3B82F6' : '#10B981' }}>
                {activeSubSection === 'ACCESS' ? 'Access Controls Domain (Oracle Type 173)' : 'Transaction Controls Domain (Oracle Type 174)'}
              </span>
              <div style={{ color: 'var(--text-primary)', fontSize: '0.88rem', fontWeight: 500, marginTop: '0.15rem' }}>
                {activeSubSection === 'ACCESS'
                  ? 'Controls that govern access to functions, data, roles, and privileges.'
                  : 'Controls that monitor sensitive or conflicting business transactions.'}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              {activeSubSection === 'ACCESS' && (
                <div role="tablist" aria-label="Domain analytics view" style={{ display: 'inline-flex', gap: '0.6rem' }}>
                  <button className="veyra-pill"
                    type="button"
                    role="tab"
                    aria-selected={domainChartView === 'LIFECYCLE'}
                    onClick={() => setDomainChartView('LIFECYCLE')}
                    onMouseEnter={(e) => {
                      if (domainChartView === 'LIFECYCLE') {
                        e.currentTarget.style.boxShadow = '0 6px 24px rgba(30, 64, 175, 0.4), 0 2px 8px rgba(0, 0, 0, 0.1)';
                      } else {
                        e.currentTarget.style.background = 'linear-gradient(135deg, #BFDBFE 0%, #93C5FD 100%)';
                        e.currentTarget.style.boxShadow = '0 4px 16px rgba(37, 99, 235, 0.25), 0 1px 4px rgba(0, 0, 0, 0.06)';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (domainChartView === 'LIFECYCLE') {
                        e.currentTarget.style.boxShadow = '0 3px 12px rgba(30, 64, 175, 0.3), 0 1px 4px rgba(0, 0, 0, 0.08)';
                      } else {
                        e.currentTarget.style.background = 'linear-gradient(135deg, #DBEAFE 0%, #BFDBFE 100%)';
                        e.currentTarget.style.boxShadow = '0 2px 8px rgba(37, 99, 235, 0.15), 0 1px 3px rgba(0, 0, 0, 0.05)';
                      }
                    }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                      fontSize: '0.78rem', fontWeight: 800, padding: '0.45rem 1rem',
                      borderRadius: '10px', border: 'none', cursor: 'pointer',
                      background: domainChartView === 'LIFECYCLE'
                        ? 'linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)'
                        : 'linear-gradient(135deg, #DBEAFE 0%, #BFDBFE 100%)',
                      color: domainChartView === 'LIFECYCLE' ? '#ffffff' : '#1E3A8A',
                      boxShadow: domainChartView === 'LIFECYCLE'
                        ? '0 3px 12px rgba(30, 64, 175, 0.3), 0 1px 4px rgba(0, 0, 0, 0.08)'
                        : '0 2px 8px rgba(37, 99, 235, 0.15), 0 1px 3px rgba(0, 0, 0, 0.05)',
                      transition: 'all 250ms cubic-bezier(0.4, 0, 0.2, 1)'
                    }}
                    title="Show lifecycle donut charts"
                  >
                    <PieChart size={14} style={{ color: domainChartView === 'LIFECYCLE' ? '#ffffff' : '#1D4ED8', transition: 'color 250ms ease' }} /> Lifecycle View
                  </button>
                  <button className="veyra-pill"
                    type="button"
                    role="tab"
                    aria-selected={domainChartView === 'ANALYTICS'}
                    onClick={() => setDomainChartView('ANALYTICS')}
                    onMouseEnter={(e) => {
                      if (domainChartView === 'ANALYTICS') {
                        e.currentTarget.style.boxShadow = '0 6px 24px rgba(4, 120, 87, 0.4), 0 2px 8px rgba(0, 0, 0, 0.1)';
                      } else {
                        e.currentTarget.style.background = 'linear-gradient(135deg, #A7F3D0 0%, #6EE7B7 100%)';
                        e.currentTarget.style.boxShadow = '0 4px 16px rgba(16, 185, 129, 0.25), 0 1px 4px rgba(0, 0, 0, 0.06)';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (domainChartView === 'ANALYTICS') {
                        e.currentTarget.style.boxShadow = '0 3px 12px rgba(4, 120, 87, 0.3), 0 1px 4px rgba(0, 0, 0, 0.08)';
                      } else {
                        e.currentTarget.style.background = 'linear-gradient(135deg, #D1FAE5 0%, #A7F3D0 100%)';
                        e.currentTarget.style.boxShadow = '0 2px 8px rgba(16, 185, 129, 0.15), 0 1px 3px rgba(0, 0, 0, 0.05)';
                      }
                    }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                      fontSize: '0.78rem', fontWeight: 800, padding: '0.45rem 1rem',
                      borderRadius: '10px', border: 'none', cursor: 'pointer',
                      background: domainChartView === 'ANALYTICS'
                        ? 'linear-gradient(135deg, #10B981 0%, #059669 100%)'
                        : 'linear-gradient(135deg, #D1FAE5 0%, #A7F3D0 100%)',
                      color: domainChartView === 'ANALYTICS' ? '#ffffff' : '#064E3B',
                      boxShadow: domainChartView === 'ANALYTICS'
                        ? '0 3px 12px rgba(4, 120, 87, 0.3), 0 1px 4px rgba(0, 0, 0, 0.08)'
                        : '0 2px 8px rgba(16, 185, 129, 0.15), 0 1px 3px rgba(0, 0, 0, 0.05)',
                      transition: 'all 250ms cubic-bezier(0.4, 0, 0.2, 1)'
                    }}
                    title="Show top violators bar charts for this domain"
                  >
                    <BarChart3 size={14} style={{ color: domainChartView === 'ANALYTICS' ? '#ffffff' : '#047857', transition: 'color 250ms ease' }} /> Incident Analytics
                  </button>
                </div>
              )}
              {lastRefreshed && (
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Catalog synced: {lastRefreshed}
                </span>
              )}
            </div>
          </div>          {/* 3. Dual Analytics Cards: Left = Controls Posture (Active vs Inactive Donut & KPI Cards), Right = Incident Lifecycle (Donut & Status Cards) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 400px), 1fr))',
              gap: '1.25rem',
              marginBottom: '1.75rem',
            }}
          >
            {activeSubSection === 'ACCESS' && domainChartView === 'ANALYTICS' ? (
              <>
                {/* Analytics Card: Top 10 Users (replaces Posture donut) */}
                <div
                  className="glass-panel"
                  style={{
                    padding: '1.25rem 1.4rem',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--bg-secondary)',
                    borderRadius: '10px'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Users size={17} style={{ color: '#1D4ED8' }} />
                    <h4 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                      Top 10 Users with Most Incidents
                    </h4>
                    <span className="badge" style={{ fontSize: '0.72rem', backgroundColor: 'rgba(29, 78, 216, 0.1)', color: '#1D4ED8', border: '1px solid rgba(29, 78, 216, 0.25)', fontWeight: 600 }}>
                      Top Violators
                    </span>
                  </div>
                  <p style={{ margin: '0.2rem 0 1rem 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                    Ranked by incident count · {domainScopeCaption}.
                  </p>
                  {domainRankings.loading ? (
                    <div style={{ height: '300px', borderRadius: '10px' }} className="skeleton" />
                  ) : domainRankings.error || !domainRankings.users ? (
                    <div role="alert" style={{ padding: '1.5rem', textAlign: 'center' }}>
                      <p style={{ color: 'var(--accent-red)', fontSize: '0.88rem', fontWeight: 700, margin: '0 0 0.6rem 0' }}>
                        {domainRankings.error || 'No data.'}
                      </p>
                      <button type="button" className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.4rem 1rem' }} onClick={domainRankings.retry}>
                        Retry
                      </button>
                    </div>
                  ) : (
                    useTanstackBars ? (<RankedBarChart title="Top 10 Users with Most Incidents" items={domainRankings.users} color="#1D4ED8" onSelect={(item) => setRankingSelection({ kind: 'user', item })} selectedLabel={rankingSelection?.kind === 'user' ? rankingSelection.item.label : null} />) : (<RankedBars bare title="Top 10 Users with Most Incidents" subtitle="" items={domainRankings.users} color="#1D4ED8" onSelect={(item) => setRankingSelection({ kind: 'user', item })} selectedLabel={rankingSelection?.kind === 'user' ? rankingSelection.item.label : null} />)
                  )}
                </div>
                {/* Analytics Card: Top 10 Roles (replaces Incident Status donut) */}
                <div
                  className="glass-panel"
                  style={{
                    padding: '1.25rem 1.4rem',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--bg-secondary)',
                    borderRadius: '10px'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Key size={17} style={{ color: '#7C3AED' }} />
                    <h4 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                      Top 10 Roles with Most Incidents
                    </h4>
                    <span className="badge" style={{ fontSize: '0.72rem', backgroundColor: 'rgba(124, 58, 237, 0.1)', color: '#7C3AED', border: '1px solid rgba(124, 58, 237, 0.25)', fontWeight: 600 }}>
                      Top Violators
                    </span>
                  </div>
                  <p style={{ margin: '0.2rem 0 1rem 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                    Ranked by incident count · {domainScopeCaption}.
                  </p>
                  {domainRankings.loading ? (
                    <div style={{ height: '300px', borderRadius: '10px' }} className="skeleton" />
                  ) : domainRankings.error || !domainRankings.roles ? (
                    <div role="alert" style={{ padding: '1.5rem', textAlign: 'center' }}>
                      <p style={{ color: 'var(--accent-red)', fontSize: '0.88rem', fontWeight: 700, margin: '0 0 0.6rem 0' }}>
                        {domainRankings.error || 'No data.'}
                      </p>
                      <button type="button" className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.4rem 1rem' }} onClick={domainRankings.retry}>
                        Retry
                      </button>
                    </div>
                  ) : (
                    useTanstackBars ? (<RankedBarChart title="Top 10 Roles with Most Incidents" items={domainRankings.roles} color="#7C3AED" onSelect={(item) => setRankingSelection({ kind: 'role', item })} selectedLabel={rankingSelection?.kind === 'role' ? rankingSelection.item.label : null} />) : (<RankedBars bare title="Top 10 Roles with Most Incidents" subtitle="" items={domainRankings.roles} color="#7C3AED" onSelect={(item) => setRankingSelection({ kind: 'role', item })} selectedLabel={rankingSelection?.kind === 'role' ? rankingSelection.item.label : null} />)
                  )}
                </div>
                {rankingSelection && (
                  <RankingDrilldownModal
                    selection={rankingSelection}
                    controlIds={activeSubsectionControls.map((c) => c.id)}
                    scopeCaption={domainScopeCaption}
                    onClose={() => setRankingSelection(null)}
                  />
                )}
              </>
            ) : (
              <>
                {/* Left Card: Controls Posture (Active vs Inactive Controls) */}
                <div
                  className="glass-panel fy-x-panel"
                  style={{
                    padding: '1.25rem 1.4rem',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--bg-secondary)',
                    borderRadius: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between'
                  }}
                >
                  {/* Header */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '1.15rem' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <ShieldCheck size={17} style={{ color: '#10B981' }} />
                        <h4 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                          {activeSubSection === 'ACCESS' ? 'Access' : 'Transaction'} Controls Posture
                        </h4>
                        <span
                          className="badge"
                          style={{
                            fontSize: '0.72rem',
                            backgroundColor: 'rgba(16, 185, 129, 0.1)',
                            color: '#10B981',
                            border: '1px solid rgba(16, 185, 129, 0.25)',
                            fontWeight: 600
                          }}
                        >
                          Controls Status
                        </span>
                      </div>
                      <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        Active enforcement vs inactive governance controls in domain.
                      </p>
                    </div>

                    {statusFilter !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => setStatusFilter('ALL')}
                        className="btn btn-secondary"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          fontSize: '0.74rem',
                          padding: '0.22rem 0.55rem',
                          color: 'var(--accent-gold)',
                          borderColor: 'var(--accent-gold)'
                        }}
                        title="Clear control status filter"
                      >
                        <X size={12} /> Clear Filter ({statusFilter})
                      </button>
                    )}
                  </div>

                  {/* Controls Donut + Status Cards */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1.25rem', flex: 1 }}>
                    {/* SVG Donut Chart for Active vs Inactive */}
                    {(() => {
                      if (useDonutChart) {
                        const items = controlStatusStats.items;
                        const hovIdx = hoveredControlStatusKey ? items.findIndex(i => i.key === hoveredControlStatusKey) : -1;
                        const filtIdx = statusFilter !== 'ALL' ? items.findIndex(i => i.key === statusFilter) : -1;
                        return (
                          <div className="fy-x-c20">
                            <StatusDonut
                              items={items.map(i => ({ key: i.key, label: i.label.replace(' Controls', ''), count: i.count, color: i.color }))}
                              height={250}
                              activeIndex={hovIdx >= 0 ? hovIdx : filtIdx >= 0 ? filtIdx : null}
                              centerIndex={hovIdx >= 0 ? hovIdx : filtIdx >= 0 ? filtIdx : 0}
                              onSliceHover={(i) => setHoveredControlStatusKey(i === null ? null : items[i].key)}
                              onSliceClick={(i) => selectControlStatus(items[i].key)}
                            />
                          </div>
                        );
                      }
                      const radius = 45;
                      const circumference = 2 * Math.PI * radius;
                      let accOffset = 0;
                      const activeHovered = hoveredControlStatusKey ? controlStatusStats.items.find(i => i.key === hoveredControlStatusKey) : null;

                      return (
                        <div className="fy-x-donut" style={{ position: 'relative', width: '135px', height: '135px', flexShrink: 0, margin: '0 auto' }}>
                          <svg viewBox="0 0 120 120" style={{ transform: 'rotate(-90deg)', width: '100%', height: '100%', overflow: 'visible' }}>
                            <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--border-color)" strokeWidth={13} opacity={0.5} />
                            {controlStatusStats.items.map(seg => {
                              if (seg.pct <= 0) return null;
                              const dash = (seg.pct / 100) * circumference;
                              const offset = -accOffset;
                              accOffset += dash;
                              const isHovered = hoveredControlStatusKey === seg.key;
                              const isFiltered = statusFilter === seg.key;

                              return (
                                <circle
                                  key={seg.key}
                                  cx="60"
                                  cy="60"
                                  r={radius}
                                  fill="none"
                                  stroke={seg.color}
                                  strokeWidth={isHovered ? 16 : 13}
                                  strokeDasharray={`${dash} ${circumference - dash}`}
                                  strokeDashoffset={offset}
                                  style={{
                                    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                                    cursor: 'pointer',
                                    filter: isHovered
                                      ? `drop-shadow(0 0 6px ${seg.color})`
                                      : isFiltered ? `drop-shadow(0 0 4px ${seg.color})` : 'none',
                                    opacity: hoveredControlStatusKey !== null
                                      ? (isHovered ? 1 : 0.4)
                                      : (statusFilter !== 'ALL' ? (isFiltered ? 1 : 0.45) : 1)
                                  }}
                                  onMouseEnter={() => setHoveredControlStatusKey(seg.key)}
                                  onMouseLeave={() => setHoveredControlStatusKey(null)}
                                  onClick={() => selectControlStatus(seg.key)}
                                />
                              );
                            })}
                          </svg>

                          {/* Center Text */}
                          <div
                            style={{
                              position: 'absolute',
                              inset: 0,
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              justifyContent: 'center',
                              pointerEvents: 'none',
                              textAlign: 'center'
                            }}
                          >
                            <span style={{ fontSize: '1.25rem', fontWeight: 800, color: activeHovered ? activeHovered.color : 'var(--text-primary)', lineHeight: 1.1, transition: 'color 0.2s ease' }}>
                              {activeHovered ? activeHovered.count : controlStatusStats.total}
                            </span>
                            <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginTop: '0.15rem' }}>
                              {activeHovered ? activeHovered.label.replace(' Controls', '') : 'Controls'}
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Right Column: Active and Inactive Control Tiles */}
                    <div className="fy-x-tiles" style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', flex: 1, minWidth: 'min(100%, 220px)' }}>
                      {controlStatusStats.items.map(item => {
                        const isSelected = statusFilter === item.key;
                        const isHovered = hoveredControlStatusKey === item.key;
                        const IconComponent = item.icon;

                        return (
                          <div className={`fy-x-tile${isSelected ? ' is-on' : ''}`}
                            key={item.key}
                            onClick={() => selectControlStatus(item.key)}
                            onMouseEnter={() => setHoveredControlStatusKey(item.key)}
                            onMouseLeave={() => setHoveredControlStatusKey(null)}
                            style={{
                              padding: '0.7rem 0.9rem',
                              backgroundColor: isSelected ? item.bg : (isHovered ? item.bg : 'var(--bg-primary)'),
                              border: isSelected ? `2px solid ${item.color}` : (isHovered ? `1px solid ${item.color}` : '1px solid var(--border-color)'),
                              borderRadius: '8px',
                              cursor: 'pointer',
                              transition: 'all 0.2s ease',
                              boxShadow: isSelected ? `0 0 10px ${item.color}35` : (isHovered ? `0 0 8px ${item.color}30` : 'none')
                            }}
                            title={`${item.description} - Click to filter controls`}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                <IconComponent size={14} style={{ color: item.color }} />
                                <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                  {item.label}
                                </span>
                              </div>
                              <span
                                className="badge"
                                style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 600,
                                  backgroundColor: item.bg,
                                  color: item.color,
                                  border: `1px solid ${item.border}`
                                }}
                              >
                                {item.pct.toFixed(1)}%
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                              <span style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                                {item.count}
                              </span>
                              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                {item.description}
                              </span>
                            </div>

                            <div style={{ width: '100%', height: '4px', backgroundColor: 'var(--border-color)', borderRadius: '2px', marginTop: '0.45rem', overflow: 'hidden' }}>
                              <div
                                style={{
                                  height: '100%',
                                  width: `${Math.max(item.pct, item.count > 0 ? 4 : 0)}%`,
                                  backgroundColor: item.color,
                                  borderRadius: '2px',
                                  transition: 'width 0.4s ease'
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Status Filter Banner */}
                  {statusFilter !== 'ALL' && (
                    <div
                      style={{
                        marginTop: '0.85rem',
                        padding: '0.45rem 0.75rem',
                        backgroundColor: 'rgba(16, 185, 129, 0.08)',
                        border: '1px solid rgba(16, 185, 129, 0.25)',
                        borderRadius: '6px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '0.78rem',
                        color: 'var(--text-primary)'
                      }}
                    >
                      <span>
                        Filtering by control status: <strong>{statusFilter}</strong> ({filteredControls.length} controls)
                      </span>
                      <button
                        type="button"
                        onClick={() => setStatusFilter('ALL')}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#10B981',
                          textDecoration: 'underline',
                          fontSize: '0.76rem',
                          cursor: 'pointer',
                          fontWeight: 600
                        }}
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                {/* Right Card: Incident Status Analytics & KPI Cards (Donut Pie Chart on Incident Lifecycle: Assigned, Accepted, Remediate, Resolved) */}
                <div
                  className="glass-panel fy-x-panel"
                  style={{
                    padding: '1rem 1rem',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--bg-secondary)',
                    borderRadius: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minWidth: 0,
                    boxSizing: 'border-box',
                  }}
                >
                  {/* Top Header Row with Chart Title, Subtitle and Clear Filter action */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '1.15rem' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <PieChart size={17} style={{ color: activeSubSection === 'ACCESS' ? '#3B82F6' : '#10B981' }} />
                        <h4 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                          {activeSubSection === 'ACCESS' ? 'Access' : 'Transaction'} Controls Incident Status
                        </h4>
                      </div>
                      <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        Continuous monitoring breakdown across 4 standard lifecycle statuses.
                      </p>
                    </div>

                    {domainIncidentLifecycleFilter !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => setDomainIncidentLifecycleFilter('ALL')}
                        className="btn btn-secondary"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          fontSize: '0.74rem',
                          padding: '0.22rem 0.55rem',
                          color: 'var(--accent-gold)',
                          borderColor: 'var(--accent-gold)'
                        }}
                        title="Clear incident status filter"
                      >
                        <X size={12} /> Clear Filter ({domainIncidentLifecycleFilter})
                      </button>
                    )}
                  </div>

                  {/* Donut Pie Chart + 4 Lifecycle Status Cards */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1.25rem', flex: 1 }}>
                    {/* Interactive SVG Donut Chart */}
                    {(() => {
                      if (useDonutChart) {
                        const items = domainIncidentStatusStats.items;
                        const hovIdx = hoveredDomainLifecycleKey ? items.findIndex(i => i.key === hoveredDomainLifecycleKey) : -1;
                        const filtIdx = domainIncidentLifecycleFilter !== 'ALL' ? items.findIndex(i => i.key === domainIncidentLifecycleFilter) : -1;
                        return (
                          <div className="fy-x-c20">
                            <StatusDonut
                              items={items.map(i => ({ key: i.key, label: i.label.replace(' Controls', ''), count: i.count, color: i.color }))}
                              height={250}
                              activeIndex={hovIdx >= 0 ? hovIdx : filtIdx >= 0 ? filtIdx : null}
                              centerIndex={hovIdx >= 0 ? hovIdx : filtIdx >= 0 ? filtIdx : 0}
                              onSliceHover={(i) => setHoveredDomainLifecycleKey(i === null ? null : items[i].key)}
                              onSliceClick={(i) => selectIncidentStatus(items[i].key)}
                            />
                          </div>
                        );
                      }
                      const radius = 45;
                      const circumference = 2 * Math.PI * radius;
                      let accOffset = 0;
                      const activeHoveredItem = hoveredDomainLifecycleKey ? domainIncidentStatusStats.items.find(i => i.key === hoveredDomainLifecycleKey) : null;

                      return (
                        <div className="fy-x-donut" style={{ position: 'relative', width: '90px', height: '90px', flexShrink: 0, margin: '0 auto' }}>
                          <svg viewBox="0 0 120 120" style={{ transform: 'rotate(-90deg)', width: '100%', height: '100%', overflow: 'visible' }}>
                            <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--border-color)" strokeWidth={13} opacity={0.5} />

                            {domainIncidentStatusStats.items.map(seg => {
                              if (seg.pct <= 0) return null;
                              const dash = (seg.pct / 100) * circumference;
                              const offset = -accOffset;
                              accOffset += dash;
                              const isHovered = hoveredDomainLifecycleKey === seg.key;
                              const isFiltered = domainIncidentLifecycleFilter === seg.key;

                              return (
                                <circle
                                  key={seg.key}
                                  cx="60"
                                  cy="60"
                                  r={radius}
                                  fill="none"
                                  stroke={seg.color}
                                  strokeWidth={isHovered ? 16 : 13}
                                  strokeDasharray={`${dash} ${circumference - dash}`}
                                  strokeDashoffset={offset}
                                  style={{
                                    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                                    cursor: 'pointer',
                                    filter: isHovered
                                      ? `drop-shadow(0 0 6px ${seg.color})`
                                      : isFiltered ? `drop-shadow(0 0 4px ${seg.color})` : 'none',
                                    opacity: hoveredDomainLifecycleKey !== null
                                      ? (isHovered ? 1 : 0.4)
                                      : (domainIncidentLifecycleFilter !== 'ALL' ? (isFiltered ? 1 : 0.45) : 1)
                                  }}
                                  onMouseEnter={() => setHoveredDomainLifecycleKey(seg.key)}
                                  onMouseLeave={() => setHoveredDomainLifecycleKey(null)}
                                  onClick={() => selectIncidentStatus(seg.key)}
                                />
                              );
                            })}
                          </svg>

                          {/* Center Total & Status Label */}
                          <div
                            style={{
                              position: 'absolute',
                              inset: 0,
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              justifyContent: 'center',
                              pointerEvents: 'none',
                              textAlign: 'center'
                            }}
                          >
                            <span style={{ fontSize: '0.9rem', fontWeight: 800, color: activeHoveredItem ? activeHoveredItem.color : 'var(--text-primary)', lineHeight: 1.1, transition: 'color 0.2s ease' }}>
                              {activeHoveredItem ? activeHoveredItem.count.toLocaleString() : domainIncidentStatusStats.total.toLocaleString()}
                            </span>
                            <span style={{ fontSize: '0.52rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginTop: '0.1rem', transition: 'color 0.2s ease' }}>
                              {activeHoveredItem ? activeHoveredItem.label : 'Incidents'}
                            </span>
                          </div>
                        </div>
                      );
                    })()}

                    {/* 4 Lifecycle Status Cards in 2x2 Grid */}
                    <div className="fy-x-tiles" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.5rem', flex: '1 1 0', minWidth: 'min(100%, 270px)', boxSizing: 'border-box' }}>
                      {domainIncidentStatusStats.items.map(st => {
                        const isSelected = domainIncidentLifecycleFilter === st.key;
                        const isHovered = hoveredDomainLifecycleKey === st.key;
                        const IconComponent = st.icon;

                        return (
                          <div className="fy-x-tile"
                            key={st.key}
                            onClick={() => selectIncidentStatus(st.key)}
                            onMouseEnter={() => setHoveredDomainLifecycleKey(st.key)}
                            onMouseLeave={() => setHoveredDomainLifecycleKey(null)}
                            style={{
                              padding: '0.5rem 0.6rem',
                              minWidth: 0,
                              boxSizing: 'border-box',
                              backgroundColor: isSelected ? st.bg : (isHovered ? st.bg : 'var(--bg-primary)'),
                              border: isSelected ? `2px solid ${st.color}` : (isHovered ? `1px solid ${st.color}` : '1px solid var(--border-color)'),
                              borderRadius: '8px',
                              cursor: 'pointer',
                              transition: 'all 0.2s ease',
                              boxShadow: isSelected ? `0 0 10px ${st.color}35` : (isHovered ? `0 0 8px ${st.color}30` : 'none')
                            }}
                            title={`${st.description} - Click to filter controls`}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.3rem' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                <IconComponent size={13} style={{ color: st.color }} />
                                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                  {st.label}
                                </span>
                              </div>
                              <span
                                className="badge"
                                style={{
                                  fontSize: '0.66rem',
                                  fontWeight: 600,
                                  backgroundColor: st.bg,
                                  color: st.color,
                                  border: `1px solid ${st.border}`
                                }}
                              >
                                {st.pct.toFixed(1)}%
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                              <span style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--text-primary)', fontFamily: 'var(--font-header)' }}>
                                {st.count.toLocaleString()}
                              </span>
                              {isSelected && (
                                <span style={{ fontSize: '0.62rem', fontWeight: 700, color: st.color }}>
                                  FILTERED
                                </span>
                              )}
                            </div>

                            <div style={{ width: '100%', height: '3px', backgroundColor: 'var(--border-color)', borderRadius: '2px', marginTop: '0.4rem', overflow: 'hidden' }}>
                              <div
                                style={{
                                  height: '100%',
                                  width: `${Math.max(st.pct, st.count > 0 ? 3 : 0)}%`,
                                  backgroundColor: st.color,
                                  borderRadius: '2px',
                                  transition: 'width 0.4s ease'
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Incident Filter Banner Indicator */}
                  {domainIncidentLifecycleFilter !== 'ALL' && (
                    <div
                      style={{
                        marginTop: '0.85rem',
                        padding: '0.45rem 0.75rem',
                        backgroundColor: 'rgba(59, 130, 246, 0.08)',
                        border: '1px solid rgba(59, 130, 246, 0.25)',
                        borderRadius: '6px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '0.78rem',
                        color: 'var(--text-primary)'
                      }}
                    >
                      <span>
                        Filtering by incident status: <strong>{domainIncidentLifecycleFilter}</strong> ({filteredControls.length} controls)
                      </span>
                      <button
                        type="button"
                        onClick={() => setDomainIncidentLifecycleFilter('ALL')}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--accent-blue)',
                          textDecoration: 'underline',
                          fontSize: '0.76rem',
                          cursor: 'pointer',
                          fontWeight: 600
                        }}
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {!hideControlsTable && (
          <>
          {/* 4. Toolbar: Search, Filters, Columns Customizer, Enterprise Export */}
          <div
            className="glass-panel"
            style={{
              padding: '1rem',
              marginBottom: '1.25rem',
              display: 'flex',
              gap: '0.85rem',
              flexWrap: 'wrap',
              alignItems: 'center'
            }}
          >
            {/* Search Input - scoped strictly to selected subsection */}
            <div style={{ flex: 1, minWidth: '240px', position: 'relative' }}>
              <Search
                size={16}
                style={{
                  position: 'absolute',
                  left: '0.75rem',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)'
                }}
              />
              <input
                id="control-search-input"
                type="text"
                placeholder={`Search ${activeEntityName.toLowerCase()} by ID, Name, Description...`}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '0.5rem 0.75rem 0.5rem 2.25rem',
                  backgroundColor: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '6px',
                  color: 'var(--text-primary)',
                  fontSize: '0.85rem'
                }}
              />
            </div>

            {/* Status Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <Filter size={15} style={{ color: 'var(--text-muted)' }} />
              <select
                id="filter-status-select"
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                style={{
                  padding: '0.5rem 0.75rem',
                  backgroundColor: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '6px',
                  color: 'var(--text-primary)',
                  fontSize: '0.85rem'
                }}
              >
                <option value="ALL">All Statuses ({activeSubsectionControls.length})</option>
                {availableStatuses.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            {/* State Filter */}
            {availableStates.length > 0 && (
              <div>
                <select
                  id="filter-state-select"
                  value={stateFilter}
                  onChange={e => setStateFilter(e.target.value)}
                  style={{
                    padding: '0.5rem 0.75rem',
                    backgroundColor: 'var(--bg-secondary)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '6px',
                    color: 'var(--text-primary)',
                    fontSize: '0.85rem'
                  }}
                >
                  <option value="ALL">All States</option>
                  {availableStates.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Incident Filter */}
            <div>
              <select
                id="filter-incident-select"
                value={incidentFilter}
                onChange={e => setIncidentFilter(e.target.value)}
                style={{
                  padding: '0.5rem 0.75rem',
                  backgroundColor: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '6px',
                  color: 'var(--text-primary)',
                  fontSize: '0.85rem'
                }}
              >
                <option value="ALL">All Incidents</option>
                <option value="WITH_INCIDENTS">With Incidents</option>
                <option value="ZERO_INCIDENTS">Zero Incidents</option>
                <option value="NOT_SCANNED">Not Scanned</option>
              </select>
            </div>

            {/* Text Wrap Toggle */}
            <button
              id="btn-toggle-control-wrap"
              type="button"
              onClick={() => setControlWrapText(prev => !prev)}
              className={`btn ${controlWrapText ? 'btn-primary' : 'btn-secondary'}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.5rem 0.85rem',
                fontSize: '0.85rem',
                borderRadius: '6px'
              }}
              title={controlWrapText ? 'Switch to compact single-line view' : 'Wrap cells to show full text without truncation'}
            >
              <AlignLeft size={15} />
              <span>{controlWrapText ? 'Wrap: Full Text' : 'Wrap: Compact'}</span>
            </button>

            {/* Professional Columns Customizer Dropdown */}
            <div style={{ position: 'relative' }} ref={columnsDropdownRef}>
              <button
                id="btn-toggle-columns"
                onClick={() => setIsColumnsDropdownOpen(prev => !prev)}
                className="btn btn-secondary"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  padding: '0.5rem 0.85rem',
                  fontSize: '0.85rem',
                  borderRadius: '6px'
                }}
                title="Customize table columns"
              >
                <Columns size={15} />
                <span>Columns</span>
                <ChevronDown size={14} />
              </button>

              {isColumnsDropdownOpen && (
                <div
                  id="columns-selector-dropdown"
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: '110%',
                    width: '260px',
                    backgroundColor: 'var(--bg-primary)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '8px',
                    boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.4)',
                    padding: '0.75rem',
                    zIndex: 50
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                      Visible Columns ({visibleColumnKeys.size}/{ALL_COLUMNS.length})
                    </span>
                    <button
                      onClick={resetToDefaultColumns}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--accent-gold)',
                        fontSize: '0.72rem',
                        cursor: 'pointer',
                        padding: 0
                      }}
                      title="Reset to default columns"
                    >
                      Reset
                    </button>
                  </div>

                  {/* Actions: Select All / Clear All */}
                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.65rem' }}>
                    <button
                      onClick={selectAllColumns}
                      style={{
                        flex: 1,
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '4px',
                        fontSize: '0.72rem',
                        padding: '0.25rem',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer'
                      }}
                    >
                      Select All
                    </button>
                    <button
                      onClick={clearAllColumns}
                      style={{
                        flex: 1,
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '4px',
                        fontSize: '0.72rem',
                        padding: '0.25rem',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer'
                      }}
                    >
                      Clear All
                    </button>
                  </div>

                  {/* Columns List */}
                  <div style={{ maxHeight: '280px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {ALL_COLUMNS.map(col => {
                      const isChecked = visibleColumnKeys.has(col.key);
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
                            onChange={() => toggleColumn(col.key)}
                            style={{ cursor: 'pointer' }}
                          />
                          <span>{col.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Enterprise Export Control - Scoped strictly to active subsection */}
            <div id="export-controls-container">
              <EnterpriseExportControl
                filename={activeSubSection === 'ACCESS' ? 'oracle_access_controls' : 'oracle_transaction_controls'}
                sheetName={activeSubSection === 'ACCESS' ? 'Access Controls' : 'Transaction Controls'}
                reportTitle={activeSubSection === 'ACCESS' ? 'Oracle Fusion Access Controls (Type 173)' : 'Oracle Fusion Transaction Controls (Type 174)'}
                dataSource={dataSource || (environmentMode === 'ORACLE_FUSION' ? 'Live Oracle Fusion API' : 'Sample Data')}
                entityName={activeEntityName}
                categoryLabel={activeEntityName}
                buttonText="Export Excel"
                currentPageData={paginatedControls}
                filteredCount={filteredControls.length}
                totalCount={activeSubsectionControls.length}
                availableColumns={exportColumns}
                appliedFilters={[
                  ...(statusFilter !== 'ALL' ? [{ label: 'Status', value: statusFilter }] : []),
                  ...(stateFilter !== 'ALL' ? [{ label: 'State', value: stateFilter }] : []),
                  ...(incidentFilter !== 'ALL' ? [{ label: 'Incidents', value: incidentFilter }] : []),
                  ...(searchQuery.trim() ? [{ label: 'Search', value: searchQuery }] : [])
                ]}
                onFetchScopeData={async (scope) => {
                  if (scope === 'PAGE') return paginatedControls;
                  if (scope === 'FILTERED') return filteredControls;
                  return activeSubsectionControls;
                }}
              />
            </div>
          </div>

          {/* Active filter chips — compact, removable without reopening dropdowns */}
          {(statusFilter !== 'ALL' || stateFilter !== 'ALL' || incidentFilter !== 'ALL' || searchQuery.trim()) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.85rem' }} aria-label="Active control filters">
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>Active filters:</span>
              {searchQuery.trim() && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 600, backgroundColor: 'rgba(37, 99, 235, 0.08)', color: 'var(--accent-blue)', border: '1px solid rgba(37,99,235,0.25)', borderRadius: '9999px', padding: '0.2rem 0.6rem', cursor: 'pointer', maxWidth: '300px' }}
                  aria-label="Remove search filter"
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Search: {searchQuery.trim()}</span>
                  <X size={12} />
                </button>
              )}
              {statusFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setStatusFilter('ALL')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 600, backgroundColor: 'rgba(37, 99, 235, 0.08)', color: 'var(--accent-blue)', border: '1px solid rgba(37,99,235,0.25)', borderRadius: '9999px', padding: '0.2rem 0.6rem', cursor: 'pointer' }}
                  aria-label="Remove status filter"
                >
                  {statusFilter} <X size={12} />
                </button>
              )}
              {stateFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setStateFilter('ALL')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 600, backgroundColor: 'rgba(37, 99, 235, 0.08)', color: 'var(--accent-blue)', border: '1px solid rgba(37,99,235,0.25)', borderRadius: '9999px', padding: '0.2rem 0.6rem', cursor: 'pointer' }}
                  aria-label="Remove state filter"
                >
                  {stateFilter} <X size={12} />
                </button>
              )}
              {incidentFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setIncidentFilter('ALL')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 600, backgroundColor: 'rgba(37, 99, 235, 0.08)', color: 'var(--accent-blue)', border: '1px solid rgba(37,99,235,0.25)', borderRadius: '9999px', padding: '0.2rem 0.6rem', cursor: 'pointer' }}
                  aria-label="Remove incident filter"
                >
                  {incidentFilter} <X size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('ALL');
                  setStateFilter('ALL');
                  setIncidentFilter('ALL');
                }}
                style={{ background: 'none', border: 'none', fontSize: '0.75rem', color: 'var(--text-muted)', cursor: 'pointer', textDecoration: 'underline' }}
              >
                Clear all
              </button>
            </div>
          )}

          {/* Top Controls Toolbar: Domain counts, Showing count, Rows per page & Top Pagination */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '0.75rem',
            fontSize: '0.82rem',
            color: 'var(--text-secondary)'
          }}>
            <div>
              <strong style={{ color: 'var(--text-primary)' }}>{activeSubsectionControls.length.toLocaleString()}</strong> {activeEntityName.toLowerCase()} in domain
              {filteredControls.length !== activeSubsectionControls.length && (
                <span> · <strong style={{ color: 'var(--accent-blue)' }}>{filteredControls.length.toLocaleString()}</strong> matching filters</span>
              )}
              <span style={{ marginLeft: '0.75rem' }}>
                Showing <strong>{paginatedControls.length > 0 ? ((currentPage - 1) * pageSize + 1).toLocaleString() : 0}</strong>–<strong>{Math.min(currentPage * pageSize, sortedControls.length).toLocaleString()}</strong> of <strong>{sortedControls.length.toLocaleString()}</strong>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
              {renderControlsRowsPerPageSelect('top')}
              {renderControlsPaginationButtons()}
            </div>
          </div>

          {/* 5. Control Table with Horizontal Scroll Support */}
          <div
            className="table-container"
            style={{
              margin: 0,
              overflowX: 'auto',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              backgroundColor: 'var(--bg-primary)'
            }}
          >
            <table className="enterprise-table" style={{ width: '100%', minWidth: '1600px' }}>
              <thead>
                <tr>
                  {visibleColumnKeys.has('id') && (
                    <th
                      style={{ width: '110px', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      onClick={() => handleSortClick('id')}
                      title="Sort by Control ID"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span>Control ID</span>
                        {sortField === 'id' ? (sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} style={{ opacity: 0.4 }} />}
                      </div>
                    </th>
                  )}

                  {visibleColumnKeys.has('name') && (
                    <th
                      style={{ minWidth: '280px', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      onClick={() => handleSortClick('name')}
                      title="Sort by Control Name"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span>Control Name</span>
                        {sortField === 'name' ? (sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} style={{ opacity: 0.4 }} />}
                      </div>
                    </th>
                  )}

                  {visibleColumnKeys.has('description') && (
                    <th style={{ minWidth: '320px', whiteSpace: 'nowrap' }}>Description</th>
                  )}

                  {(visibleColumnKeys.has('priority') || visibleColumnKeys.has('enforcementType')) && (
                    <th style={{ width: '95px', whiteSpace: 'nowrap' }}>Priority</th>
                  )}

                  {visibleColumnKeys.has('type') && (
                    <th style={{ width: '150px', whiteSpace: 'nowrap' }}>Control Type</th>
                  )}

                  {visibleColumnKeys.has('status') && (
                    <th
                      style={{ width: '110px', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      onClick={() => handleSortClick('status')}
                      title="Sort by Status"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span>Status</span>
                        {sortField === 'status' ? (sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} style={{ opacity: 0.4 }} />}
                      </div>
                    </th>
                  )}

                  {visibleColumnKeys.has('state') && (
                    <th style={{ width: '110px', whiteSpace: 'nowrap' }}>State</th>
                  )}

                  {visibleColumnKeys.has('incidentCount') && (
                    <th
                      style={{ width: '140px', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      onClick={() => handleSortClick('incidentCount')}
                      title="Sort by Count of Incidents"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span>Count of Incidents</span>
                        {sortField === 'incidentCount' ? (sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} style={{ opacity: 0.4 }} />}
                      </div>
                    </th>
                  )}

                  {visibleColumnKeys.has('lastRunDate') && (
                    <th
                      style={{ width: '130px', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      onClick={() => handleSortClick('lastRunDate')}
                      title="Sort by Last Run Date"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span>Last Run Date</span>
                        {sortField === 'lastRunDate' ? (sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} style={{ opacity: 0.4 }} />}
                      </div>
                    </th>
                  )}

                  {visibleColumnKeys.has('lastUpdateDate') && (
                    <th
                      style={{ width: '130px', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      onClick={() => handleSortClick('lastUpdateDate')}
                      title="Sort by Last Update Date"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <span>Last Updated Date</span>
                        {sortField === 'lastUpdateDate' ? (sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} style={{ opacity: 0.4 }} />}
                      </div>
                    </th>
                  )}

                  {visibleColumnKeys.has('createdBy') && (
                    <th style={{ width: '140px', whiteSpace: 'nowrap' }}>Created By</th>
                  )}

                  {visibleColumnKeys.has('creationDate') && (
                    <th style={{ width: '130px', whiteSpace: 'nowrap' }}>Creation Date</th>
                  )}

                  {visibleColumnKeys.has('lastUpdatedBy') && (
                    <th style={{ width: '140px', whiteSpace: 'nowrap' }}>Last Updated By</th>
                  )}

                  <th style={{ width: '90px', whiteSpace: 'nowrap', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>

              <tbody>
                {sortedControls.length === 0 ? (
                  <tr>
                    <td colSpan={visibleColumnKeys.size + 1} style={{ textAlign: 'center', padding: '3.5rem', color: 'var(--text-muted)' }}>
                      No {activeEntityName.toLowerCase()} match the search or filter criteria.
                    </td>
                  </tr>
                ) : (
                  paginatedControls.map(ctrl => {
                    const domain = isAccessControl(ctrl.type) ? 'ACCESS' : (isTransactionControl(ctrl.type) ? 'TRANSACTION' : 'OTHER');
                    const typeLabel = formatControlTypeName(ctrl.type);
                    const secondaryBadge = formatSecondaryTypeBadge(ctrl.type);

                    return (
                      <tr
                        key={ctrl.id}
                        onClick={() => handleOpenDetail(ctrl.id)}
                        style={{ cursor: 'pointer' }}
                        title="Click row to inspect continuous monitoring incidents"
                      >
                        {visibleColumnKeys.has('id') && (
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span style={{ fontWeight: 700, color: 'var(--accent-gold)', fontSize: '0.85rem' }}>
                              {ctrl.id}
                            </span>
                          </td>
                        )}

                        {visibleColumnKeys.has('name') && (
                          <td style={{ minWidth: '320px', maxWidth: controlWrapText ? '600px' : '400px' }}>
                            <div
                              style={{
                                fontWeight: 600,
                                color: 'var(--text-primary)',
                                whiteSpace: controlWrapText ? 'normal' : 'nowrap',
                                wordBreak: 'break-word',
                                overflow: controlWrapText ? 'visible' : 'hidden',
                                textOverflow: controlWrapText ? 'clip' : 'ellipsis',
                                lineHeight: 1.4
                              }}
                              title={ctrl.name}
                            >
                              {ctrl.name}
                            </div>
                            {/* If description column is hidden, show hint under name with tooltip */}
                            {!visibleColumnKeys.has('description') && ctrl.description && (
                              <div
                                style={{
                                  fontSize: '0.75rem',
                                  color: 'var(--text-muted)',
                                  marginTop: '0.25rem',
                                  whiteSpace: controlWrapText ? 'normal' : 'nowrap',
                                  overflow: controlWrapText ? 'visible' : 'hidden',
                                  textOverflow: controlWrapText ? 'clip' : 'ellipsis',
                                  wordBreak: 'break-word',
                                  maxWidth: controlWrapText ? '580px' : '380px',
                                  lineHeight: 1.35
                                }}
                                title={ctrl.description}
                              >
                                {ctrl.description}
                              </div>
                            )}
                          </td>
                        )}

                        {visibleColumnKeys.has('description') && (
                          <td style={{
                            fontSize: '0.8rem',
                            color: 'var(--text-secondary)',
                            minWidth: '320px',
                            maxWidth: controlWrapText ? '600px' : '450px',
                            whiteSpace: controlWrapText ? 'normal' : 'nowrap'
                          }}>
                            <div
                              style={{
                                whiteSpace: controlWrapText ? 'normal' : 'nowrap',
                                overflow: controlWrapText ? 'visible' : 'hidden',
                                textOverflow: controlWrapText ? 'clip' : 'ellipsis',
                                wordBreak: 'break-word',
                                lineHeight: 1.45
                              }}
                              title={ctrl.description || ''}
                            >
                              {renderFieldVal(ctrl.description)}
                            </div>
                          </td>
                        )}

                        {(visibleColumnKeys.has('priority') || visibleColumnKeys.has('enforcementType')) && (
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {renderFieldVal((ctrl as any).priority !== undefined && (ctrl as any).priority !== null ? (ctrl as any).priority : ctrl.enforcementType)}
                          </td>
                        )}

                        {visibleColumnKeys.has('type') && (
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span
                              className="badge"
                              style={{
                                fontSize: '0.72rem',
                                fontWeight: 600,
                                whiteSpace: 'nowrap',
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '0.25rem 0.65rem',
                                backgroundColor: domain === 'ACCESS' ? 'rgba(59, 130, 246, 0.12)' : 'rgba(16, 185, 129, 0.12)',
                                color: domain === 'ACCESS' ? '#3B82F6' : '#10B981',
                                border: domain === 'ACCESS' ? '1px solid rgba(59, 130, 246, 0.25)' : '1px solid rgba(16, 185, 129, 0.25)'
                              }}
                              title={secondaryBadge}
                            >
                              {typeLabel}
                            </span>
                          </td>
                        )}

                        {visibleColumnKeys.has('status') && (
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span
                              className={`badge ${(ctrl.status || '').toUpperCase() === 'ACTIVE' ? 'badge-active' : 'badge-inactive'}`}
                              style={{ fontSize: '0.72rem', whiteSpace: 'nowrap' }}
                            >
                              {ctrl.status || 'ACTIVE'}
                            </span>
                          </td>
                        )}

                        {visibleColumnKeys.has('state') && (
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span className="badge badge-gold" style={{ fontSize: '0.72rem', whiteSpace: 'nowrap' }}>
                              {ctrl.state || ctrl.stateCode || 'APPROVED'}
                            </span>
                          </td>
                        )}

                        {visibleColumnKeys.has('incidentCount') && (
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {ctrl.incidentCount !== undefined && ctrl.incidentCount !== null ? (
                              <span
                                style={{
                                  fontWeight: 700,
                                  fontSize: '0.85rem',
                                  whiteSpace: 'nowrap',
                                  color: ctrl.incidentCount > 0 ? 'var(--accent-red)' : 'var(--accent-green)'
                                }}
                              >
                                {Number(ctrl.incidentCount).toLocaleString()}
                              </span>
                            ) : (ctrl as any).incidentCountStatus === 'CALCULATING' ? (
                              <span style={{ fontSize: '0.75rem', color: 'var(--accent-blue)', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', whiteSpace: 'nowrap' }}>
                                <RefreshCw size={11} className="animate-spin" /> Calculating...
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontStyle: 'italic', whiteSpace: 'nowrap' }}>
                                Not scanned
                              </span>
                            )}
                          </td>
                        )}

                        {visibleColumnKeys.has('lastRunDate') && (
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                            {formatOracleDate(ctrl.lastRunDate)}
                          </td>
                        )}

                        {visibleColumnKeys.has('lastUpdateDate') && (
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                            {formatOracleDate(ctrl.lastUpdateDate)}
                          </td>
                        )}

                        {visibleColumnKeys.has('createdBy') && (
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {renderFieldVal(ctrl.createdBy)}
                          </td>
                        )}

                        {visibleColumnKeys.has('creationDate') && (
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                            {formatOracleDate(ctrl.creationDate)}
                          </td>
                        )}

                        {visibleColumnKeys.has('lastUpdatedBy') && (
                          <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {renderFieldVal(ctrl.lastUpdatedBy)}
                          </td>
                        )}

                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                          <button
                            id={`btn-details-${ctrl.id}`}
                            onClick={() => handleOpenDetail(ctrl.id)}
                            className="btn btn-secondary"
                            style={{
                              padding: '0.3rem 0.65rem',
                              fontSize: '0.75rem',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.3rem',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            <Eye size={13} style={{ flexShrink: 0 }} />
                            Details
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* 6. Footer result counts, page-size selector & numbered pagination */}
          <div
            style={{
              marginTop: '1rem',
              fontSize: '0.8rem',
              color: 'var(--text-muted)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '1rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap' }}>
              <div>
                Showing {paginatedControls.length > 0 ? (currentPage - 1) * pageSize + 1 : 0}&ndash;{Math.min(currentPage * pageSize, sortedControls.length)} of {sortedControls.length} {activeEntityName.toLowerCase()}
              </div>
              {renderControlsRowsPerPageSelect('bottom')}
            </div>

            {renderControlsPaginationButtons()}
          </div>
          </>
          )}
        </div>
      )}
    </div>
  );
};
