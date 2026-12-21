import React, { useState, useEffect, useRef } from 'react';
import {
  ShieldCheck,
  LayoutDashboard,
  Users,
  UserCheck,
  Award,
  FileClock,
  ShieldAlert,
  Settings as SettingsIcon,
  LogOut,
  Lock,
  PanelLeft,
  Terminal,
  FileSpreadsheet,
  FileText,
  Scale,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  ArrowLeft,
  X,
  Sparkles
} from 'lucide-react';

// Pages
import { AnimatePresence, motion } from 'framer-motion';
import { Sidebar, DesktopSidebar } from './components/ui/sidebar';
import AccountSettingsModal from './components/AccountSettingsModal';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import UsersPage from './pages/Users';
import UserManagementPage from './pages/UserManagement';
import RolesPage from './pages/Roles';
import AuditPage from './pages/Audit';
import AdvancedControlsPage from './pages/AdvancedControls';
import type { LifecycleNavigationFilter } from './components/AdvancedControlsModule';
import AccessCertificatesPage from './pages/AccessCertificates';
import ReportsPage from './pages/Reports';
import SettingsPage from './pages/Settings';
import CommandCenter from './pages/CommandCenter';
import InvestigationWorkspace from './pages/InvestigationWorkspace';
import FullInvestigationView from './pages/FullInvestigationView';
import PiiDataProtection from './pages/PiiDataProtection';
import Assistant from './pages/Assistant';
import AskVeyraWidget from './components/AskVeyraWidget';

import { api, getActiveAuthToken, getActiveUserEmail, getActiveUserRole, getActiveUserPermissions, setActiveAuthSession, clearActiveAuthSession, clearClientApiCache } from './services/api';
import { canAccessPage, type AuthContext } from './utils/authorization';
import { clearSecuritySession } from './services/securitySessionService';
import { SessionTimeoutModal } from './components/SessionTimeoutModal';
import { useSessionTimeout } from './hooks/useSessionTimeout';

// Risk Management is a parent navigation group (no content page of its own).
// Its three child pages are distinct application page states.
interface RiskChildNavItem {
  id: string;
  label: string;
  icon: any;
}

const RISK_CHILDREN: RiskChildNavItem[] = [
  { id: 'risk-controls', label: 'Advanced Controls', icon: Scale },
  { id: 'risk-certificates', label: 'Access Certification', icon: Award }
];

const RISK_CHILD_IDS = new Set(RISK_CHILDREN.map(c => c.id));

const TOP_LEVEL_PAGE_IDS = new Set([
  'dashboard',
  'assistant',
  'users',
  'user-management',
  'roles',
  'audit',
  'reports',
  'settings',
  'command-center',
  'pii-protection'
]);

const PAGE_TITLE_MAP: Record<string, string> = {
  dashboard: 'Dashboard',
  assistant: 'Ask VEYRA',
  users: 'Users List',
  'user-management': 'User Management',
  roles: 'Roles Catalog',
  audit: 'Audit Trail',
  'risk-controls': 'Advanced Controls',
  'risk-certificates': 'Access Certification',
  reports: 'Reports',
  settings: 'Oracle Integration',
  'command-center': 'Oracle API Console',
  'pii-protection': 'PII Data Protection'
};

function resolveStoredPage(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawUrlPage = params.get('page');
    const urlPage = rawUrlPage === 'risk' || rawUrlPage === 'risk-access-requests'
      ? 'risk-controls'
      : rawUrlPage === 'overview'
        ? 'dashboard'
        : rawUrlPage;
    if (urlPage && urlPage !== 'assistant' && (TOP_LEVEL_PAGE_IDS.has(urlPage) || RISK_CHILD_IDS.has(urlPage))) {
      return urlPage;
    }
    const stored = sessionStorage.getItem('activePage') || 'dashboard';
    // Migrate retired Risk routes to Advanced Controls
    if (stored === 'risk' || stored === 'risk-access-requests') return 'risk-controls';
    // Migrate the retired Overview route to Dashboard
    if (stored === 'overview') return 'dashboard';
    // Ask VEYRA is now a floating chat widget, not a page
    if (stored === 'assistant') return 'dashboard';
    if (TOP_LEVEL_PAGE_IDS.has(stored) || RISK_CHILD_IDS.has(stored)) return stored;
  } catch (_) {
    /* fall through to default */
  }
  return 'dashboard';
}

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [currentUser, setCurrentUser] = useState('');
  const [currentPage, setCurrentPage] = useState(() => {
    return resolveStoredPage();
  });
  const [visitedPages, setVisitedPages] = useState<Set<string>>(() => {
    const initial = resolveStoredPage();
    return new Set([initial]);
  });
  const [environmentMode, setEnvironmentMode] = useState<'DEMO' | 'ORACLE_FUSION'>(() => {
    return (localStorage.getItem('environmentMode') as 'DEMO' | 'ORACLE_FUSION') || 'ORACLE_FUSION';
  });
  const [isAdmin, setIsAdmin] = useState(false);
  const [sessionTimeoutMinutes, setSessionTimeoutMinutes] = useState<number>(() => {
    const envVal = (import.meta as any).env?.VITE_SESSION_TIMEOUT_MINUTES;
    const parsed = envVal ? parseInt(envVal, 10) : 0;
    return parsed > 0 ? parsed : 15;
  });
  const [userRole, setUserRole] = useState(() => getActiveUserRole());
  const [userPermissions, setUserPermissions] = useState<string[]>(() => getActiveUserPermissions());
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      return false;
    }
    return true;
  });

  // Desktop: the sidebar is always a slim icon rail that expands on hover (no toggle button);
  // phones/tablets keep the toggle + slide-in drawer
  const [isDesktopViewport, setIsDesktopViewport] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1024);
  const [isRailHoverOpen, setIsRailHoverOpen] = useState(false);
  useEffect(() => {
    const onResize = () => setIsDesktopViewport(window.innerWidth >= 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const isSidebarRail = isDesktopViewport;

  // Automatically close sidebar drawer when resizing down to tablet/mobile viewports
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < 1024 && isSidebarOpen) {
        setIsSidebarOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isSidebarOpen]);
  // Manual expand/collapse for the Risk Management parent group.
  // The group is additionally force-expanded whenever a Risk child page is active.
  const [riskGroupOpen, setRiskGroupOpen] = useState(false);

  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string>('');

  // Topbar user account dropdown menu state
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  // The account menu lives in the hover rail: close it when the rail slides shut
  useEffect(() => {
    if (isSidebarRail && !isRailHoverOpen) setUserMenuOpen(false);
  }, [isSidebarRail, isRailHoverOpen]);
  // The hover rail must never stay stuck open (its mouseleave can be missed after
  // login, browser popups or a page change under a still cursor): reset it on
  // login / page change and when the window loses focus.
  useEffect(() => { setIsRailHoverOpen(false); }, [isLoggedIn, currentPage]);
  useEffect(() => {
    const close = () => setIsRailHoverOpen(false);
    window.addEventListener('blur', close);
    document.documentElement.addEventListener('mouseleave', close);
    return () => {
      window.removeEventListener('blur', close);
      document.documentElement.removeEventListener('mouseleave', close);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Restore authenticated session and environment mode from active session storage on mount,
  // verifying session validity with the backend
  useEffect(() => {
    const token = getActiveAuthToken();
    const user = getActiveUserEmail();
    const savedEnv = (localStorage.getItem('environmentMode') || sessionStorage.getItem('environmentMode')) as 'DEMO' | 'ORACLE_FUSION' | null;
    if (savedEnv) {
      setEnvironmentMode(savedEnv);
    }

    if (!token || !user) {
      clearActiveAuthSession();
      setIsLoggedIn(false);
      setCurrentUser('');
      setIsAdmin(false);
      setUserRole('');
      setUserPermissions([]);
      setAuthChecked(true);
      return;
    }

    async function verifyAuth() {
      try {
        const res = await api.getSessionStatus();
        if (res && res.loggedIn && res.email) {
          setIsLoggedIn(true);
          setCurrentUser(res.email);
          setIsAdmin(!!res.isAdmin);
          setUserRole(res.role || '');
          setUserPermissions(Array.isArray(res.permissions) ? res.permissions : []);
          setActiveAuthSession(token, res.email, res.role || '', Array.isArray(res.permissions) ? res.permissions : []);
          if (res.environmentMode) {
            setEnvironmentMode(res.environmentMode);
            localStorage.setItem('environmentMode', res.environmentMode);
          }
          if (res.sessionTimeoutMinutes && typeof res.sessionTimeoutMinutes === 'number' && res.sessionTimeoutMinutes > 0) {
            setSessionTimeoutMinutes(res.sessionTimeoutMinutes);
          }
        } else {
          clearActiveAuthSession();
          setIsLoggedIn(false);
          setCurrentUser('');
          setIsAdmin(false);
          setUserRole('');
          setUserPermissions([]);
        }
      } catch (err) {
        console.warn('Session verification failed, redirecting to login:', err);
        clearActiveAuthSession();
        setIsLoggedIn(false);
        setCurrentUser('');
        setIsAdmin(false);
        setUserRole('');
        setUserPermissions([]);
      } finally {
        setAuthChecked(true);
      }
    }

    verifyAuth();
  }, []);

  // Listen for session expiration and account deactivation events dispatched across the app
  useEffect(() => {
    const handleAuthExpired = () => {
      console.warn('Authentication session expired. Prompting for credentials.');
      handleLogout('EXPIRED');
    };
    const handleAuthDisabled = (event: Event) => {
      const customEvent = event as CustomEvent<{ message?: string }>;
      console.warn('Account disabled or inactive. Terminating session.');
      handleLogout('DISABLED', customEvent.detail?.message);
    };
    window.addEventListener('auth:expired', handleAuthExpired);
    window.addEventListener('auth:disabled', handleAuthDisabled);
    return () => {
      window.removeEventListener('auth:expired', handleAuthExpired);
      window.removeEventListener('auth:disabled', handleAuthDisabled);
    };
  }, [currentUser]);

  // States to pass down filters when navigating from cards
  const [initialRolesCategory, setInitialRolesCategory] = useState('ALL');
  const [rolesNavKey, setRolesNavKey] = useState(0);
  const [initialUsersFilter, setInitialUsersFilter] = useState('ALL');
  const [usersNavKey, setUsersNavKey] = useState(0);
  const [initialAuditProduct, setInitialAuditProduct] = useState<string | undefined>(undefined);
  const [initialAuditBO, setInitialAuditBO] = useState<string | undefined>('document_records');
  const [initialAuditFromDate, setInitialAuditFromDate] = useState<string | undefined>(undefined);
  const [initialAuditToDate, setInitialAuditToDate] = useState<string | undefined>(undefined);
  const [auditNavKey, setAuditNavKey] = useState(0);
  const [riskControlsNavKey, setRiskControlsNavKey] = useState(0);
  const [initialRiskLifecycleFilter, setInitialRiskLifecycleFilter] = useState<LifecycleNavigationFilter | undefined>();
  const [reportsNavKey, setReportsNavKey] = useState(0);
  const [initialCertId, setInitialCertId] = useState<string | null>(null);
  const [faqQuestion, setFaqQuestion] = useState('');
  const [isChatOpen, setIsChatOpen] = useState(false);

  // Stack navigation history item definition (for deep entity investigations)
  interface InvestigationHistoryItem {
    kind: 'entity' | 'query';
    type?: 'role' | 'user';
    id: string; // roleCode or username or investigationId
    name?: string; // displayName
    initialTab?: string;
    sourcePage?: string;
  }

  // Active investigation workspace entity state
  const [activeInvestigation, setActiveInvestigation] = useState<{
    type: 'role' | 'user';
    id: string; // roleCode or username
    name: string; // displayName
    initialTab?: string;
    sourcePage?: string;
  } | null>(null);

  // Active query-level investigation snapshot state (same tab)
  const [activeQueryInvestigation, setActiveQueryInvestigation] = useState<string | null>(null);

  // Stack navigation history state for entity investigation
  const [investigationHistory, setInvestigationHistory] = useState<InvestigationHistoryItem[]>([]);

  // Dedicated Page-Internal Back State
  // Back button MUST end on the current page and NOT switch across sidebar pages.
  const [internalPageBack, setInternalPageBack] = useState<{
    canGoBack: boolean;
    onBack: () => void;
    label?: string;
  } | null>(null);

  // Back button visibility & target resolution
  const isAtDashboardHome = currentPage === 'dashboard' && !activeInvestigation && !activeQueryInvestigation;
  const canGoBack = !isAtDashboardHome;

  const backTargetTitle = internalPageBack?.canGoBack && internalPageBack?.label
    ? internalPageBack.label
    : (activeInvestigation
      ? (PAGE_TITLE_MAP[activeInvestigation.sourcePage || currentPage] || 'Previous Page')
      : (activeQueryInvestigation ? 'Ask VEYRA' : 'Dashboard'));

  // Back Button Handler: strictly page-scoped
  const handleNavigateBack = () => {
    // 1. If in nested investigation entities, pop back to previous entity
    if (investigationHistory.length > 1) {
      handleBack();
      return;
    }

    // 2. If single active investigation / query, close back to the host page (or Ask VEYRA chat)
    if (activeInvestigation || activeQueryInvestigation) {
      const returnToAssistant = Boolean(
        activeQueryInvestigation ||
        activeInvestigation?.sourcePage === 'assistant' ||
        investigationHistory[0]?.kind === 'query'
      );
      handleClose(returnToAssistant);
      return;
    }

    // 3. If the active page registered an internal back action (e.g. Report details -> All Reports, Role drawer -> Roles Catalog)
    if (internalPageBack?.canGoBack && internalPageBack.onBack) {
      internalPageBack.onBack();
      return;
    }

    // 4. Default: If on any non-dashboard page, navigate back to Dashboard home!
    if (currentPage !== 'dashboard') {
      handlePageSelect('dashboard');
    }
  };

  // URL synchronization helpers
  const updateUrlForInvestigation = (item: InvestigationHistoryItem) => {
    try {
      let newUrl = '';
      if (item.kind === 'query') {
        newUrl = `/?investigationId=${encodeURIComponent(item.id)}`;
      } else {
        const source = item.sourcePage || currentPage;
        newUrl = `/?page=${encodeURIComponent(source)}&investigate=${item.type || 'user'}&id=${encodeURIComponent(item.id)}`;
      }
      window.history.pushState({ page: currentPage, investigation: item }, '', newUrl);
    } catch (_) { }
  };

  const resetUrlToCurrentPage = () => {
    try {
      window.history.pushState({ page: currentPage }, '', `/?page=${currentPage}`);
    } catch (_) { }
  };

  const handleOpenQueryInvestigation = (invId: string, _payload?: any) => {
    const item: InvestigationHistoryItem = { kind: 'query', id: invId };
    setInvestigationHistory([item]);
    setActiveQueryInvestigation(invId);
    setActiveInvestigation(null);
    setIsSidebarOpen(false);
    updateUrlForInvestigation(item);
  };

  const handleInvestigate = (type: 'role' | 'user', id: string, name: string, initialTab?: string, sourcePage?: string) => {
    const resolvedSource = sourcePage || currentPage || 'dashboard';
    const entity = { type, id, name, initialTab, sourcePage: resolvedSource };
    const item: InvestigationHistoryItem = { kind: 'entity', type, id, name, initialTab, sourcePage: resolvedSource };
    setInvestigationHistory([item]);
    setActiveInvestigation(entity);
    setActiveQueryInvestigation(null);
    setIsSidebarOpen(false); // Focused workspace collapses sidebar
    updateUrlForInvestigation(item);
  };

  const handleNavigate = (type: 'role' | 'user', id: string, name: string, initialTab?: string) => {
    const resolvedSource = activeInvestigation?.sourcePage || currentPage || 'dashboard';
    const entity = { type, id, name, initialTab, sourcePage: resolvedSource };
    const item: InvestigationHistoryItem = { kind: 'entity', type, id, name, initialTab, sourcePage: resolvedSource };
    const nextInv = [...investigationHistory, item];
    setInvestigationHistory(nextInv);
    setActiveInvestigation(entity);
    updateUrlForInvestigation(item);
  };

  const handleInvestigateFromQuery = (type: 'role' | 'user', id: string, name: string) => {
    const resolvedSource = 'dashboard';
    const entity = { type, id, name, sourcePage: resolvedSource };
    const item: InvestigationHistoryItem = { kind: 'entity', type, id, name, sourcePage: resolvedSource };
    const base = investigationHistory.length > 0 ? investigationHistory : (activeQueryInvestigation ? [{ kind: 'query', id: activeQueryInvestigation } as InvestigationHistoryItem] : []);
    const nextInv = [...base, item];
    setInvestigationHistory(nextInv);
    setActiveInvestigation(entity);
    updateUrlForInvestigation(item);
  };

  const handleBack = () => {
    setInvestigationHistory(prev => {
      const nextHistory = prev.slice(0, -1);
      if (nextHistory.length === 0) {
        setActiveInvestigation(null);
        setActiveQueryInvestigation(null);
        resetUrlToCurrentPage();
      } else {
        const top = nextHistory[nextHistory.length - 1];
        if (top.kind === 'query') {
          setActiveQueryInvestigation(top.id);
          setActiveInvestigation(null);
          updateUrlForInvestigation(top);
        } else {
          setActiveInvestigation({
            type: top.type || 'user',
            id: top.id,
            name: top.name || top.id,
            initialTab: top.initialTab,
            sourcePage: top.sourcePage
          });
          setActiveQueryInvestigation(null);
          updateUrlForInvestigation(top);
        }
      }
      return nextHistory;
    });
  };

  const handleClose = (reopenAssistant = false) => {
    setInvestigationHistory([]);
    setActiveInvestigation(null);
    setActiveQueryInvestigation(null);
    resetUrlToCurrentPage();
    if (reopenAssistant) {
      setIsChatOpen(true);
    }
  };

  // Browser back & forward navigation listener (popstate)
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      const token = getActiveAuthToken();
      if (!token) {
        setIsLoggedIn(false);
        setCurrentUser('');
        setIsAdmin(false);
        setUserRole('');
        setUserPermissions([]);
        return;
      }

      if (e.state && e.state.investigation) {
        const item = e.state.investigation as InvestigationHistoryItem;
        if (item.kind === 'query') {
          setActiveQueryInvestigation(item.id);
          setActiveInvestigation(null);
        } else {
          setActiveInvestigation({
            type: item.type || 'user',
            id: item.id,
            name: item.name || item.id,
            initialTab: item.initialTab,
            sourcePage: item.sourcePage
          });
          setActiveQueryInvestigation(null);
        }
      } else {
        const params = new URLSearchParams(window.location.search);
        const urlPage = params.get('page');
        if (urlPage && urlPage !== 'assistant' && (TOP_LEVEL_PAGE_IDS.has(urlPage) || RISK_CHILD_IDS.has(urlPage))) {
          setCurrentPage(urlPage);
          sessionStorage.setItem('activePage', urlPage);
        }
        setActiveInvestigation(null);
        setActiveQueryInvestigation(null);
        setInvestigationHistory([]);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Keep the URL ?page= and sessionStorage in step with the page actually shown, whatever
  // changed it (sidebar, logout reset, etc.). A refresh then always reopens the same page
  // instead of a stale one left in the address bar. replaceState: no extra history entries.
  useEffect(() => {
    try {
      sessionStorage.setItem('activePage', currentPage);
      const url = new URL(window.location.href);
      if (url.searchParams.get('page') !== currentPage) {
        url.searchParams.set('page', currentPage);
        window.history.replaceState(window.history.state, '', url.toString());
      }
    } catch (_) {
      /* URL sync is best-effort */
    }
  }, [currentPage]);

  // Support Alt + ArrowLeft and Alt + ArrowRight keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (isInput) return;

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleNavigateBack();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // Check URL on startup for direct link or refresh
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const invId = params.get('investigationId');
    const investigateType = params.get('investigate');
    const entityId = params.get('id');
    const pageParam = params.get('page') || undefined;
    const path = window.location.pathname;

    if (invId) {
      handleOpenQueryInvestigation(invId);
    } else if (investigateType && entityId) {
      const type = investigateType === 'role' ? 'role' : 'user';
      handleInvestigate(type, entityId, entityId, undefined, pageParam || 'roles');
    } else if (path.includes('/investigation/user/')) {
      const username = decodeURIComponent(path.split('/investigation/user/')[1] || '').trim();
      if (username) {
        handleInvestigate('user', username, username, undefined, 'dashboard');
      }
    } else if (path.includes('/investigation/role/')) {
      const roleCode = decodeURIComponent(path.split('/investigation/role/')[1] || '').trim();
      if (roleCode) {
        handleInvestigate('role', roleCode, roleCode, undefined, 'dashboard');
      }
    }
  }, []);

  const handlePageSelect = (pageId: string, filter?: any) => {
    if (pageId === 'risk' || pageId === 'risk-access-requests') {
      pageId = 'risk-controls';
    } else if (pageId === 'overview') {
      pageId = 'dashboard';
    }
    // Ask VEYRA lives in the floating chat widget: open it instead of navigating.
    if (pageId === 'assistant') {
      if (typeof filter === 'string' && filter.trim()) setFaqQuestion(filter);
      setIsChatOpen(true);
      return;
    }
    // Any other navigation closes the Ask VEYRA overlay.
    setIsChatOpen(false);
    const rolesCat = pageId === 'roles' ? (typeof filter === 'string' ? filter : 'ALL') : 'ALL';
    const usersFilt = pageId === 'users' ? (typeof filter === 'string' ? filter : 'ALL') : 'ALL';
    const certId = pageId === 'risk-certificates' ? (typeof filter === 'string' ? filter : null) : null;

    let auditProd: string | undefined = undefined;
    let auditBO: string | undefined = undefined;
    let auditFrom: string | undefined = undefined;
    let auditTo: string | undefined = undefined;

    if (pageId === 'audit') {
      if (typeof filter === 'object' && filter !== null) {
        auditProd = filter.product || undefined;
        auditBO = filter.businessObject || undefined;
        auditFrom = filter.fromDate || undefined;
        auditTo = filter.toDate || undefined;
      } else if (typeof filter === 'string') {
        auditBO = filter;
      }
    }

    if (
      currentPage === pageId &&
      !activeInvestigation &&
      !activeQueryInvestigation &&
      currentPage === 'dashboard'
    ) {
      return;
    }

    setCurrentPage(pageId);
    sessionStorage.setItem('activePage', pageId);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('page', pageId);
      url.searchParams.delete('investigationId');
      window.history.pushState({ page: pageId }, '', url.toString());
    } catch (_) {
      /* URL sync is best-effort; sessionStorage remains authoritative */
    }
    setVisitedPages(prev => {
      if (prev.has(pageId)) return prev;
      const next = new Set(prev);
      next.add(pageId);
      return next;
    });
    handleClose(); // Clear investigation when switching screens
    setInternalPageBack(null); // Clear internal page back state for the newly selected page

    if (pageId === 'roles') {
      setInitialRolesCategory(rolesCat);
      setRolesNavKey(prev => prev + 1);
    } else {
      setInitialRolesCategory('ALL');
    }
    if (pageId === 'users') {
      setInitialUsersFilter(usersFilt);
      setUsersNavKey(prev => prev + 1);
    } else {
      setInitialUsersFilter('ALL');
    }
    if (pageId === 'audit') {
      setInitialAuditProduct(auditProd);
      setInitialAuditBO(auditBO);
      setInitialAuditFromDate(auditFrom);
      setInitialAuditToDate(auditTo);
      setAuditNavKey(prev => prev + 1);
    }
    if (pageId === 'risk-controls') {
      setInitialRiskLifecycleFilter(filter && typeof filter === 'object' && (filter.domain === 'ACCESS' || filter.domain === 'TRANSACTION') && (filter.kind === 'control' || filter.kind === 'incident') && typeof filter.status === 'string' ? filter : undefined);
      setRiskControlsNavKey(prev => prev + 1);
    }
    if (pageId === 'reports') {
      setReportsNavKey(prev => prev + 1);
    }
    setInitialCertId(certId);

    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setIsSidebarOpen(false); // Mobile drawer closes on selection
    } else {
      setIsSidebarOpen(true); // Normal pages default to visible sidebar
    }
  };
  // Synchronize settings for administrator sessions
  useEffect(() => {
    async function fetchServerSettings() {
      if (!isLoggedIn || !currentUser) {
        return;
      }

      // /settings is an administrator-only endpoint requiring ORACLE_INTEGRATION privilege.
      // Non-admin roles (e.g. Audit Manager, Supervisor, Audit User) should not query this endpoint.
      const normalizedRole = (userRole || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
      const hasIntegrationPriv = userPermissions.includes('ORACLE_INTEGRATION') || userPermissions.includes('ALL');
      if (!isAdmin && normalizedRole !== 'SITE_ADMIN' && !hasIntegrationPriv) {
        return;
      }

      try {
        const settings = await api.getSettings();
        if (settings?.mode) {
          setEnvironmentMode(settings.mode);
          localStorage.setItem('environmentMode', settings.mode);
        }
        setIsAdmin(true);
      } catch (err: any) {
        if (err?.status !== 401 && err?.status !== 403) {
          console.warn('Failed to sync server settings:', err?.message || err);
        }
      }
    }
    fetchServerSettings();
  }, [isLoggedIn, currentUser, isAdmin, userRole, userPermissions]);

  // If a session lands on any page they are not authorized to view, seamlessly redirect to Dashboard
  useEffect(() => {
    if (authChecked && isLoggedIn && currentPage !== 'dashboard') {
      const auth: AuthContext = { isAdmin, role: userRole, permissions: userPermissions };
      if (!canAccessPage(currentPage, auth)) {
        handlePageSelect('dashboard');
      }
    }
  }, [authChecked, isLoggedIn, currentPage, isAdmin, userRole, userPermissions]);

  const handleLoginSuccess = (
    username: string,
    token: string,
    envMode?: 'DEMO' | 'ORACLE_FUSION',
    auth?: { role?: string; permissions?: string[]; isAdmin?: boolean; sessionTimeoutMinutes?: number }
  ) => {
    const role = auth?.role || '';
    const permissions = Array.isArray(auth?.permissions) ? auth!.permissions! : [];
    setActiveAuthSession(token, username, role, permissions);
    setCurrentUser(username);
    setIsAdmin(auth?.isAdmin === true);
    setUserRole(role);
    setUserPermissions(permissions);
    setSessionExpiredNotice('');
    if (auth?.sessionTimeoutMinutes && typeof auth.sessionTimeoutMinutes === 'number' && auth.sessionTimeoutMinutes > 0) {
      setSessionTimeoutMinutes(auth.sessionTimeoutMinutes);
    }
    setIsLoggedIn(true);
    setAuthChecked(true);
    if (envMode) {
      setEnvironmentMode(envMode);
      localStorage.setItem('environmentMode', envMode);
    }
  };

  const handleLogout = async (reason: 'MANUAL' | 'EXPIRED' | 'DISABLED' = 'MANUAL', customNotice?: string) => {
    try {
      await api.logout();
    } catch (err) {
      console.error('Failed to logout cleanly from server:', err);
    }
    clearActiveAuthSession();
    clearSecuritySession(currentUser);
    clearClientApiCache();
    setIsLoggedIn(false);
    setCurrentUser('');
    setIsAdmin(false);
    setUserRole('');
    setUserPermissions([]);
    setCurrentPage('dashboard');
    setIsSidebarOpen(true);
    handleClose();
    setVisitedPages(new Set(['dashboard']));
    setInternalPageBack(null);

    if (reason === 'DISABLED') {
      setSessionExpiredNotice(customNotice || 'Your account is disabled or inactive. Please contact your system administrator.');
    } else if (reason === 'EXPIRED') {
      setSessionExpiredNotice('Your session has expired due to inactivity. Please log in again.');
    } else {
      setSessionExpiredNotice('');
    }
  };

  // Session Inactivity Monitoring & Warning Hook (AC1, AC2, AC3, AC4, AC5)
  const {
    isWarningOpen,
    secondsRemaining,
    handleStayLoggedIn,
    handleLogoutNow
  } = useSessionTimeout({
    isLoggedIn,
    onLogout: (reason) => handleLogout(reason),
    timeoutSeconds: sessionTimeoutMinutes * 60,
    warningSeconds: 60       // 60 seconds warning modal
  });

  const urlParams = new URLSearchParams(window.location.search);
  const investigationId = urlParams.get('investigationId');

  if (!authChecked) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', backgroundColor: 'var(--bg-primary)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
          <ShieldCheck size={40} style={{ color: 'var(--accent-blue)' }} />
          <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', fontWeight: 500 }}>
            Verifying secure session...
          </div>
        </div>
      </div>
    );
  }

  if (!isLoggedIn) {
    return <Login sessionExpiredNotice={sessionExpiredNotice} onLoginSuccess={handleLoginSuccess} />;
  }

  // Helper to extract initials for user avatar
  const getUserInitials = (emailStr: string) => {
    if (!emailStr) return 'AU';
    const namePart = emailStr.split('@')[0];
    const segments = namePart.split('.');
    if (segments.length >= 2) {
      return (segments[0][0] + segments[1][0]).toUpperCase();
    }
    return namePart.substring(0, 2).toUpperCase();
  };

  // Helper to format user display name
  const getUserDisplayName = (emailStr: string) => {
    if (!emailStr) return 'Karthika Gundreddi';
    const namePart = emailStr.split('@')[0];
    const segments = namePart.split('.');
    if (segments.length >= 2) {
      return segments.map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
    }
    return namePart.charAt(0).toUpperCase() + namePart.slice(1);
  };

  // Role label derived from the live session role (never hardcoded to one role).
  const getRoleLabel = (role?: string, upper = false) => {
    const norm = (role || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
    const labels: Record<string, string> = {
      SITE_ADMIN: 'Site Admin',
      AUDIT_MANAGER: 'Audit Manager',
      AUDIT_SUPERVISOR: 'Audit Supervisor',
      AUDIT_USER: 'Audit User',
      SECURITY_ANALYST: 'Security Analyst',
      COMPLIANCE_OFFICER: 'Compliance Officer',
    };
    const label = labels[norm] || (norm ? norm.split('_').map(w => w.charAt(0) + w.slice(1).toLowerCase()).join(' ') : 'Audit Manager');
    return upper ? label.toUpperCase() : label;
  };

  // Structured Navigation Hierarchy
  interface NavItem {
    id: string;
    label: string;
    icon: any;
    adminOnly?: boolean;
    isGroup?: boolean;
    onClick?: () => void;
  }

  // Administration navigation: Dashboard, User Management (users),
  // Oracle Integration (settings), Oracle API Console (command-center).
  // Privilege enforcement via canAccessPage + isDeniedPage; unauthorized users
  // see only modules permitted by their assigned privileges.
  const allNavItems: NavItem[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'assistant', label: 'Ask VEYRA', icon: Sparkles },
    { id: 'users', label: 'Users List', icon: UserCheck },
    { id: 'user-management', label: 'User Management', icon: Users },
    { id: 'roles', label: 'Roles Catalog', icon: Award },
    { id: 'audit', label: 'Audit Trail', icon: FileClock },
    { id: 'risk', label: 'Risk Management', icon: ShieldAlert, isGroup: true },
    { id: 'reports', label: 'Reports', icon: FileSpreadsheet },
    { id: 'settings', label: 'Oracle Integration', icon: SettingsIcon },
    { id: 'command-center', label: 'Oracle API Console', icon: Terminal },
    { id: 'pii-protection', label: 'PII Data Protection', icon: Lock }
  ];

  // Risk Management is a parent group: expanded while a child page is active,
  // otherwise follows the manual toggle. Clicking the parent never navigates.
  const isRiskChildActive = RISK_CHILD_IDS.has(currentPage) && !activeInvestigation;
  const isRiskGroupExpanded = riskGroupOpen || isRiskChildActive;

  const pageLabelMap = new Map<string, string>();
  allNavItems.forEach(n => pageLabelMap.set(n.id, n.label));
  RISK_CHILDREN.forEach(c => pageLabelMap.set(c.id, c.label));

  const authCtx: AuthContext = { isAdmin, role: userRole, permissions: userPermissions };
  // Risk group shows when the group itself is authorized and any child is reachable (AC3).
  const riskVisible =
    canAccessPage('risk', authCtx) &&
    RISK_CHILDREN.some((c) => canAccessPage(c.id, authCtx));
  // AC6 — denied manual/URL navigation renders access-denied, never protected data.
  const isDeniedPage = isLoggedIn && authChecked && !canAccessPage(currentPage, authCtx);

  // Sidebar body, shared by the full sidebar and the collapsed hover-expand rail (desktop)
  const sidebarContent = (
    <>

        {/* Brand Header */}
        <div className="logo-container" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span className="ui-sb-logo-mark" onClick={() => handlePageSelect('dashboard')} aria-hidden="true"><img className="sb-logo-body" src="/logo-body.png" alt="" draggable={false} /><img className="sb-logo-dot" src="/logo-dot.png" alt="" draggable={false} /></span>
          <span className="logo-text" onClick={() => handlePageSelect('dashboard')} style={{ letterSpacing: '-0.01em', fontSize: '1.24rem', fontWeight: 800 }}>
            CLAAPS VEYRA
          </span>
          <button
            type="button"
            className="sidebar-close-btn"
            onClick={(e) => {
              e.stopPropagation();
              setIsSidebarOpen(false);
            }}
            aria-label="Close navigation drawer"
            title="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        {/* Clean Navigation Links */}
        <nav className="nav-links" aria-label="Primary">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            {allNavItems
              .filter(item => item.id !== 'assistant') // Ask VEYRA opens from the floating icon
              .filter(item => item.isGroup ? riskVisible : canAccessPage(item.id, authCtx))
              .map(item => {
                // Risk Management parent group: expands/collapses, never navigates
                if (item.isGroup && item.id === 'risk') {
                  const GroupIcon = item.icon;
                  return (
                    <div key={item.id}>
                      <a
                        href="#risk"
                        className={`nav-link ${isRiskChildActive ? 'group-active' : ''}`}
                        aria-expanded={isRiskGroupExpanded}
                        aria-label="Risk Management navigation group"
                        onClick={(e) => {
                          e.preventDefault();
                          setRiskGroupOpen(prev => !prev);
                        }}
                        style={isRiskChildActive ? { backgroundColor: 'rgba(255, 255, 255, 0.06)', color: '#FFFFFF' } : undefined}
                      >
                        <GroupIcon size={17} strokeWidth={isRiskChildActive ? 2.2 : 1.8} style={{ flexShrink: 0 }} />
                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>{item.label}</span>
                        {isRiskGroupExpanded ? <ChevronDown size={14} style={{ flexShrink: 0 }} /> : <ChevronRight size={14} style={{ flexShrink: 0 }} />}
                      </a>
                      {isRiskGroupExpanded && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem', marginTop: '0.15rem', marginLeft: '1.35rem', paddingLeft: '0.6rem', borderLeft: '1px solid rgba(255, 255, 255, 0.12)' }} role="group" aria-label="Risk Management pages">
                          {RISK_CHILDREN.filter(child => canAccessPage(child.id, authCtx)).map(child => {
                            const ChildIcon = child.icon;
                            const isChildActive = currentPage === child.id && !activeInvestigation && !isChatOpen;
                            return (
                              <a
                                key={child.id}
                                href={`#${child.id}`}
                                className={`nav-link nav-link-child ${isChildActive ? 'active' : ''}`}
                                aria-current={isChildActive ? 'page' : undefined}
                                onClick={(e) => {
                                  e.preventDefault();
                                  handlePageSelect(child.id);
                                }}
                                style={{ fontSize: '0.82rem', padding: '0.5rem 0.7rem' }}
                              >
                                <ChildIcon size={15} strokeWidth={isChildActive ? 2.2 : 1.8} style={{ flexShrink: 0 }} />
                                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{child.label}</span>
                              </a>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }
                const Icon = item.icon;
                const isActive = item.id === 'assistant' ? isChatOpen : (currentPage === item.id && !activeInvestigation && !isChatOpen);
                return (
                  <a
                    key={item.id}
                    href={`#${item.id}`}
                    className={`nav-link ${isActive ? 'active' : ''}`}
                    onClick={(e) => {
                      e.preventDefault();
                      if (item.onClick) {
                        item.onClick();
                      } else {
                        handlePageSelect(item.id);
                      }
                    }}
                  >
                    <Icon size={17} strokeWidth={isActive ? 2.2 : 1.8} style={{ flexShrink: 0 }} />
                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span>
                  </a>
                );
              })}
          </div>
        </nav>

        {/* Account menu: avatar card at the bottom of the sidebar; the menu flows up from it */}
        <div ref={userMenuRef} className="sb-profile">
          <AnimatePresence>
            {userMenuOpen && (
              <motion.div
                key="sb-profile-menu"
                className="sb-profile-menu"
                role="menu"
                initial={{ opacity: 0, y: 24, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 16, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 380, damping: 28, mass: 0.8 }}
              >
                <motion.div
                  initial="hidden"
                  animate="show"
                  variants={{ show: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } } }}
                >
                  <motion.div variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }} className="sb-profile-menu-head">
                    <div className="sb-profile-menu-name">{getUserDisplayName(currentUser)}</div>
                    <div className="sb-profile-menu-email">{currentUser || 'admin@admin.com'}</div>
                    <span className={`sb-profile-menu-role ${isAdmin ? 'is-admin' : ''}`}>{getRoleLabel(userRole, true)}</span>
                  </motion.div>
                  <motion.button
                    variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}
                    type="button"
                    role="menuitem"
                    className="veyra-menu-btn"
                    onClick={() => {
                      setUserMenuOpen(false);
                      setAccountSettingsOpen(true);
                    }}
                  >
                    <SettingsIcon size={15} style={{ color: '#64748B' }} />
                    <span>Account Settings</span>
                  </motion.button>
                  <div className="sb-profile-menu-sep" />
                  <motion.button
                    variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}
                    type="button"
                    role="menuitem"
                    className="veyra-menu-btn veyra-menu-logout"
                    onClick={() => {
                      setUserMenuOpen(false);
                      handleLogout('MANUAL');
                    }}
                  >
                    <LogOut size={15} />
                    <span style={{ fontWeight: 600 }}>Sign Out / Logout</span>
                  </motion.button>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          <button
            type="button"
            className={`sb-profile-btn ${userMenuOpen ? 'is-open' : ''}`}
            onClick={() => setUserMenuOpen(prev => !prev)}
            title="User Account Options & Sign Out"
            aria-haspopup="menu"
            aria-expanded={userMenuOpen}
          >
            <div className="sb-profile-avatar">{getUserInitials(currentUser)}</div>
            <div className="sb-profile-text">
              <span className="sb-profile-name">{getUserDisplayName(currentUser)}</span>
              <span className="sb-profile-role">{getRoleLabel(userRole)}</span>
            </div>
            <ChevronUp size={15} className="sb-profile-chevron" />
          </button>
        </div>

        {/* Sidebar Footer */}
        <div className="sidebar-footer">
          <div className="sidebar-brand-motto">A SAFER TOMORROW</div>
          <div className="sidebar-copyright">© 2026 CLAAPS VEYRA. All rights reserved.</div>
        </div>
    </>
  );

  return (
    <div className="app-container">

      {/* Mobile Drawer Backdrop */}
      {isSidebarOpen && (
        <div
          className="sidebar-mobile-backdrop"
          onClick={() => setIsSidebarOpen(false)}
          aria-label="Close navigation sidebar"
        />
      )}

      {/* Crisp White Enterprise Navigation Sidebar */}
      {/* Desktop: blur the page behind the hover sidebar while it is expanded */}
      {isSidebarRail && (
        <div
          className={`sidebar-rail-backdrop${isRailHoverOpen ? ' is-open' : ''}`}
          aria-hidden="true"
          // Anywhere outside the rail is this backdrop: touching it closes the rail.
          onMouseEnter={() => setIsRailHoverOpen(false)}
          onMouseMove={() => setIsRailHoverOpen(false)}
          onMouseDown={() => setIsRailHoverOpen(false)}
        />
      )}

      {isSidebarRail ? (
        <div className="ui-sb-rail-slot">
          <Sidebar open={isRailHoverOpen} setOpen={setIsRailHoverOpen}>
            <DesktopSidebar className="sidebar ui-sb-rail" openWidth={255} closedWidth={68}>
              {sidebarContent}
            </DesktopSidebar>
          </Sidebar>
        </div>
      ) : (
        <aside className={`sidebar ${!isSidebarOpen ? 'collapsed' : ''}`}>
          {sidebarContent}
        </aside>
      )}

      {/* Main Panel Viewport */}
      <main className="main-content">

        {/* Topbar matching Blue Gradient Theme */}
        <header className={`topbar${isChatOpen ? ' topbar--veyra-glass' : ''}`}>
          <div className="topbar-left-section">
            <button
              onClick={() => setIsSidebarOpen(prev => !prev)}
              className="topbar-menu-btn topbar-sidebar-toggle"
              title={isSidebarOpen ? 'Collapse Navigation Sidebar' : 'Expand Navigation Sidebar'}
            >
              <PanelLeft size={16} />
            </button>

            {/* Dedicated Top-Left Back Button: hidden on Dashboard home, active & clickable on every other page */}
            {!isAtDashboardHome && (
              <>
                <button
                  type="button"
                  onClick={handleNavigateBack}
                  className="topbar-menu-btn topbar-nav-back-btn active"
                  title={`Back to ${backTargetTitle}`}
                  aria-label={`Back to ${backTargetTitle}`}
                  style={{ cursor: 'pointer' }}
                >
                  <ArrowLeft size={15} />
                  <span>Back</span>
                </button>

                {/* Subtle separator */}
                <div className="topbar-divider" />
              </>
            )}

            {/* Breadcrumb Context Indicator with Clickable Navigation */}
            <div className="topbar-breadcrumbs">
              {isChatOpen ? (
                <>
                  <span
                    className="breadcrumb-ancestor"
                    onClick={() => handlePageSelect('dashboard')}
                    title="Back to Dashboard"
                  >
                    Dashboard
                  </span>
                  <span className="breadcrumb-separator">/</span>
                  <span className="breadcrumb-current">Ask VEYRA</span>
                </>
              ) : activeInvestigation ? (
                <>
                  <span
                    className="breadcrumb-ancestor"
                    onClick={() => handlePageSelect('dashboard')}
                    title="Back to Dashboard"
                  >
                    Dashboard
                  </span>
                  <span className="breadcrumb-separator">/</span>
                  {activeInvestigation.sourcePage && activeInvestigation.sourcePage !== 'dashboard' && (
                    <>
                      <span
                        className="breadcrumb-ancestor"
                        onClick={() => handleClose(activeInvestigation.sourcePage === 'assistant')}
                        title={`Back to ${PAGE_TITLE_MAP[activeInvestigation.sourcePage] || 'Previous Page'}`}
                      >
                        {PAGE_TITLE_MAP[activeInvestigation.sourcePage] || 'Previous Page'}
                      </span>
                      <span className="breadcrumb-separator">/</span>
                    </>
                  )}
                  <span className="breadcrumb-current">{activeInvestigation.name}</span>
                </>
              ) : activeQueryInvestigation ? (
                <>
                  <span
                    className="breadcrumb-ancestor"
                    onClick={() => handlePageSelect('dashboard')}
                    title="Back to Dashboard"
                  >
                    Dashboard
                  </span>
                  <span className="breadcrumb-separator">/</span>
                  <span
                    className="breadcrumb-ancestor"
                    onClick={() => handleClose(true)}
                    title="Back to Ask VEYRA"
                  >
                    Ask VEYRA
                  </span>
                  <span className="breadcrumb-separator">/</span>
                  <span className="breadcrumb-current">Investigation Details</span>
                </>
              ) : currentPage === 'dashboard' ? (
                <span className="breadcrumb-current">Dashboard</span>
              ) : RISK_CHILD_IDS.has(currentPage) ? (
                <>
                  <span
                    className="breadcrumb-ancestor"
                    onClick={() => handlePageSelect('dashboard')}
                    title="Back to Dashboard"
                  >
                    Dashboard
                  </span>
                  <span className="breadcrumb-separator">/</span>
                  <span className="breadcrumb-ancestor">Risk Management</span>
                  <span className="breadcrumb-separator">/</span>
                  <span className="breadcrumb-current">{pageLabelMap.get(currentPage) || 'Dashboard'}</span>
                </>
              ) : (
                <>
                  <span
                    className="breadcrumb-ancestor"
                    onClick={() => handlePageSelect('dashboard')}
                    title="Back to Dashboard"
                  >
                    Dashboard
                  </span>
                  <span className="breadcrumb-separator">/</span>
                  <span className="breadcrumb-current">{pageLabelMap.get(currentPage) || 'Dashboard'}</span>
                </>
              )}
            </div>
          </div>

          <div className="topbar-right-section">
          </div>
        </header>

        {/* View Switcher wrapper with display toggling to preserve component states */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>

          {/* Main page content wrapper */}
          <div style={{
            flex: 1,
            display: (activeInvestigation || activeQueryInvestigation) ? 'none' : 'block',
            height: '100%',
            overflowY: 'auto'
          }}>
            {isDeniedPage ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '2rem' }}>
                <div className="glass-panel" role="alert" style={{ maxWidth: '460px', width: '100%', padding: '2.5rem', textAlign: 'center' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '56px', height: '56px', borderRadius: '50%', backgroundColor: 'rgba(239, 68, 68, 0.1)', marginBottom: '1.25rem' }}>
                    <Lock size={26} style={{ color: 'var(--accent-red)' }} />
                  </div>
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: '0 0 0.5rem 0' }}>Access Denied</h2>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', margin: '0 0 1.5rem 0' }}>
                    You don&apos;t have permission to view {pageLabelMap.get(currentPage) || 'this page'}. Contact your administrator if you need access.
                  </p>
                  <button type="button" className="btn btn-primary" style={{ padding: '0.65rem 1.5rem' }} onClick={() => handlePageSelect('dashboard')}>
                    Back to Dashboard
                  </button>
                </div>
              </div>
            ) : (
              <>
                {visitedPages.has('dashboard') && (
                  <div style={{ display: currentPage === 'dashboard' ? 'block' : 'none', height: '100%' }}>
                    <Dashboard
                      currentUser={currentUser}
                      userRole={userRole}
                      environmentMode={environmentMode}
                      onInvestigate={(type, id, name) => handleInvestigate(type, id, name, undefined, 'dashboard')}
                      hasAccess={(pageId) => canAccessPage(pageId, authCtx)}
                      onNavigatePage={(pageId, filter) => {
                        handlePageSelect(pageId, filter);
                      }}
                    />
                  </div>
                )}
                {currentPage === 'users' && (
                  <div style={{ height: '100%' }}>
                    <UsersPage
                      key={`users-${usersNavKey}-${initialUsersFilter}`}
                      initialFilter={initialUsersFilter}
                      isActive={currentPage === 'users'}
                      onInvestigateUser={(userId, displayName) => handleInvestigate('user', userId, displayName, undefined, 'users')}
                      onInspectRole={(roleCode, displayName) => handleInvestigate('role', roleCode, displayName, undefined, 'users')}
                      hasAccess={(pageId) => canAccessPage(pageId, authCtx)}
                      onBack={handleNavigateBack}
                      onRegisterBack={setInternalPageBack}
                    />
                  </div>
                )}
                {currentPage === 'user-management' && (
                  <div style={{ height: '100%' }}>
                    <UserManagementPage
                      hasAccess={(pageId) => canAccessPage(pageId, authCtx)}
                      onInvestigateUser={(userId, displayName) => handleInvestigate('user', userId, displayName, undefined, 'user-management')}
                    />
                  </div>
                )}
                {currentPage === 'roles' && (
                  <div style={{ height: '100%' }}>
                    <RolesPage
                      key={`roles-${rolesNavKey}-${initialRolesCategory}`}
                      initialCategory={initialRolesCategory}
                      isActive={currentPage === 'roles'}
                      onInvestigateRole={(roleCode, displayName) => handleInvestigate('role', roleCode, displayName, undefined, 'roles')}
                      onBack={handleNavigateBack}
                      onRegisterBack={setInternalPageBack}
                    />
                  </div>
                )}
                {currentPage === 'audit' && (
                  <div style={{ height: '100%' }}>
                    <AuditPage
                      key={`audit-${auditNavKey}-${initialAuditProduct || ''}-${initialAuditBO || ''}-${initialAuditFromDate || ''}-${initialAuditToDate || ''}`}
                      initialProductId={initialAuditProduct}
                      initialBOId={initialAuditBO}
                      initialFromDate={initialAuditFromDate}
                      initialToDate={initialAuditToDate}
                      onBack={handleNavigateBack}
                      onRegisterBack={setInternalPageBack}
                    />
                  </div>
                )}
                {currentPage === 'risk-controls' && (
                  <div style={{ height: '100%' }}>
                    <AdvancedControlsPage
                      key={`risk-controls-${riskControlsNavKey}`}
                      environmentMode={environmentMode}
                      useDonutChart
                      initialLifecycleFilter={initialRiskLifecycleFilter}
                      isActive={currentPage === 'risk-controls'}
                      onBack={handleNavigateBack}
                      onRegisterBack={setInternalPageBack}
                      isSidebarOpen={isSidebarOpen}
                      onSetSidebarOpen={setIsSidebarOpen}
                    />
                  </div>
                )}
                {currentPage === 'risk-certificates' && (
                  <div style={{ height: '100%' }}>
                    <AccessCertificatesPage
                      environmentMode={environmentMode}
                      initialCertificationId={initialCertId}
                      isActive={currentPage === 'risk-certificates'}
                      onBack={handleNavigateBack}
                      onRegisterBack={setInternalPageBack}
                    />
                  </div>
                )}
                {currentPage === 'reports' && (
                  <div style={{ height: '100%' }}>
                    <ReportsPage
                      key={`reports-${reportsNavKey}`}
                      environmentMode={environmentMode}
                      canGenerate={isAdmin || userPermissions.map((p) => String(p).toUpperCase()).includes('ALL')}
                      isActive={currentPage === 'reports'}
                      onInvestigateUser={(userId, displayName) => handleInvestigate('user', userId, displayName, undefined, 'reports')}
                      onInspectRole={(roleCode, displayName) => handleInvestigate('role', roleCode, displayName, undefined, 'reports')}
                      onBack={handleNavigateBack}
                      onRegisterBack={setInternalPageBack}
                    />
                  </div>
                )}
                {currentPage === 'settings' && (
                  <div style={{ height: '100%' }}>
                    <SettingsPage
                      environmentMode={environmentMode}
                      setEnvironmentMode={setEnvironmentMode}
                      currentUser={currentUser}
                    />
                  </div>
                )}
                {currentPage === 'command-center' && (
                  <div style={{ height: '100%' }}>
                    <CommandCenter onNavigatePage={handlePageSelect} />
                  </div>
                )}
                {currentPage === 'pii-protection' && (
                  <div style={{ height: '100%' }}>
                    <PiiDataProtection isActive={currentPage === 'pii-protection'} />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Query Investigation View Panel (Same Tab) */}
          {activeQueryInvestigation && !activeInvestigation && (
            <div style={{ flex: 1, height: '100%', overflowY: 'auto' }}>
              <FullInvestigationView
                investigationId={activeQueryInvestigation}
                environmentMode={environmentMode}
                onInvestigate={handleInvestigateFromQuery}
                onNavigatePage={(pageId, filter) => {
                  handlePageSelect(pageId, filter);
                  handleClose();
                }}
                onBack={handleNavigateBack}
              />
            </div>
          )}

          {/* Entity Investigation Workspace Panel */}
          {activeInvestigation && (
            <div style={{ flex: 1, height: '100%', overflowY: 'auto' }}>
              <InvestigationWorkspace
                entity={activeInvestigation}
                onClose={() => handleClose(activeInvestigation.sourcePage === 'assistant')}
                onNavigate={handleNavigate}
                onBack={handleNavigateBack}
                historyCount={investigationHistory.length}
                onNavigateToPage={(pageId) => {
                  handlePageSelect(pageId);
                }}
                environmentMode={environmentMode}
              />
            </div>
          )}
          {/* Ask VEYRA: launcher icon on every page; opens the full Ask VEYRA page over the content area */}
          {isLoggedIn && authChecked && canAccessPage('assistant', authCtx) && (
            <AskVeyraWidget
              open={isChatOpen}
              onOpenChange={setIsChatOpen}
              onQuickPrompt={(question) => handlePageSelect('assistant', question)}
            >
              <Assistant
                currentUser={currentUser}
                initialQuestion={faqQuestion}
                clearInitialQuestion={() => setFaqQuestion('')}
                environmentMode={environmentMode}
                onNavigatePage={(pageId, filter) => {
                  setIsChatOpen(false);
                  handlePageSelect(pageId, filter);
                }}
                onInvestigate={(type, id, name, initialTab) => {
                  setIsChatOpen(false);
                  handleInvestigate(type, id, name, initialTab, 'assistant');
                }}
                onOpenFullInvestigation={(investigationId, payload) => {
                  setIsChatOpen(false);
                  handleOpenQueryInvestigation(investigationId, payload);
                }}
              />
            </AskVeyraWidget>
          )}
        </div>

      </main>

      {/* Session Inactivity Timeout Warning Modal matching Mock Screen 3 */}
      <SessionTimeoutModal
        isOpen={isWarningOpen}
        secondsRemaining={secondsRemaining}
        onStayLoggedIn={handleStayLoggedIn}
        onLogoutNow={handleLogoutNow}
      />

      {/* Account Settings panel (opened from the sidebar account menu) */}
      <AccountSettingsModal
        open={accountSettingsOpen}
        onClose={() => setAccountSettingsOpen(false)}
        email={currentUser || ''}
        displayName={getUserDisplayName(currentUser)}
        initials={getUserInitials(currentUser)}
        roleLabel={getRoleLabel(userRole)}
        isAdmin={isAdmin}
        modules={[
          ...allNavItems.filter(item => !item.isGroup && canAccessPage(item.id, authCtx)).map(item => item.label),
          ...RISK_CHILDREN.filter(child => canAccessPage(child.id, authCtx)).map(child => child.label),
        ]}
        onSignOut={() => {
          setAccountSettingsOpen(false);
          handleLogout('MANUAL');
        }}
      />
    </div >
  );
}
