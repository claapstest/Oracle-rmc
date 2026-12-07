import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  FileClock,
  Filter,
  ShieldAlert,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Calendar,
  AlertCircle,
  Layers,
  ArrowLeft
} from 'lucide-react';
import { api } from '../services/api.js';
import { TableExportControl } from '../components/TableExportControl';
import { EnterpriseExportControl } from '../components/EnterpriseExportControl';
import { TableLoadingState } from '../components/TableLoadingState';

interface AuditProductBO {
  id: string;
  displayName: string;
  isSupported?: boolean;
  status?: string;
}

interface AuditProduct {
  sno?: number;
  id: string;
  displayName: string;
  productName?: string;
  shortCodes: string[];
  mappingStatus?: 'CONFIRMED' | 'UNRESOLVED';
  requiresBusinessObjectType: boolean;
  businessObjects: AuditProductBO[];
}

interface AttributeDetail {
  attribute: string;
  attributeInternalName?: string;
  oldValue?: string;
  newValue?: string;
}

interface AuditLogItem {
  id: string;
  date?: string;
  timestamp: string;
  user?: string;
  userId?: string;
  username: string;
  userInternalName?: string;
  eventType?: string;
  event: string;
  action?: string;
  eventCategory?: string;
  businessObjectType?: string;
  businessObject: string;
  qualifiedBusinessObject?: string;
  description?: string;
  identifier: string;
  attribute?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  details: string;
  attributeDetails?: AttributeDetail[];
  childObjects?: any[];
  impersonator?: string;
}

const MIN_ALLOWED_AUDIT_DATE = '2025-01-01';
const getTodayIsoDate = () => {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const shiftIsoDate = (isoDate: string, deltaDays: number): string => {
  const [y, m, d] = isoDate.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return utc.toISOString().split('T')[0];
};

interface AuditDateChunk {
  fromDate: string;
  toDate: string;
}

/**
 * Splits [fromIso, toIso] into non-overlapping 30-day windows ordered newest-to-oldest.
 */
const build30DayChunks = (fromIso: string, toIso: string): AuditDateChunk[] => {
  const chunks: AuditDateChunk[] = [];
  let curEnd = toIso;
  while (curEnd >= fromIso) {
    const rawStart = shiftIsoDate(curEnd, -29);
    const chunkStart = rawStart < fromIso ? fromIso : rawStart;
    chunks.push({ fromDate: chunkStart, toDate: curEnd });
    curEnd = shiftIsoDate(chunkStart, -1);
  }
  return chunks;
};

/**
 * Splits a timed-out chunk in half (newest half first) down to a 1-day minimum.
 */
const splitChunkInHalf = (chunk: AuditDateChunk): [AuditDateChunk, AuditDateChunk] | null => {
  const [sY, sM, sD] = chunk.fromDate.split('-').map(Number);
  const [eY, eM, eD] = chunk.toDate.split('-').map(Number);
  const startMs = Date.UTC(sY, sM - 1, sD);
  const endMs = Date.UTC(eY, eM - 1, eD);
  const diffDays = Math.round((endMs - startMs) / (24 * 60 * 60 * 1000));
  if (diffDays <= 0) return null;

  const midOffset = Math.floor(diffDays / 2);
  const olderEnd = shiftIsoDate(chunk.fromDate, midOffset);
  const newerStart = shiftIsoDate(olderEnd, 1);
  return [
    { fromDate: newerStart, toDate: chunk.toDate },
    { fromDate: chunk.fromDate, toDate: olderEnd }
  ];
};

const isTimeoutFailure = (msg?: string): boolean => {
  const lower = (msg || '').toLowerCase();
  return (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('did not respond') ||
    lower.includes('econnaborted') ||
    lower.includes('504') ||
    lower.includes('502')
  );
};

const cleanProductName = (name?: string): string => {
  if (!name) return '';
  return name.replace(/\s*\([^)]*\)$/, '').trim();
};

const flattenAuditLogsForExport = (logs: AuditLogItem[]): AuditLogItem[] => {
  const flattened: AuditLogItem[] = [];
  for (const log of logs) {
    if (log.attributeDetails && log.attributeDetails.length > 0) {
      for (const attr of log.attributeDetails) {
        flattened.push({
          ...log,
          attribute: attr.attribute || null,
          oldValue: attr.oldValue || null,
          newValue: attr.newValue || null
        });
      }
    } else {
      flattened.push(log);
    }
  }
  return flattened;
};

/**
 * Normalizes a manually entered date (YYYY-MM-DD) to zero-padded YYYY-MM-DD if valid,
 * or returns null if the string is not a valid calendar date.
 */
const normalizeManualDate = (raw: string): string | null => {
  const s = raw.trim();
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!isoMatch) {
    return null;
  }

  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
};

/**
 * Restricts manual typing/pasting in date inputs to YYYY-MM-DD (max 4-2-2 digits)
 * so extra numbers cannot keep appending without dashes.
 */
const formatIsoDateInput = (raw: string): string => {
  const cleaned = raw.replace(/[^0-9-]/g, '');
  if (!cleaned) return '';

  const rawParts = cleaned.split('-');
  const year = (rawParts[0] || '').slice(0, 4);

  if (rawParts.length === 1) {
    const digits = rawParts[0].slice(0, 8);
    if (digits.length <= 4) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }

  const restDigits = rawParts.slice(1).join('');
  if (rawParts.length === 2) {
    if (restDigits.length === 0) return year ? `${year}-` : '';
    if (restDigits.length <= 2) return `${year}-${restDigits}`;
    return `${year}-${restDigits.slice(0, 2)}-${restDigits.slice(2, 4)}`;
  }

  const month = (rawParts[1] || '').slice(0, 2);
  const day = rawParts.slice(2).join('').slice(0, 2);
  if (!month && !day) return year ? `${year}-` : '';
  return `${year}-${month}-${day}`;
};

interface HybridDateInputProps {
  value: string;
  min: string;
  max: string;
  disabled?: boolean;
  onChange: (val: string) => void;
  onCommit: (val: string) => void;
  onEnter?: () => void;
}

function HybridDateInput({ value, min, max, disabled, onChange, onCommit, onEnter }: HybridDateInputProps) {
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const pickerValue = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';

  const openPicker = () => {
    if (disabled || !pickerRef.current) return;
    const el = pickerRef.current as HTMLInputElement & { showPicker?: () => void };
    if (typeof el.showPicker === 'function') {
      try {
        el.showPicker();
        return;
      } catch {
        // Fallback to focus + click if showPicker throws
      }
    }
    el.focus();
    el.click();
  };

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        type="text"
        inputMode="numeric"
        maxLength={10}
        className="form-input"
        style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem 2.2rem 0.45rem 0.65rem' }}
        placeholder="YYYY-MM-DD"
        value={value}
        onChange={(e) => onChange(formatIsoDateInput(e.target.value))}
        onBlur={(e) => onCommit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onCommit(value);
            onEnter?.();
            return;
          }
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const allowedNavKeys = ['Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
          if (allowedNavKeys.includes(e.key)) return;
          if (!/^[0-9-]$/.test(e.key)) {
            e.preventDefault();
          }
        }}
        disabled={disabled}
      />
      <button
        type="button"
        onClick={openPicker}
        disabled={disabled}
        title="Select date from calendar"
        aria-label="Open calendar"
        style={{
          position: 'absolute',
          right: '0.45rem',
          background: 'none',
          border: 'none',
          padding: '0.2rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-secondary)',
          cursor: disabled ? 'not-allowed' : 'pointer'
        }}
      >
        <Calendar size={15} />
      </button>
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        min={min}
        max={max}
        value={pickerValue}
        onChange={(e) => onCommit(e.target.value)}
        disabled={disabled}
        style={{
          position: 'absolute',
          right: '0.45rem',
          width: '1px',
          height: '1px',
          opacity: 0,
          pointerEvents: 'none'
        }}
      />
    </div>
  );
}

export interface AuditProps {
  initialBOId?: string;
  initialProductId?: string;
  initialFromDate?: string;
  initialToDate?: string;
  onBack?: () => void;
  onRegisterBack?: (config: { canGoBack: boolean; onBack: () => void; label?: string } | null) => void;
}

export default function Audit({
  initialBOId,
  initialProductId,
  initialFromDate,
  initialToDate,
  onBack,
  onRegisterBack
}: AuditProps = {}) {
  // Product Catalog state
  const [products, setProducts] = useState<AuditProduct[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string>(initialProductId || 'hcm');
  const rawInitialBO = typeof initialBOId === 'string'
    ? initialBOId
    : (typeof initialBOId === 'object' && initialBOId !== null
      ? ((initialBOId as any).businessObject || (initialBOId as any).id || '')
      : '');
  const [selectedBOId, setSelectedBOId] = useState<string>(rawInitialBO || 'document_records');

  // Filter state - default to Last 30 Days for fast live REST API queries
  const [fromDate, setFromDate] = useState<string>(() => {
    if (initialFromDate) return initialFromDate;
    return shiftIsoDate(getTodayIsoDate(), -29);
  });
  const [toDate, setToDate] = useState<string>(() => initialToDate || getTodayIsoDate());
  const [userQuery, setUserQuery] = useState<string>('');
  const [actionFilter, setActionFilter] = useState<string>('ALL');

  // Calendar year 2025-present bound handlers
  const validateAndClampDate = (val: string): string | null => {
    const trimmed = val.trim();
    if (!trimmed) return '';
    const normalized = normalizeManualDate(trimmed);
    if (!normalized) {
      setDateWarning('Enter a valid date in YYYY-MM-DD format.');
      return null;
    }
    const maxDate = getTodayIsoDate();
    if (normalized < MIN_ALLOWED_AUDIT_DATE) {
      setDateWarning('Audit records are available from 01 Jan 2025 to present. Prior years are not supported.');
      return MIN_ALLOWED_AUDIT_DATE;
    }
    if (normalized > maxDate) {
      setDateWarning('Future dates beyond the current date are not supported.');
      return maxDate;
    }
    setDateWarning('');
    return normalized;
  };

  const handleFromDateCommit = (val: string) => {
    const clamped = validateAndClampDate(val);
    if (clamped !== null) {
      setFromDate(clamped);
    }
  };

  const handleToDateCommit = (val: string) => {
    const clamped = validateAndClampDate(val);
    if (clamped !== null) {
      setToDate(clamped);
    }
  };

  // Query Results & Status
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [totalRecords, setTotalRecords] = useState<number>(0);
  const [dataSource, setDataSource] = useState<string>('');
  const [hasSearched, setHasSearched] = useState<boolean>(false);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [configNotice, setConfigNotice] = useState<string>('');
  const [dateWarning, setDateWarning] = useState<string>('');

  // Summary State of last successful search
  const [lastQuerySummary, setLastQuerySummary] = useState<{
    productDisplayName: string;
    businessObjectDisplayName: string;
    fromDate: string;
    toDate: string;
    count: number;
  } | null>(null);

  // Pagination state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Expandable row state (set of expanded log IDs)
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(new Set());

  // Progressive 30-day chunk loading state
  const [backgroundChunkProgress, setBackgroundChunkProgress] = useState<{
    loadedChunks: number;
    totalChunks: number;
    currentRange: string;
  } | null>(null);
  const searchIdRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      searchIdRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, []);

  // Synchronize props when navigating from cards
  useEffect(() => {
    if (initialProductId && initialProductId !== selectedProductId) {
      setSelectedProductId(initialProductId);
    }
    if (initialBOId && initialBOId !== selectedBOId) {
      setSelectedBOId(initialBOId);
    }
    if (initialFromDate && initialFromDate !== fromDate) {
      setFromDate(initialFromDate);
    }
    if (initialToDate && initialToDate !== toDate) {
      setToDate(initialToDate);
    }
  }, [initialBOId, initialProductId, initialFromDate, initialToDate]);

  const autoSearchedRef = useRef<boolean>(false);

  // 1. Load authoritative product catalog on mount
  useEffect(() => {
    let isCancelled = false;
    async function loadCatalog() {
      try {
        const res = await api.getAuditProducts();
        if (isCancelled) return;
        if (res?.success && Array.isArray(res.products)) {
          setProducts(res.products);

          let targetProd: AuditProduct | undefined;
          if (initialProductId) {
            const normTarget = initialProductId.trim().toLowerCase();
            targetProd = res.products.find((p: AuditProduct) =>
              p.id.toLowerCase() === normTarget ||
              (p.displayName && p.displayName.toLowerCase() === normTarget) ||
              (p.productName && p.productName.toLowerCase() === normTarget) ||
              cleanProductName(p.displayName).toLowerCase() === normTarget ||
              (p.shortCodes && p.shortCodes.some(c => c.toLowerCase() === normTarget))
            );
          }
          if (!targetProd) {
            targetProd = res.products.find((p: AuditProduct) => p.id === 'hcm') || res.products[0];
          }

          if (targetProd) {
            setSelectedProductId(targetProd.id);
            if (!targetProd.requiresBusinessObjectType || !targetProd.businessObjects || targetProd.businessObjects.length === 0) {
              setSelectedBOId('');
            } else {
              let targetBO: AuditProductBO | undefined;
              if (initialBOId) {
                const rawBO = typeof initialBOId === 'string'
                  ? initialBOId
                  : (typeof initialBOId === 'object' && initialBOId !== null
                    ? ((initialBOId as any).businessObject || (initialBOId as any).id || '')
                    : String(initialBOId || ''));
                const normBO = rawBO.trim().toLowerCase();
                if (normBO) {
                  targetBO = (targetProd.businessObjects || []).find((b: AuditProductBO) =>
                    b.id.toLowerCase() === normBO ||
                    b.displayName.toLowerCase() === normBO
                  );
                }
              }
              if (!targetBO) {
                targetBO = (targetProd.businessObjects || []).find((b: AuditProductBO) =>
                  b.isSupported !== false && (b.id.toLowerCase() === 'account' || b.displayName.toLowerCase() === 'account')
                ) || (targetProd.businessObjects || []).find((b: AuditProductBO) => b.isSupported !== false) ||
                  targetProd.businessObjects?.[0];
              }
              setSelectedBOId(targetBO?.id || '');
            }
          }
        }
      } catch (err) {
        console.error('Failed to load audit product catalog:', err);
      }
    }
    loadCatalog();
    return () => {
      isCancelled = true;
    };
  }, []);

  // Auto-run search once when navigated from Dashboard Business Object cards (Yesterday / Today)
  useEffect(() => {
    if (autoSearchedRef.current) return;
    if (products.length === 0) return;
    if (initialProductId && initialFromDate && initialToDate) {
      autoSearchedRef.current = true;
      handleSearch(1, selectedProductId, selectedBOId, initialFromDate, initialToDate);
    }
  }, [products, selectedProductId, selectedBOId, initialProductId, initialFromDate, initialToDate]);

  // Update business object selection when selected product changes (user manual dropdown change)
  useEffect(() => {
    const prod = products.find(p => p.id === selectedProductId);
    if (!prod) return;

    if (!prod.requiresBusinessObjectType || !prod.businessObjects || prod.businessObjects.length === 0) {
      setSelectedBOId('');
    } else {
      const supportedBOs = prod.businessObjects.filter(b => b.isSupported !== false);
      const alreadyMatches = supportedBOs.some(b => b.id === selectedBOId);
      if (!alreadyMatches) {
        const preferred = supportedBOs.find(b => b.id.toLowerCase() === 'account' || b.displayName.toLowerCase() === 'account');
        setSelectedBOId(preferred?.id || supportedBOs[0]?.id || '');
      }
    }
  }, [selectedProductId, products]);

  // Date span validation
  useEffect(() => {
    if (fromDate && toDate) {
      const fromMs = new Date(fromDate).getTime();
      const toMs = new Date(toDate).getTime();
      const diffDays = (toMs - fromMs) / (1000 * 60 * 60 * 24);
      if (diffDays < 0) {
        setDateWarning('Date From cannot be after Date To.');
      } else {
        setDateWarning('');
      }
    }
  }, [fromDate, toDate]);

  // Quick range preset handler - updates dates AND triggers immediate search
  const setQuickRange = (range: 'today' | '7d' | '30d') => {
    const todayStr = getTodayIsoDate();
    let newFrom = fromDate;
    let newTo = toDate;
    if (range === 'today') {
      newFrom = todayStr;
      newTo = todayStr;
    } else if (range === '7d') {
      newFrom = shiftIsoDate(todayStr, -7);
      newTo = todayStr;
    } else if (range === '30d') {
      newFrom = shiftIsoDate(todayStr, -29);
      newTo = todayStr;
    }
    setFromDate(newFrom);
    setToDate(newTo);
    setDateWarning('');
    handleSearch(1, selectedProductId, selectedBOId, newFrom, newTo);
  };

  // Audit logs are fetched on demand when the user clicks Search Audit (or Quick Range Presets / Refresh),
  // avoiding automatic REST API requests on initial page open or dropdown changes.

  // Execute Search
  const handleSearch = async (
    targetPage = 1,
    overrideProdId?: string,
    overrideBOId?: string,
    overrideFromDate?: string,
    overrideToDate?: string,
    overrideAction?: string,
    overrideUser?: string
  ) => {
    const rawFrom = overrideFromDate !== undefined ? overrideFromDate : fromDate;
    const rawTo = overrideToDate !== undefined ? overrideToDate : toDate;
    const qFrom = rawFrom ? (normalizeManualDate(rawFrom) || '') : '';
    const qTo = rawTo ? (normalizeManualDate(rawTo) || '') : '';
    const qAction = overrideAction !== undefined ? overrideAction : actionFilter;
    const qUser = overrideUser !== undefined ? overrideUser : userQuery;

    if (!qFrom || !qTo) {
      setError('Please enter valid Date From and Date To values (YYYY-MM-DD).');
      return;
    }

    if (qFrom !== rawFrom) setFromDate(qFrom);
    if (qTo !== rawTo) setToDate(qTo);

    if (qFrom < MIN_ALLOWED_AUDIT_DATE) {
      setError('Audit records are available from 01 Jan 2025 to present. Prior years are not supported.');
      return;
    }

    if (qTo > getTodayIsoDate()) {
      setError('Future dates beyond the current date are not supported.');
      return;
    }

    if (qTo < qFrom) {
      setError('Date From cannot be after Date To.');
      return;
    }

    searchIdRef.current += 1;
    const currentSearchId = searchIdRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsSearching(true);
    setBackgroundChunkProgress(null);
    setError('');
    setConfigNotice('');
    setCurrentPage(1);
    setExpandedRowIds(new Set());

    const currentProdId = overrideProdId || selectedProductId;
    const currentBOId = overrideBOId !== undefined ? overrideBOId : selectedBOId;
    const prod = products.find(p => p.id === currentProdId);
    const selectedBO = prod?.businessObjects.find(b => b.id === currentBOId);

    // If user selected an additional business object that is not yet configured, provide a clear controlled message
    if (selectedBO && selectedBO.isSupported === false) {
      const firstSupported = (prod?.businessObjects || []).find(b => b.isSupported !== false);
      setConfigNotice(
        `Business Object Type "${selectedBO.displayName}" is available in the Oracle instance, but its payload template is not yet configured. Currently supported for ${cleanProductName(prod?.displayName)}: "${firstSupported?.displayName || 'None'}".`
      );
      setError('');
      setLogs([]);
      setTotalRecords(0);
      setLastQuerySummary(null);
      setHasSearched(false);
      setIsSearching(false);
      return;
    }

    const reqProduct = prod?.productName || prod?.displayName || currentProdId;
    const reqBO = selectedBO?.displayName || currentBOId || undefined;
    const reqUser = qUser.trim() || undefined;
    const reqAction = qAction !== 'ALL' ? qAction : undefined;
    const prodDisplayName = cleanProductName(prod?.displayName || 'Oracle Fusion');
    const boDisplayName = selectedBO?.displayName || (prod?.requiresBusinessObjectType ? 'Standard Object' : 'All Platform Events');

    const pendingChunks: AuditDateChunk[] = build30DayChunks(qFrom, qTo);
    const minInitialRecords = Math.max(20, pageSize);
    const accumulatedLogs: AuditLogItem[] = [];
    let accumulatedTotal = 0;
    let completedChunks = 0;
    let hasShownInitial = false;
    let resolvedProdDisplayName = prodDisplayName;
    let resolvedBoDisplayName = boDisplayName;

    try {
      while (pendingChunks.length > 0) {
        if (searchIdRef.current !== currentSearchId || controller.signal.aborted) return;
        const chunk = pendingChunks.shift()!;

        if (hasShownInitial) {
          setBackgroundChunkProgress({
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
          if (chunkErr?.name === 'AbortError' || controller.signal.aborted || searchIdRef.current !== currentSearchId) {
            return;
          }
          const errMsg = chunkErr?.response?.data?.message || chunkErr?.message || '';
          if (isTimeoutFailure(errMsg)) {
            const halves = splitChunkInHalf(chunk);
            if (halves) {
              console.warn(`[Audit] Chunk ${chunk.fromDate}..${chunk.toDate} timed out; splitting into ${halves[0].fromDate}..${halves[0].toDate} and ${halves[1].fromDate}..${halves[1].toDate}`);
              pendingChunks.unshift(halves[0], halves[1]);
              continue;
            }
          }
          if (!hasShownInitial && accumulatedLogs.length === 0) {
            throw chunkErr;
          }
          console.warn(`[Audit] Background chunk ${chunk.fromDate}..${chunk.toDate} failed:`, errMsg);
          completedChunks += 1;
          continue;
        }

        if (searchIdRef.current !== currentSearchId || controller.signal.aborted) return;

        if (res?.notConfigured) {
          if (!hasShownInitial) {
            setConfigNotice(res.message || 'Business Object Type is not yet configured.');
            setError('');
            setLogs([]);
            setTotalRecords(0);
            setLastQuerySummary(null);
            setHasSearched(false);
          }
          setBackgroundChunkProgress(null);
          return;
        }

        if (res?.auditUnavailable) {
          const msg = res.message || 'Unable to retrieve audit history.';
          if (isTimeoutFailure(msg)) {
            const halves = splitChunkInHalf(chunk);
            if (halves) {
              console.warn(`[Audit] Chunk ${chunk.fromDate}..${chunk.toDate} timed out; splitting into ${halves[0].fromDate}..${halves[0].toDate} and ${halves[1].fromDate}..${halves[1].toDate}`);
              pendingChunks.unshift(halves[0], halves[1]);
              continue;
            }
          }
          if (!hasShownInitial && accumulatedLogs.length === 0) {
            setError(
              isTimeoutFailure(msg)
                ? `${msg} Even a 1-day window exceeded the timeout; try adding a User or Event Type filter.`
                : msg
            );
            setConfigNotice('');
            setLogs([]);
            setTotalRecords(0);
            setLastQuerySummary(null);
            setHasSearched(false);
            setBackgroundChunkProgress(null);
            return;
          }
          completedChunks += 1;
          continue;
        }

        completedChunks += 1;
        const chunkLogs: AuditLogItem[] = Array.isArray(res?.logs) ? res.logs : [];
        const chunkTotal = res?.totalRecords !== undefined ? Number(res.totalRecords) : chunkLogs.length;
        accumulatedLogs.push(...chunkLogs);
        accumulatedTotal += chunkTotal;

        if (res?.productDisplayName) resolvedProdDisplayName = cleanProductName(res.productDisplayName);
        if (res?.businessObjectDisplayName) resolvedBoDisplayName = res.businessObjectDisplayName;
        if (res?.dataSource) setDataSource(res.dataSource);

        const isLastChunk = pendingChunks.length === 0;
        if (!hasShownInitial && (accumulatedLogs.length >= minInitialRecords || isLastChunk)) {
          hasShownInitial = true;
          setIsSearching(false);
          setHasSearched(true);
          setError('');
          setConfigNotice('');
          setCurrentPage(targetPage);
          setLogs([...accumulatedLogs]);
          setTotalRecords(accumulatedTotal);
          setLastQuerySummary({
            productDisplayName: resolvedProdDisplayName,
            businessObjectDisplayName: resolvedBoDisplayName,
            fromDate: qFrom,
            toDate: qTo,
            count: accumulatedTotal
          });
        } else if (hasShownInitial) {
          setLogs([...accumulatedLogs]);
          setTotalRecords(accumulatedTotal);
          setLastQuerySummary({
            productDisplayName: resolvedProdDisplayName,
            businessObjectDisplayName: resolvedBoDisplayName,
            fromDate: qFrom,
            toDate: qTo,
            count: accumulatedTotal
          });
        }
      }

      if (searchIdRef.current === currentSearchId) {
        setBackgroundChunkProgress(null);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted || searchIdRef.current !== currentSearchId) {
        return;
      }
      console.error('Audit search failed:', err);
      const msg = err.response?.data?.message || err.message || 'Unable to retrieve audit history.';
      setError(msg);
      setConfigNotice('');
      setHasSearched(true);
      setLogs([]);
      setTotalRecords(0);
      setBackgroundChunkProgress(null);
    } finally {
      if (searchIdRef.current === currentSearchId) {
        setIsSearching(false);
        setBackgroundChunkProgress(null);
      }
    }
  };

  // Reset / Clear filters back to default Last 30 Days scope
  const handleClearFilters = () => {
    searchIdRef.current += 1;
    abortControllerRef.current?.abort();

    const hcm = products.find(p => p.id === 'hcm');
    const targetProdId = hcm ? 'hcm' : (products[0]?.id || 'hcm');
    const firstSupported = (hcm?.businessObjects || []).find(b => b.isSupported !== false);
    const targetBOId = firstSupported ? firstSupported.id : (hcm?.businessObjects?.[0]?.id || 'person');

    const defaultTo = getTodayIsoDate();
    const defaultFrom = shiftIsoDate(defaultTo, -29);

    setSelectedProductId(targetProdId);
    setSelectedBOId(targetBOId);
    setFromDate(defaultFrom);
    setToDate(defaultTo);
    setUserQuery('');
    setActionFilter('ALL');
    setCurrentPage(1);
    setExpandedRowIds(new Set());
    setError('');
    setConfigNotice('');
    setDateWarning('');
    setLogs([]);
    setTotalRecords(0);
    setBackgroundChunkProgress(null);
    setHasSearched(false);
    setIsSearching(false);
    setLastQuerySummary(null);
  };

  // Toggle Row Expansion
  const toggleRowExpansion = (id: string) => {
    setExpandedRowIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Active product metadata
  const currentProduct = products.find(p => p.id === selectedProductId);
  const requiresBO = currentProduct?.requiresBusinessObjectType ?? true;

  // Pagination calculation
  const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalRecords);

  // Badge class helper based on event type
  const getEventBadgeClass = (event?: string) => {
    const e = (event || '').toString().trim().toUpperCase();
    if (e.includes('DELETE') || e.includes('REVOKE')) return 'badge-inactive';
    if (e.includes('INSERT') || e.includes('CREATE') || e.includes('ASSIGN') || e.includes('ADD')) return 'badge-active';
    if (e.includes('UPDATE') || e.includes('MODIFY')) return 'badge-gold';
    return 'badge-secondary';
  };

  return (
    <div className="page-container">

      {/* 1. Header Banner */}
      <div className="page-header-banner animate-fade-in" style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'linear-gradient(135deg, #1E40AF 0%, #2563EB 60%, #3B82F6 100%)',
        position: 'relative',
        borderRadius: '12px',
        padding: '1.75rem 2rem',
        marginBottom: '1.5rem',
        overflow: 'hidden',
        boxShadow: '0 4px 20px rgba(37, 99, 235, 0.2)'
      }}>
        {/* Subtle Wave Curve overlay */}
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
            Oracle Fusion Audit Trail
          </h1>
          <p style={{ color: '#E0E7FF', fontSize: '0.92rem', margin: 0 }}>
            View and investigate audit history across configured applications.
          </p>
        </div>
      </div>

      {/* Error Alert */}
      {error && (
        <div className="glass-panel animate-fade-in" style={{ padding: '1rem 1.25rem', borderLeft: '4px solid var(--accent-red)', marginBottom: '1.25rem', background: 'rgba(239, 68, 68, 0.05)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <AlertCircle size={18} style={{ color: 'var(--accent-red)', flexShrink: 0 }} />
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.88rem', color: 'var(--accent-red)' }}>Unable to retrieve audit history</div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>{error}</div>
            </div>
          </div>
        </div>
      )}

      {/* Configuration Notice (Amber/Notice banner for unsupported business objects) */}
      {configNotice && (
        <div className="glass-panel animate-fade-in" style={{ padding: '0.9rem 1.25rem', borderLeft: '4px solid var(--accent-gold)', marginBottom: '1.25rem', background: 'rgba(245, 158, 11, 0.08)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <AlertCircle size={18} style={{ color: 'var(--accent-gold)', flexShrink: 0 }} />
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.88rem', color: 'var(--accent-gold)' }}>Configuration Notice</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', marginTop: '0.15rem' }}>{configNotice}</div>
            </div>
          </div>
        </div>
      )}

      {/* Date Span Warning */}
      {dateWarning && (
        <div className="glass-panel animate-fade-in" style={{
          padding: '0.75rem 1.25rem',
          borderLeft: '4px solid var(--accent-gold)',
          marginBottom: '1.25rem',
          background: 'rgba(245, 158, 11, 0.05)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <ShieldAlert size={16} style={{ color: 'var(--accent-gold)', flexShrink: 0 }} />
            <span style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 500 }}>{dateWarning}</span>
          </div>
        </div>
      )}

      {/* 2. Filter / Search Area */}
      <div className="glass-panel" style={{ padding: '1.25rem', marginBottom: '1.5rem', borderRadius: '10px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.9rem' }}>
            <Filter size={16} style={{ color: 'var(--accent-blue)' }} />
            <span>Audit Filters &amp; Scope</span>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: '1rem', alignItems: 'flex-end' }}>

          {/* A. Product */}
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
              Product
            </label>
            <select
              className="form-select"
              style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem 0.65rem' }}
              value={selectedProductId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedProductId(nextId);
                setConfigNotice('');
                const nextProd = products.find(p => p.id === nextId);
                if (!nextProd || !nextProd.requiresBusinessObjectType || nextProd.businessObjects.length === 0) {
                  setSelectedBOId('');
                } else {
                  const firstSupported = nextProd.businessObjects.find(b => b.isSupported !== false);
                  setSelectedBOId(firstSupported ? firstSupported.id : (nextProd.businessObjects[0]?.id || ''));
                }
              }}
              disabled={isSearching}
            >
              {products.map(prod => (
                <option key={prod.id} value={prod.id}>
                  {cleanProductName(prod.productName || prod.displayName)}
                </option>
              ))}
            </select>
          </div>

          {/* B. Business Object Type */}
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
              Business Object Type
            </label>
            <select
              className="form-select"
              style={{
                width: '100%',
                fontSize: '0.82rem',
                padding: '0.45rem 0.65rem',
                opacity: (!requiresBO || !currentProduct || (currentProduct.businessObjects || []).filter(b => b.isSupported !== false).length === 0) ? 0.7 : 1
              }}
              value={selectedBOId}
              onChange={(e) => {
                const nextBOId = e.target.value;
                setSelectedBOId(nextBOId);
                setConfigNotice('');
              }}
              disabled={isSearching || !requiresBO || !currentProduct || (currentProduct.businessObjects || []).filter(b => b.isSupported !== false).length === 0}
            >
              {!requiresBO ? (
                <option value="">Not Required (Middleware Audit Events)</option>
              ) : currentProduct && (currentProduct.businessObjects || []).filter(b => b.isSupported !== false).length > 0 ? (
                currentProduct.businessObjects
                  .filter(bo => bo.isSupported !== false)
                  .map(bo => (
                    <option key={bo.id} value={bo.id}>
                      {bo.displayName}
                    </option>
                  ))
              ) : (
                <option value="">None Available in Instance</option>
              )}
            </select>
          </div>

          {/* C. Date From */}
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
              Date From
            </label>
            <HybridDateInput
              value={fromDate}
              min={MIN_ALLOWED_AUDIT_DATE}
              max={getTodayIsoDate()}
              disabled={isSearching}
              onChange={setFromDate}
              onCommit={handleFromDateCommit}
              onEnter={() => handleSearch(1)}
            />
          </div>

          {/* D. Date To */}
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
              Date To
            </label>
            <HybridDateInput
              value={toDate}
              min={MIN_ALLOWED_AUDIT_DATE}
              max={getTodayIsoDate()}
              disabled={isSearching}
              onChange={setToDate}
              onCommit={handleToDateCommit}
              onEnter={() => handleSearch(1)}
            />
          </div>

          {/* E. User */}
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
              User (Optional)
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                className="form-input"
                style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem 0.65rem' }}
                placeholder="Filter by username (optional)..."
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                disabled={isSearching}
              />
            </div>
          </div>

          {/* F. Event Type / Action */}
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
              Event Type / Action
            </label>
            <select
              className="form-select"
              style={{ width: '100%', fontSize: '0.82rem', padding: '0.45rem 0.65rem' }}
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              disabled={isSearching}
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

          {/* G & H. Action Buttons */}
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              className="btn btn-primary"
              style={{
                flex: 1,
                padding: '0.48rem 1rem',
                fontSize: '0.82rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem',
                cursor: isSearching ? 'not-allowed' : 'pointer',
                opacity: isSearching ? 0.7 : 1
              }}
              onClick={() => handleSearch(1)}
              disabled={isSearching}
            >
              {isSearching ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  <span>Searching...</span>
                </>
              ) : (
                <>
                  <Search size={14} />
                  <span>Search Audit</span>
                </>
              )}
            </button>

            <button
              className="btn btn-secondary"
              style={{
                padding: '0.48rem 0.85rem',
                fontSize: '0.82rem',
                cursor: isSearching ? 'not-allowed' : 'pointer'
              }}
              onClick={handleClearFilters}
              disabled={isSearching}
              title="Clear all filters"
            >
              Clear
            </button>
          </div>

        </div>

        {/* Quick Range Presets */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.85rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border-color)', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Quick Range Presets:</span>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '0.22rem 0.65rem', fontSize: '0.74rem', borderRadius: '9999px' }}
            onClick={() => setQuickRange('today')}
            disabled={isSearching}
          >
            Today
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '0.22rem 0.65rem', fontSize: '0.74rem', borderRadius: '9999px' }}
            onClick={() => setQuickRange('7d')}
            disabled={isSearching}
          >
            Last 7 Days
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '0.22rem 0.65rem', fontSize: '0.74rem', borderRadius: '9999px' }}
            onClick={() => setQuickRange('30d')}
            disabled={isSearching}
          >
            Last 30 Days
          </button>
        </div>
      </div>

      {/* 3. Summary Area (Only displayed after a query has been performed) */}
      {hasSearched && lastQuerySummary && (
        <div className="glass-panel animate-fade-in" style={{
          padding: '0.9rem 1.35rem',
          marginBottom: '1.25rem',
          borderRadius: '10px',
          background: 'rgba(37, 99, 235, 0.04)',
          borderLeft: '4px solid var(--accent-blue)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem'
        }}>
          <div style={{ display: 'flex', gap: '2.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div>
              <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.04em' }}>
                Audit Results
              </span>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                {totalRecords} records found
                {backgroundChunkProgress && (
                  <span style={{ fontSize: '0.75rem', fontWeight: 500, color: 'var(--text-secondary)', marginLeft: '0.5rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    <RefreshCw size={12} className="animate-spin" style={{ color: 'var(--accent-blue)' }} />
                    Loading older dates ({backgroundChunkProgress.loadedChunks}/{backgroundChunkProgress.totalChunks})...
                  </span>
                )}
              </div>
            </div>

            <div>
              <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.04em' }}>
                Product
              </span>
              <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                {cleanProductName(lastQuerySummary.productDisplayName)}
              </div>
            </div>

            <div>
              <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.04em' }}>
                Business Object
              </span>
              <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                {lastQuerySummary.businessObjectDisplayName}
              </div>
            </div>

            <div>
              <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.04em' }}>
                Date Range
              </span>
              <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <Calendar size={13} style={{ color: 'var(--text-muted)' }} />
                <span>{lastQuerySummary.fromDate} – {lastQuerySummary.toDate}</span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            {logs.length > 0 && (
              <EnterpriseExportControl
                filename="audit_history"
                sheetName="Audit Trail"
                reportTitle="Oracle Fusion Audit Trail Export"
                dataSource={dataSource || 'Oracle Fusion Cloud'}
                entityName="Audit Records"
                categoryLabel="Audit Records"
                currentPageData={flattenAuditLogsForExport(logs.slice(startIndex, endIndex))}
                filteredCount={totalRecords || logs.length}
                totalCount={totalRecords || logs.length}
                availableColumns={[
                  { key: 'date', label: 'Date', defaultSelected: true, getValue: (item: AuditLogItem) => item.date || item.timestamp },
                  { key: 'user', label: 'User', defaultSelected: true, getValue: (item: AuditLogItem) => item.user || item.username || '' },
                  { key: 'userId', label: 'User ID', defaultSelected: true, getValue: (item: AuditLogItem) => item.userId || item.userInternalName || '' },
                  { key: 'eventType', label: 'Event Type', defaultSelected: true, getValue: (item: AuditLogItem) => item.eventType || item.event || item.action || '' },
                  { key: 'businessObjectType', label: 'Business Object Type', defaultSelected: true, getValue: (item: AuditLogItem) => item.businessObjectType || item.businessObject || '' },
                  { key: 'description', label: 'Description', defaultSelected: true, getValue: (item: AuditLogItem) => item.description || item.identifier || '' },
                  { key: 'attribute', label: 'Attribute', defaultSelected: true, getValue: (item: AuditLogItem) => item.attribute || '' },
                  { key: 'oldValue', label: 'Old Value', defaultSelected: true, getValue: (item: AuditLogItem) => item.oldValue || '' },
                  { key: 'newValue', label: 'New Value', defaultSelected: true, getValue: (item: AuditLogItem) => item.newValue || '' },
                  { key: 'identifier', label: 'Identifier', defaultSelected: false, getValue: (item: AuditLogItem) => item.identifier || '' },
                  { key: 'qualifiedBusinessObject', label: 'Qualified Business Object', defaultSelected: false, getValue: (item: AuditLogItem) => item.qualifiedBusinessObject || '' },
                  { key: 'impersonator', label: 'Impersonator', defaultSelected: false, getValue: (item: AuditLogItem) => item.impersonator || '' }
                ]}
                appliedFilters={[
                  ...(lastQuerySummary ? [{ label: 'Product', value: cleanProductName(lastQuerySummary.productDisplayName) }] : []),
                  ...(lastQuerySummary ? [{ label: 'Business Object', value: lastQuerySummary.businessObjectDisplayName }] : []),
                  ...(lastQuerySummary ? [{ label: 'Date Range', value: `${lastQuerySummary.fromDate} to ${lastQuerySummary.toDate}` }] : []),
                  ...(userQuery.trim() ? [{ label: 'User', value: userQuery.trim() }] : []),
                  ...(actionFilter !== 'ALL' ? [{ label: 'Event Type', value: actionFilter }] : [])
                ]}
                onFetchScopeData={async (scope) => {
                  if (scope === 'PAGE') return flattenAuditLogsForExport(logs.slice(startIndex, endIndex));
                  return flattenAuditLogsForExport(logs);
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* Pagination Controls (Top) */}
      {hasSearched && logs.length > 0 && !isSearching && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            Showing <strong style={{ color: 'var(--text-primary)' }}>{startIndex + 1}–{endIndex}</strong> of <strong style={{ color: 'var(--text-primary)' }}>{totalRecords}</strong> records
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.75rem' }}>Rows per page:</span>
              <select
                className="form-select"
                style={{
                  width: '78px',
                  minWidth: '78px',
                  height: '28px',
                  padding: '0.15rem 1.6rem 0.15rem 0.6rem',
                  fontSize: '0.75rem',
                  lineHeight: 1.2,
                  backgroundPosition: 'right 0.45rem center',
                  backgroundSize: '0.75rem',
                  borderRadius: '6px',
                  cursor: 'pointer'
                }}
                value={pageSize}
                onChange={(e) => {
                  const newSize = Number(e.target.value);
                  setPageSize(newSize);
                  setCurrentPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>

            {totalPages > 1 && (
              <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                <button
                  onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
                  disabled={currentPage === 1 || isSearching}
                  className="btn btn-secondary"
                  style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', opacity: currentPage === 1 ? 0.4 : 1, cursor: currentPage === 1 ? 'not-allowed' : 'pointer' }}
                  title="Previous Page"
                >
                  &lt;
                </button>

                <div style={{ padding: '0.2rem 0.6rem', fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.75rem' }}>
                  Page {currentPage} of {totalPages}
                </div>

                <button
                  onClick={() => setCurrentPage(Math.min(totalPages, currentPage + 1))}
                  disabled={currentPage === totalPages || isSearching}
                  className="btn btn-secondary"
                  style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', opacity: currentPage === totalPages ? 0.4 : 1, cursor: currentPage === totalPages ? 'not-allowed' : 'pointer' }}
                  title="Next Page"
                >
                  &gt;
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. Audit Results Table */}
      <div className="table-container" style={{ margin: 0, borderRadius: '10px', overflowX: 'auto' }}>
        <table className="enterprise-table" style={{ width: '100%', minWidth: '1350px', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ width: '30px' }}></th>
              <th style={{ minWidth: '120px' }}>DATE</th>
              <th style={{ minWidth: '130px' }}>USER</th>
              <th style={{ minWidth: '140px' }}>USER ID</th>
              <th style={{ minWidth: '130px' }}>EVENT TYPE</th>
              <th style={{ minWidth: '160px' }}>BUSINESS OBJECT TYPE</th>
              <th style={{ minWidth: '220px' }}>DESCRIPTION</th>
              <th style={{ minWidth: '130px' }}>ATTRIBUTE</th>
              <th style={{ minWidth: '240px' }}>OLD VALUE</th>
              <th style={{ minWidth: '240px' }}>NEW VALUE</th>
            </tr>
          </thead>
          <tbody>
            {/* Loading State */}
            {isSearching ? (
              <TableLoadingState
                title="Loading audit history..."
                subtitle="Querying audit trail logs within the selected scope"
                colSpan={10}
                skeletonRows={4}
              />
            ) : !hasSearched ? (
              /* Before Search Empty State */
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
                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: '1.5' }}>
                      Select your filters above and search Oracle Fusion Audit History to inspect real administrative actions, role assignments, and data modifications.
                    </div>
                  </div>
                </td>
              </tr>
            ) : logs.length === 0 ? (
              /* After Search 0 Records Empty State */
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: '3.5rem 1.5rem', color: 'var(--text-muted)' }}>
                  <div style={{ maxWidth: '450px', margin: '0 auto' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--text-primary)', marginBottom: '0.35rem' }}>
                      No audit records found for the selected filters.
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: '1.5' }}>
                      Try adjusting your date range, clearing username filters, or selecting another Product / Business Object.
                    </div>
                  </div>
                </td>
              </tr>
            ) : (
              logs.slice(startIndex, endIndex).map((log) => {
                const isExpanded = expandedRowIds.has(log.id);
                const hasAttributes = Array.isArray(log.attributeDetails) && log.attributeDetails.length > 0;
                const hasChildren = Array.isArray(log.childObjects) && log.childObjects.length > 0;
                const hasImpersonator = Boolean(log.impersonator);

                return (
                  <React.Fragment key={log.id}>
                    {/* Main Row */}
                    <tr
                      onClick={() => toggleRowExpansion(log.id)}
                      style={{
                        cursor: 'pointer',
                        backgroundColor: isExpanded ? 'rgba(37, 99, 235, 0.04)' : undefined,
                        transition: 'background-color 0.15s ease'
                      }}
                      className="audit-row"
                    >
                      {/* Chevron Toggle */}
                      <td style={{ textAlign: 'center', paddingLeft: '0.75rem', paddingRight: '0.25rem', color: 'var(--text-muted)' }}>
                        {isExpanded ? <ChevronDown size={15} style={{ color: 'var(--accent-blue)' }} /> : <ChevronRight size={15} />}
                      </td>

                      {/* Date */}
                      <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                        {log.date || log.timestamp}
                      </td>

                      {/* User */}
                      <td style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                        {log.user || log.username || '—'}
                      </td>

                      {/* User ID */}
                      <td style={{ fontSize: '0.8rem', color: 'var(--accent-blue)' }}>
                        <code>{log.userId || log.userInternalName || '—'}</code>
                      </td>

                      {/* Event Type */}
                      <td>
                        <span className={`badge ${getEventBadgeClass(log.eventType || log.event || log.action)}`} style={{ fontSize: '0.72rem', letterSpacing: '0.02em' }}>
                          {log.eventType || log.event || log.action || 'Audit Event'}
                        </span>
                      </td>

                      {/* Business Object Type */}
                      <td style={{ fontSize: '0.83rem', fontWeight: 500, color: 'var(--text-primary)' }}>
                        {log.businessObjectType || log.businessObject}
                      </td>

                      {/* Description */}
                      <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', minWidth: '200px', maxWidth: '320px', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.4 }} title={log.description || log.identifier}>
                        {log.description || log.identifier || '—'}
                      </td>

                      {/* Attribute */}
                      <td style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                        {log.attribute !== null && log.attribute !== undefined ? log.attribute : '—'}
                      </td>

                      {/* Old Value */}
                      <td style={{ fontSize: '0.78rem', color: log.oldValue ? 'var(--accent-red)' : 'var(--text-muted)', fontFamily: log.oldValue ? 'monospace' : 'inherit', minWidth: '220px', maxWidth: '380px', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.4 }} title={log.oldValue ?? ''}>
                        {log.oldValue !== null && log.oldValue !== undefined ? log.oldValue : 'null'}
                      </td>

                      {/* New Value */}
                      <td style={{ fontSize: '0.78rem', color: log.newValue ? 'var(--accent-green, #10B981)' : 'var(--text-muted)', fontFamily: log.newValue ? 'monospace' : 'inherit', minWidth: '220px', maxWidth: '380px', whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.4 }} title={log.newValue ?? ''}>
                        {log.newValue !== null && log.newValue !== undefined ? log.newValue : 'null'}
                      </td>
                    </tr>

                    {/* 5. Expandable Details Panel */}
                    {isExpanded && (
                      <tr style={{ backgroundColor: 'rgba(37, 99, 235, 0.03)' }}>
                        <td colSpan={10} style={{ padding: '1.25rem 1.75rem', borderBottom: '1px solid var(--border-subtle)' }}>
                          <div className="animate-fade-in">

                            {/* Metadata Grid */}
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
                                  {log.username} {log.userInternalName ? `(${log.userInternalName})` : ''}
                                </div>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Timestamp</span>
                                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                  {log.timestamp}
                                </div>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Business Object</span>
                                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                  {log.businessObject}
                                </div>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Identifier</span>
                                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                                  <code>{log.identifier}</code>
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

                            {/* Impersonator (if available) */}
                            {hasImpersonator && (
                              <div style={{ marginBottom: '1rem', padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.08)', display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                                <ShieldAlert size={15} style={{ color: 'var(--accent-gold)' }} />
                                <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                                  Impersonator: <code>{log.impersonator}</code>
                                </span>
                              </div>
                            )}

                            {/* Changed Attributes Table */}
                            {hasAttributes && (
                              <div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                                  <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                    <Layers size={14} style={{ color: 'var(--accent-blue)' }} />
                                    <span>Changed Attributes ({log.attributeDetails?.length})</span>
                                  </div>
                                  <TableExportControl
                                    filename={`audit_${log.id}_changed_attributes`}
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
                                      {log.attributeDetails?.map((attr, idx) => (
                                        <tr key={idx} style={{ borderBottom: idx < (log.attributeDetails?.length || 0) - 1 ? '1px solid var(--border-subtle)' : 'none' }}>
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

                            {/* Child Objects (if available) */}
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

      {/* 8. Pagination Controls */}
      {logs.length > 0 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', fontSize: '0.8rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            Showing <strong style={{ color: 'var(--text-primary)' }}>{startIndex + 1}–{endIndex}</strong> of <strong style={{ color: 'var(--text-primary)' }}>{totalRecords}</strong> records (Page {currentPage} of {totalPages})
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.75rem' }}>Per page:</span>
              <select
                className="form-select"
                style={{
                  width: '78px',
                  minWidth: '78px',
                  height: '28px',
                  padding: '0.15rem 1.6rem 0.15rem 0.6rem',
                  fontSize: '0.75rem',
                  lineHeight: 1.2,
                  backgroundPosition: 'right 0.45rem center',
                  backgroundSize: '0.75rem',
                  borderRadius: '6px',
                  cursor: 'pointer'
                }}
                value={pageSize}
                onChange={(e) => {
                  const newSize = Number(e.target.value);
                  setPageSize(newSize);
                  setCurrentPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>

            {totalPages > 1 && (
              <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                <button
                  onClick={() => setCurrentPage(1)}
                  disabled={currentPage === 1 || isSearching}
                  className="btn btn-secondary"
                  style={{ padding: '0.25rem 0.55rem', fontSize: '0.75rem', opacity: currentPage === 1 ? 0.4 : 1, cursor: currentPage === 1 ? 'not-allowed' : 'pointer' }}
                  title="First Page"
                >
                  First
                </button>
                <button
                  onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
                  disabled={currentPage === 1 || isSearching}
                  className="btn btn-secondary"
                  style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', opacity: currentPage === 1 ? 0.4 : 1, cursor: currentPage === 1 ? 'not-allowed' : 'pointer' }}
                  title="Previous Page"
                >
                  Previous
                </button>

                {/* Page Number indicator */}
                <div style={{ padding: '0.2rem 0.6rem', fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.75rem' }}>
                  {currentPage} / {totalPages}
                </div>

                <button
                  onClick={() => setCurrentPage(Math.min(totalPages, currentPage + 1))}
                  disabled={currentPage === totalPages || isSearching}
                  className="btn btn-secondary"
                  style={{ padding: '0.25rem 0.6rem', fontSize: '0.75rem', opacity: currentPage === totalPages ? 0.4 : 1, cursor: currentPage === totalPages ? 'not-allowed' : 'pointer' }}
                  title="Next Page"
                >
                  Next
                </button>
                <button
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={currentPage === totalPages || isSearching}
                  className="btn btn-secondary"
                  style={{ padding: '0.25rem 0.55rem', fontSize: '0.75rem', opacity: currentPage === totalPages ? 0.4 : 1, cursor: currentPage === totalPages ? 'not-allowed' : 'pointer' }}
                  title="Last Page"
                >
                  Last
                </button>
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
