import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  Award,
  RefreshCw,
  Search,
  Download,
  Eye,
  AlertCircle,
  ArrowLeft,
  Users,
  ShieldCheck,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { api } from '../services/api.js';
import { exportToExcel } from '../utils/excelExport';
import { TableLoadingState } from '../components/TableLoadingState';
import { EnterpriseExportControl } from '../components/EnterpriseExportControl';

interface AccessCertificatesProps {
  environmentMode?: 'DEMO' | 'ORACLE_FUSION';
  initialCertificationId?: string | null;
  isActive?: boolean;
  onBack?: () => void;
  onRegisterBack?: (config: { canGoBack: boolean; onBack: () => void; label?: string } | null) => void;
}

interface WorksheetColumn {
  header: string;
  keys: string[];
  icon?: 'role';
}

const WORKSHEET_HEADER_OVERRIDES: Record<string, string> = {
  'job role name': 'Role Name',
  'user manager name': 'Direct Manager',
  'user business unit': 'Business Unit',
  'user job name': 'Job Name',
  'user position name': 'Position Name',
  'certifier self-certified': 'Self Certified',
  'certifier self certified': 'Self Certified',
  'certfier self certified': 'Self Certified',
  'certifier last updated by': 'Last Decision By',
  'certifier last updated date': 'Last Decision Date',
  'self certified': 'Self Certified',
};

function mapWorksheetHeader(rawHeader: string): string {
  const key = rawHeader.trim().toLowerCase().replace(/\s+/g, ' ');
  return WORKSHEET_HEADER_OVERRIDES[key] ?? rawHeader;
}

// Fallback certifier worksheet columns when source report headers are not attached.
export const WORKSHEET_COLUMNS: WorksheetColumn[] = [
  { header: 'CERTIFIER ID', keys: ['Certifier ID', 'CERTIFIER_ID', 'certifierId'] },
  { header: 'CERTIFICATION NAME', keys: ['Certification Name', 'CERTIFICATION_NAME', 'certificationName', 'name'] },
  { header: 'ROLE NAME', keys: ['Job Role Name', 'JOB_ROLE_NAME', 'jobRoleName', 'Role Name', 'ROLE_NAME', 'roleName'], icon: 'role' },
  { header: 'ROLE CODE', keys: ['Role Code', 'ROLE_CODE', 'roleCode'] },
  { header: 'USER NAME', keys: ['User Name', 'USER_NAME', 'userName', 'Owner Name', 'ownerName'] },
  { header: 'DIRECT MANAGER', keys: ['User Manager Name', 'USER_MANAGER_NAME', 'userManagerName', 'Manager Name', 'MANAGER_NAME', 'managerName', 'Certified Manager', 'certifiedManager', 'Direct Manager', 'directManager'] },
  { header: 'ACTION', keys: ['Action', 'ACTION', 'action', 'certificationAction'] },
  { header: 'CREATION DATE', keys: ['Creation Date', 'CREATION_DATE', 'creationDate'] },
  { header: 'CREATED BY', keys: ['Created By', 'CREATED_BY', 'createdBy'] },
  { header: 'BUSINESS UNIT', keys: ['User Business Unit', 'USER_BUSINESS_UNIT', 'userBusinessUnit', 'User-Role Business Unit', 'USER_ROLE_BUSINESS_UNIT', 'userRoleBusinessUnit', 'Business Unit', 'BUSINESS_UNIT', 'businessUnit'] },
  { header: 'JOB NAME', keys: ['User Job Name', 'USER_JOB_NAME', 'userJobName', 'Job Name', 'JOB_NAME', 'jobName'] },
  { header: 'USER LOCATION', keys: ['User Location', 'USER_LOCATION', 'userLocation', 'Location', 'LOCATION', 'location'] },
  { header: 'POSITION NAME', keys: ['User Position Name', 'USER_POSITION_NAME', 'userPositionName', 'Position Name', 'POSITION_NAME', 'positionName'] },
  { header: 'LAST UPDATED BY', keys: ['Last Updated By', 'LAST_UPDATED_BY', 'lastUpdatedBy'] },
  { header: 'LAST UPDATED DATE', keys: ['Last Updated Date', 'LAST_UPDATED_DATE', 'lastUpdatedDate'] },
  { header: 'SELF CERTIFIED', keys: ['Certifier Self-Certified', 'CERTIFIER_SELF_CERTIFIED', 'certifierSelfCertified', 'Self Certified', 'SELF_CERTIFIED', 'selfCertified'] },
  { header: 'PENDING SUBMISSION', keys: ['Pending Submission', 'PENDING_SUBMISSION', 'pendingSubmission'] },
  { header: 'COMMENT', keys: ['Comment', 'COMMENT', 'comment', 'Comments', 'COMMENTS', 'comments'] },
  { header: 'COMMENT BY', keys: ['Comment By', 'COMMENT_BY', 'commentBy'] },
  { header: 'LAST DECISION BY', keys: ['Certifier Last Updated By', 'CERTIFIER_LAST_UPDATED_BY', 'certifierLastUpdatedBy', 'Last Decision By', 'LAST_DECISION_BY', 'lastDecisionBy'] },
  { header: 'LAST DECISION DATE', keys: ['Certifier Last Updated Date', 'CERTIFIER_LAST_UPDATED_DATE', 'certifierLastUpdatedDate', 'Last Decision Date', 'LAST_DECISION_DATE', 'lastDecisionDate'] },
];

export function wsVal(row: any, keys: string[]): string {
  for (const k of keys) {
    const v = row?.[k];
    if (v !== undefined && v !== null) {
      const s = String(v).trim();
      if (s !== '' && s.toLowerCase() !== 'null') return s;
    }
  }
  return '';
}

export default function AccessCertificates({
  environmentMode,
  initialCertificationId,
  isActive = true,
  onBack,
  onRegisterBack
}: AccessCertificatesProps) {
  // Main Certification List State
  const [certifications, setCertifications] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [lastExecuted, setLastExecuted] = useState<string>('');
  const [activeReportPath, setActiveReportPath] = useState<string>('/Custom/Claaps Access_certifier_worksheet.xdo');
  void lastExecuted;
  void activeReportPath;

  // Drill-Down / Certifier Worksheet State
  const [drillDownCertId, setDrillDownCertId] = useState<string | null>(null);
  const [drillDownSummary, setDrillDownSummary] = useState<any | null>(null);
  const [worksheetRows, setWorksheetRows] = useState<any[]>([]);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState('');
  const [worksheetSearchTerm, setWorksheetSearchTerm] = useState('');
  const [worksheetPageSize, setWorksheetPageSize] = useState(10);
  const [worksheetCurrentPage, setWorksheetCurrentPage] = useState(1);

  const backToList = useCallback(() => {
    setDrillDownCertId(null);
    setDrillDownSummary(null);
    setWorksheetRows([]);
    setDetailsError('');
    setWorksheetSearchTerm('');
  }, []);

  // Synchronize internal worksheet drilldown with topbar Back button
  useEffect(() => {
    if (onRegisterBack) {
      if (isActive && drillDownCertId) {
        onRegisterBack({
          canGoBack: true,
          onBack: backToList,
          label: 'Access Certification'
        });
      } else if (isActive) {
        onRegisterBack(null);
      }
    }
  }, [isActive, drillDownCertId, onRegisterBack, backToList]);

  useEffect(() => {
    return () => {
      if (onRegisterBack) {
        onRegisterBack(null);
      }
    };
  }, [onRegisterBack]);

  const fetchCertifications = async (isManualRefresh = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getAccessCertifications(isManualRefresh);
      if (res && res.success) {
        setCertifications(Array.isArray(res.data) ? res.data : []);
        if (res.reportPath) {
          setActiveReportPath(res.reportPath);
        }
      } else {
        setCertifications([]);
        setError(res?.message || 'Unable to retrieve Access Certification data from Oracle Fusion.');
      }
    } catch (err: any) {
      console.error('[AccessCertificates UI] Failed to load certifications:', err);
      const errMsg =
        err?.response?.data?.message || err?.message || 'Unable to retrieve Access Certification data from Oracle Fusion.';
      setError(errMsg);
      setCertifications([]);
    } finally {
      const now = new Date();
      const pad = (n: number) => (n < 10 ? '0' + n : String(n));
      setLastExecuted(`${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`);
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCertifications();
  }, []);

  // Filter records based on search query
  const filteredCertifications = useMemo(() => {
    if (!searchTerm.trim()) return certifications;
    const term = searchTerm.toLowerCase().trim();
    return certifications.filter((item) => {
      const id = String(item.certificationId || '').toLowerCase();
      const name = String(item.certificationName || '').toLowerCase();
      const status = String(item.status || '').toLowerCase();
      const type = String(item.type || '').toLowerCase();
      const due = String(item.dueDate || '').toLowerCase();
      const creation = String(item.creationDate || '').toLowerCase();
      return (
        id.includes(term) ||
        name.includes(term) ||
        status.includes(term) ||
        type.includes(term) ||
        due.includes(term) ||
        creation.includes(term)
      );
    });
  }, [certifications, searchTerm]);

  // Pagination calculation for main list
  const totalRecords = filteredCertifications.length;
  const totalPages = Math.ceil(totalRecords / pageSize) || 1;
  const paginatedCertifications = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredCertifications.slice(start, start + pageSize);
  }, [filteredCertifications, currentPage, pageSize]);

  // Drill-Down: Open worksheet for selected certification
  const openCertificationDrillDown = async (cert: any, isManualRefresh = false) => {
    const certId = String(cert?.certificationId ?? cert?.id ?? '').trim();
    if (!certId) {
      setDetailsError('Certification ID is missing.');
      return;
    }

    setDrillDownCertId(certId);
    setDrillDownSummary(cert);
    setLoadingDetails(true);
    setDetailsError('');
    setWorksheetRows([]);
    setWorksheetSearchTerm('');
    setWorksheetCurrentPage(1);

    try {
      const res = await api.getAccessCertificationDetails(certId, isManualRefresh);
      if (res && res.success) {
        setWorksheetRows(Array.isArray(res.data) ? res.data : []);
      } else {
        setDetailsError(res?.message || 'Unable to load certification details.');
      }
    } catch (err: any) {
      console.error('[AccessCertificates UI] Error loading drill-down:', err);
      const errMsg =
        err?.response?.data?.message || err?.message || 'Unable to retrieve Access Certification details.';
      setDetailsError(errMsg);
    } finally {
      setLoadingDetails(false);
    }
  };

  useEffect(() => {
    if (initialCertificationId) {
      if (certifications.length > 0) {
        const match = certifications.find(
          (c) => String(c.certificationId ?? c.id) === String(initialCertificationId)
        );
        if (match) {
          openCertificationDrillDown(match);
        } else {
          openCertificationDrillDown({
            certificationId: initialCertificationId,
            certificationName: `Certification #${initialCertificationId}`
          });
        }
      } else {
        openCertificationDrillDown({
          certificationId: initialCertificationId,
          certificationName: `Certification #${initialCertificationId}`
        });
      }
    }
  }, [initialCertificationId, certifications]);

  // Derive columns directly from the BI report source headers when present
  const activeWorksheetColumns = useMemo<WorksheetColumn[]>(() => {
    const firstRow = worksheetRows[0];
    const sourceCols: string[] | undefined =
      Array.isArray(firstRow?._sourceColumns) && firstRow._sourceColumns.length > 0
        ? firstRow._sourceColumns
        : undefined;

    if (sourceCols) {
      const cols: WorksheetColumn[] = sourceCols
        .filter((colName) => !/^certification\s*id$/i.test(colName.trim()))
        .map((colName) => {
          const header = mapWorksheetHeader(colName);
          return {
            header,
            keys: [colName],
            icon: /role\s*name/i.test(header) ? 'role' : undefined,
          };
        });

      // Ensure Role Code column is always present (inject after Role Name if missing)
      const hasRoleCode = sourceCols.some(c => /role\s*code/i.test(c));
      if (!hasRoleCode) {
        const roleNameIdx = cols.findIndex(c => /role\s*name/i.test(c.header));
        const roleCodeCol: WorksheetColumn = {
          header: 'ROLE CODE',
          keys: ['Role Code', 'ROLE_CODE', 'roleCode'],
        };
        if (roleNameIdx >= 0) {
          cols.splice(roleNameIdx + 1, 0, roleCodeCol);
        } else {
          cols.push(roleCodeCol);
        }
      }

      return cols;
    }
    return WORKSHEET_COLUMNS;
  }, [worksheetRows]);

  // Filtered worksheet rows based on search term (matches across all active columns)
  const filteredWorksheetRows = useMemo(() => {
    if (!worksheetSearchTerm.trim()) return worksheetRows;
    const term = worksheetSearchTerm.toLowerCase().trim();
    return worksheetRows.filter((r) => {
      return activeWorksheetColumns.some((c) => wsVal(r, c.keys).toLowerCase().includes(term));
    });
  }, [worksheetRows, worksheetSearchTerm, activeWorksheetColumns]);

  // Pagination for worksheet rows
  const totalWorksheetRecords = filteredWorksheetRows.length;
  const totalWorksheetPages = Math.ceil(totalWorksheetRecords / worksheetPageSize) || 1;
  const paginatedWorksheetRows = useMemo(() => {
    const start = (worksheetCurrentPage - 1) * worksheetPageSize;
    return filteredWorksheetRows.slice(start, start + worksheetPageSize);
  }, [filteredWorksheetRows, worksheetCurrentPage, worksheetPageSize]);

  // Export functions to Microsoft Excel (.xlsx)
  const exportCertificationsToExcel = () => {
    if (filteredCertifications.length === 0) return;
    exportToExcel({
      filename: `Access_Certifications_${new Date().toISOString().split('T')[0]}`,
      sheetName: 'Access Certifications',
      reportTitle: 'Oracle Fusion Access Certifications Report',
      dataSource: environmentMode === 'ORACLE_FUSION' ? 'Live Oracle Fusion API' : 'Sample Data',
      appliedFilters: searchTerm.trim() ? [{ label: 'Filter', value: searchTerm }] : [],
      data: filteredCertifications,
      columns: [
        {
          key: '_index',
          label: '#',
          getValue: (_item: any, idx?: number) => (idx !== undefined ? idx + 1 : '')
        },
        {
          key: 'certificationId',
          label: 'Certification ID',
          getValue: (item: any) => item.certificationId ?? item.id ?? ''
        },
        {
          key: 'name',
          label: 'Certification Name',
          getValue: (item: any) => item.name ?? item.certificationName ?? ''
        },
        {
          key: 'type',
          label: 'Type',
          getValue: (item: any) => item.type || ''
        },
        {
          key: 'status',
          label: 'Status',
          getValue: (item: any) => item.status || ''
        },
        {
          key: 'certificationPercentComplete',
          label: 'Certification % Complete',
          getValue: (item: any) => item.certificationPercentComplete ?? '0%'
        },
        {
          key: 'dueDate',
          label: 'Due Date',
          getValue: (item: any) => formatDueDate(item.dueDate)
        },
        {
          key: 'creationDate',
          label: 'Creation Date',
          getValue: (item: any) => formatDueDate(item.creationDate)
        }
      ]
    });
  };

  const exportWorksheetToExcel = () => {
    if (filteredWorksheetRows.length === 0) return;
    const certTitle = drillDownSummary?.name || drillDownSummary?.certificationName || `Certification #${drillDownCertId || ''}`;
    exportToExcel({
      filename: `Certifier_Worksheet_${drillDownCertId || 'export'}_${new Date().toISOString().split('T')[0]}`,
      sheetName: 'Certifier Worksheet',
      reportTitle: `Oracle Access Certification Worksheet - ${certTitle}`,
      dataSource: environmentMode === 'ORACLE_FUSION' ? 'Live Oracle Fusion API' : 'Sample Data',
      appliedFilters: [
        ...(drillDownCertId ? [{ label: 'Certification ID', value: String(drillDownCertId) }] : []),
        ...(worksheetSearchTerm.trim() ? [{ label: 'Filter', value: worksheetSearchTerm }] : [])
      ],
      data: filteredWorksheetRows,
      columns: [
        {
          key: '_index',
          label: '#',
          getValue: (_r: any, idx?: number) => (idx !== undefined ? idx + 1 : '')
        },
        ...activeWorksheetColumns.map((c) => ({
          key: c.keys[0],
          label: c.header,
          getValue: (r: any) => wsVal(r, c.keys)
        }))
      ]
    });
  };

  const getPercentValue = (val: any): number => {
    if (typeof val === 'number') return val;
    if (typeof val === 'string') {
      const num = parseFloat(val.replace('%', '').trim());
      return isNaN(num) ? 0 : num;
    }
    return 0;
  };

  const formatDueDate = (dateStr: any): string => {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return String(dateStr);
      const pad = (n: number) => (n < 10 ? '0' + n : String(n));
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    } catch (_) {
      return String(dateStr);
    }
  };

  const formatCreationDate = (dateStr: any): string => {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return String(dateStr);
      const pad = (n: number) => (n < 10 ? '0' + n : String(n));
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (_) {
      return String(dateStr);
    }
  };

  // =========================================================================
  // VIEW 2: CERTIFICATION DRILL-DOWN / CERTIFIER WORKSHEET VIEW
  // =========================================================================
  if (drillDownCertId !== null) {
    const firstRow = worksheetRows[0] || {};
    const certName = drillDownSummary?.certificationName || firstRow.certificationName || 'Access Certification Details';
    const certStatus = drillDownSummary?.status || firstRow.status || 'Active';
    const certType = drillDownSummary?.type || firstRow.type || 'Standard';
    const certPct = getPercentValue(
      drillDownSummary?.certificationPercentComplete ?? firstRow.completionPercent ?? 0
    );
    const certDueDate = drillDownSummary?.dueDate || firstRow.dueDate;
    const certCreationDate = drillDownSummary?.creationDate || firstRow.creationDate;
    const certManager =
      drillDownSummary?.certifierName ||
      drillDownSummary?.managerName ||
      firstRow.certifiedManager ||
      firstRow.certifierName ||
      drillDownSummary?.createdBy ||
      '—';

    return (
      <div className="page-container" style={{ maxWidth: '1600px' }}>
        {/* Top Header Banner Matching VEYRA Style */}
        <div
          className="page-header-banner animate-fade-in"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            background: 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 50%, #3b82f6 100%)',
            borderRadius: '16px',
            padding: '2rem 2.25rem',
            position: 'relative',
            overflow: 'hidden',
            boxShadow: '0 10px 25px -5px rgba(37, 99, 235, 0.25)',
            marginBottom: '1.25rem',
            color: '#ffffff',
            flexWrap: 'wrap',
            gap: '1.25rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', position: 'relative', zIndex: 2 }}>
            <div
              style={{
                width: '52px',
                height: '52px',
                borderRadius: '12px',
                backgroundColor: 'rgba(255, 255, 255, 0.18)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}
            >
              <FileSpreadsheet size={30} style={{ color: '#ffffff' }} />
            </div>
            <div>
              <h1
                style={{
                  fontSize: '1.75rem',
                  fontWeight: 800,
                  fontFamily: 'var(--font-header, sans-serif)',
                  margin: 0,
                  letterSpacing: '-0.02em',
                  color: '#ffffff'
                }}
              >
                {certName}
              </h1>
            </div>
          </div>

          {/* Right Badges in Banner */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', position: 'relative', zIndex: 2 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                padding: '0.45rem 1rem',
                fontSize: '0.82rem',
                fontWeight: 600,
                borderRadius: '9999px',
                backgroundColor: 'rgba(255, 255, 255, 0.16)',
                border: '1px solid rgba(255, 255, 255, 0.28)',
                color: '#ffffff'
              }}
            >
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  backgroundColor: certStatus.toLowerCase() === 'active' ? '#10B981' : '#CBD5E1',
                  boxShadow: certStatus.toLowerCase() === 'active' ? '0 0 8px #10B981' : 'none'
                }}
              />
              <span>Status: {certStatus}</span>
            </div>

            <button
              type="button"
              onClick={() => openCertificationDrillDown(drillDownSummary || { certificationId: drillDownCertId }, true)}
              disabled={loadingDetails}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                padding: '0.45rem 1.05rem',
                fontSize: '0.82rem',
                fontWeight: 600,
                borderRadius: '9999px',
                backgroundColor: 'rgba(255, 255, 255, 0.16)',
                border: '1px solid rgba(255, 255, 255, 0.28)',
                color: '#ffffff',
                cursor: loadingDetails ? 'not-allowed' : 'pointer',
                transition: 'all 0.15s ease'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.26)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.16)';
              }}
            >
              <RefreshCw size={14} className={loadingDetails ? 'animate-spin' : ''} />
              <span>Refresh Worksheet</span>
            </button>
          </div>
        </div>

        {/* Error Banner if drill-down fetch failed */}
        {detailsError && (
          <div
            role="alert"
            className="animate-fade-in"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.85rem',
              backgroundColor: '#FEF2F2',
              border: '1px solid #F87171',
              borderRadius: '10px',
              padding: '1rem 1.25rem',
              marginBottom: '1.25rem',
              color: '#991B1B',
              fontSize: '0.88rem'
            }}
          >
            <AlertCircle size={18} style={{ color: '#DC2626', flexShrink: 0, marginTop: '0.1rem' }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, marginBottom: '0.2rem' }}>Integration Error</div>
              <div>{detailsError}</div>
            </div>
            <button
              type="button"
              onClick={() => openCertificationDrillDown(drillDownSummary || { certificationId: drillDownCertId })}
              style={{
                background: '#DC2626',
                border: 'none',
                borderRadius: '6px',
                color: '#ffffff',
                padding: '0.35rem 0.8rem',
                fontSize: '0.78rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Try Again
            </button>
          </div>
        )}

        {/* SECTION 1: CERTIFICATION SUMMARY CARD */}
        <div
          className="animate-fade-in"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            border: '1px solid #E2E8F0',
            boxShadow: '0 4px 12px -2px rgba(15, 23, 42, 0.05)',
            padding: '1.75rem',
            marginBottom: '1.5rem',
            boxSizing: 'border-box'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '1.25rem' }}>
            <Award size={20} style={{ color: '#2563EB' }} />
            <h2 style={{ fontSize: '1.15rem', fontWeight: 800, margin: 0, color: '#0F172A' }}>
              Certification Details Summary
            </h2>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '1.25rem'
            }}
          >
            <div style={{ backgroundColor: '#F8FAFC', padding: '1rem', borderRadius: '10px', border: '1px solid #F1F5F9' }}>
              <span style={{ fontSize: '0.76rem', textTransform: 'uppercase', color: '#64748B', fontWeight: 700 }}>
                Certification Name
              </span>
              <div style={{ fontSize: '1.02rem', fontWeight: 700, color: '#0F172A', marginTop: '0.35rem' }}>
                {certName}
              </div>
            </div>


            <div style={{ backgroundColor: '#F8FAFC', padding: '1rem', borderRadius: '10px', border: '1px solid #F1F5F9' }}>
              <span style={{ fontSize: '0.76rem', textTransform: 'uppercase', color: '#64748B', fontWeight: 700 }}>
                Certifier / Certified Manager
              </span>
              <div style={{ fontSize: '1.02rem', fontWeight: 700, color: '#0F172A', marginTop: '0.35rem' }}>
                {certManager}
              </div>
            </div>

            <div style={{ backgroundColor: '#F8FAFC', padding: '1rem', borderRadius: '10px', border: '1px solid #F1F5F9' }}>
              <span style={{ fontSize: '0.76rem', textTransform: 'uppercase', color: '#64748B', fontWeight: 700 }}>
                Status &amp; Type
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.35rem' }}>
                <span
                  style={{
                    display: 'inline-block',
                    padding: '0.2rem 0.6rem',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    borderRadius: '9999px',
                    backgroundColor: certStatus.toLowerCase() === 'active' ? '#DCFCE7' : '#F1F5F9',
                    color: certStatus.toLowerCase() === 'active' ? '#166534' : '#475569'
                  }}
                >
                  {certStatus}
                </span>
                <span style={{ fontSize: '0.86rem', color: '#64748B' }}>({certType})</span>
              </div>
            </div>

            <div style={{ backgroundColor: '#F8FAFC', padding: '1rem', borderRadius: '10px', border: '1px solid #F1F5F9' }}>
              <span style={{ fontSize: '0.76rem', textTransform: 'uppercase', color: '#64748B', fontWeight: 700 }}>
                Certification % Complete
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.45rem' }}>
                <div style={{ flex: 1, height: '8px', backgroundColor: '#E2E8F0', borderRadius: '9999px', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.min(Math.max(certPct, 0), 100)}%`,
                      height: '100%',
                      backgroundColor: certPct > 0 ? '#2563EB' : 'transparent',
                      borderRadius: '9999px'
                    }}
                  />
                </div>
                <span style={{ fontWeight: 800, fontSize: '0.94rem', color: '#0F172A' }}>{certPct}%</span>
              </div>
            </div>

            <div style={{ backgroundColor: '#F8FAFC', padding: '1rem', borderRadius: '10px', border: '1px solid #F1F5F9' }}>
              <span style={{ fontSize: '0.76rem', textTransform: 'uppercase', color: '#64748B', fontWeight: 700 }}>
                Due Date
              </span>
              <div style={{ fontSize: '0.98rem', fontWeight: 600, color: '#334155', marginTop: '0.35rem' }}>
                {formatDueDate(certDueDate)}
              </div>
            </div>

            <div style={{ backgroundColor: '#F8FAFC', padding: '1rem', borderRadius: '10px', border: '1px solid #F1F5F9' }}>
              <span style={{ fontSize: '0.76rem', textTransform: 'uppercase', color: '#64748B', fontWeight: 700 }}>
                Creation Date
              </span>
              <div style={{ fontSize: '0.98rem', fontWeight: 600, color: '#334155', marginTop: '0.35rem' }}>
                {formatCreationDate(certCreationDate)}
              </div>
            </div>
          </div>
        </div>

        {/* SECTION 2: CERTIFIER WORKSHEET TABLE */}
        <div
          className="animate-fade-in"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            border: '1px solid #E2E8F0',
            boxShadow: '0 4px 12px -2px rgba(15, 23, 42, 0.05)',
            padding: '1.5rem',
            boxSizing: 'border-box'
          }}
        >
          {/* Controls Bar */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '1.25rem',
              flexWrap: 'wrap',
              gap: '1rem'
            }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <Users size={18} style={{ color: '#2563EB' }} />
                <h3 style={{ fontSize: '1.1rem', fontWeight: 800, margin: 0, color: '#0F172A' }}>
                  Certifier Worksheet / User Access Details
                </h3>
              </div>
            </div>

            {/* Right Search and Actions */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              {/* Search Bar */}
              <div style={{ position: 'relative', minWidth: '280px' }}>
                <span
                  style={{
                    position: 'absolute',
                    left: '0.85rem',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: '#94A3B8',
                    display: 'flex'
                  }}
                >
                  <Search size={15} />
                </span>
                <input
                  type="text"
                  placeholder="Filter by any column value..."
                  value={worksheetSearchTerm}
                  onChange={(e) => {
                    setWorksheetSearchTerm(e.target.value);
                    setWorksheetCurrentPage(1);
                  }}
                  style={{
                    width: '100%',
                    padding: '0.52rem 0.85rem 0.52rem 2.4rem',
                    fontSize: '0.84rem',
                    border: '1px solid #E2E8F0',
                    borderRadius: '8px',
                    backgroundColor: '#F8FAFC',
                    color: '#0F172A',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              {/* Rows Per Page */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.84rem', color: '#64748B' }}>
                <span>Rows:</span>
                <select
                  value={worksheetPageSize}
                  onChange={(e) => {
                    setWorksheetPageSize(Number(e.target.value));
                    setWorksheetCurrentPage(1);
                  }}
                  style={{
                    padding: '0.45rem 0.75rem',
                    fontSize: '0.84rem',
                    border: '1px solid #E2E8F0',
                    borderRadius: '6px',
                    backgroundColor: '#FFFFFF',
                    color: '#334155',
                    cursor: 'pointer',
                    outline: 'none'
                  }}
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>

              {/* Export Button */}
              <EnterpriseExportControl
                filename={`Certifier_Worksheet_${drillDownCertId || 'export'}`}
                sheetName="Certifier Worksheet"
                reportTitle={`Oracle Access Certification Worksheet - ${drillDownSummary?.name || drillDownSummary?.certificationName || `Certification #${drillDownCertId || ''}`}`}
                dataSource={environmentMode === 'ORACLE_FUSION' ? 'Live Oracle Fusion API' : 'Sample Data'}
                entityName="Records"
                buttonText="Export Excel"
                currentPageData={paginatedWorksheetRows}
                filteredCount={filteredWorksheetRows.length}
                totalCount={worksheetRows.length}
                appliedFilters={[
                  ...(drillDownCertId ? [{ label: 'Certification ID', value: String(drillDownCertId) }] : []),
                  ...(worksheetSearchTerm.trim() ? [{ label: 'Filter', value: worksheetSearchTerm }] : [])
                ]}
                availableColumns={activeWorksheetColumns.map((c) => ({
                  key: c.keys[0],
                  label: c.header,
                  defaultSelected: true,
                  getValue: (r: any) => wsVal(r, c.keys) || '—'
                }))}
                onFetchScopeData={async (scope) => {
                  if (scope === 'PAGE') return paginatedWorksheetRows;
                  if (scope === 'FILTERED') return filteredWorksheetRows;
                  return worksheetRows;
                }}
              />
            </div>
          </div>

          {/* Top Pagination Controls */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '0.84rem',
              color: '#64748B',
              marginBottom: '0.85rem',
              flexWrap: 'wrap',
              gap: '0.75rem'
            }}
          >
            <div>
              Showing <strong style={{ color: '#0F172A' }}>{totalWorksheetRecords > 0 ? (worksheetCurrentPage - 1) * worksheetPageSize + 1 : 0}–{Math.min(worksheetCurrentPage * worksheetPageSize, totalWorksheetRecords)}</strong> of <strong style={{ color: '#0F172A' }}>{totalWorksheetRecords}</strong> records
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem' }}>
                <span>Rows per page:</span>
                <select
                  className="form-select"
                  value={worksheetPageSize}
                  onChange={(e) => {
                    setWorksheetPageSize(Number(e.target.value));
                    setWorksheetCurrentPage(1);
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

              {totalWorksheetPages > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <button
                    type="button"
                    onClick={() => setWorksheetCurrentPage((p) => Math.max(p - 1, 1))}
                    disabled={worksheetCurrentPage === 1}
                    style={{
                      padding: '0.25rem 0.55rem',
                      height: '28px',
                      fontSize: '0.8rem',
                      border: '1px solid #CBD5E1',
                      borderRadius: '6px',
                      backgroundColor: '#FFFFFF',
                      cursor: worksheetCurrentPage === 1 ? 'not-allowed' : 'pointer',
                      opacity: worksheetCurrentPage === 1 ? 0.5 : 1,
                      display: 'flex',
                      alignItems: 'center'
                    }}
                  >
                    <ChevronLeft size={14} />
                  </button>

                  <span style={{ fontSize: '0.78rem', color: '#0F172A', padding: '0 0.35rem' }}>
                    Page {worksheetCurrentPage} of {totalWorksheetPages}
                  </span>

                  <button
                    type="button"
                    onClick={() => setWorksheetCurrentPage((p) => Math.min(p + 1, totalWorksheetPages))}
                    disabled={worksheetCurrentPage === totalWorksheetPages}
                    style={{
                      padding: '0.25rem 0.55rem',
                      height: '28px',
                      fontSize: '0.8rem',
                      border: '1px solid #CBD5E1',
                      borderRadius: '6px',
                      backgroundColor: '#FFFFFF',
                      cursor: worksheetCurrentPage === totalWorksheetPages ? 'not-allowed' : 'pointer',
                      opacity: worksheetCurrentPage === totalWorksheetPages ? 0.5 : 1,
                      display: 'flex',
                      alignItems: 'center'
                    }}
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* CERTIFIER WORKSHEET TABLE (ALL SOURCE BI REPORT COLUMNS) */}
          <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '8px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569' }}>
                  <th style={{ padding: '0.85rem 1rem', width: '45px', fontWeight: 700 }}>#</th>
                  {activeWorksheetColumns.map((c) => (
                    <th key={c.header} style={{ padding: '0.85rem 1rem', fontWeight: 700, whiteSpace: 'nowrap' }}>{c.header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loadingDetails ? (
                  <TableLoadingState
                    title="Loading Certifier Worksheet from Oracle Fusion..."
                    subtitle="Retrieving user access details and assignment actions"
                    colSpan={activeWorksheetColumns.length + 1}
                    skeletonRows={4}
                  />
                ) : paginatedWorksheetRows.length === 0 ? (
                  <tr>
                    <td colSpan={activeWorksheetColumns.length + 1} style={{ padding: '3rem 1rem', textAlign: 'center', color: '#64748B' }}>
                      <Users size={32} style={{ color: '#94A3B8', margin: '0 auto 0.75rem auto' }} />
                      <div style={{ fontWeight: 600, fontSize: '0.95rem', color: '#334155' }}>
                        No user access records found for this certification.
                      </div>
                      <div style={{ fontSize: '0.82rem', marginTop: '0.25rem', color: '#94A3B8' }}>
                        {worksheetSearchTerm
                          ? 'No worksheet records match your filter criteria.'
                          : 'Oracle BI Publisher returned 0 certifier worksheet rows for this Certification ID.'}
                      </div>
                    </td>
                  </tr>
                ) : (
                  paginatedWorksheetRows.map((row, idx) => {
                    const rowNum = (worksheetCurrentPage - 1) * worksheetPageSize + idx + 1;
                    return (
                      <tr
                        key={`${row.certificationId}_${row.userName}_${idx}`}
                        style={{
                          borderBottom: '1px solid #F1F5F9',
                          transition: 'background-color 0.15s ease'
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#F8FAFC')}
                        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                      >
                        <td style={{ padding: '0.9rem 1rem', fontWeight: 700, color: '#64748B' }}>{rowNum}</td>
                        {activeWorksheetColumns.map((c) => {
                          const v = wsVal(row, c.keys) || '—';
                          return (
                            <td key={c.header} style={{ padding: '0.9rem 1rem', color: '#334155', whiteSpace: 'nowrap' }}>
                              {c.icon === 'role' ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                  <ShieldCheck size={15} style={{ color: '#2563EB', flexShrink: 0 }} />
                                  <span style={{ fontWeight: 700, color: '#1E293B' }}>{v}</span>
                                </div>
                              ) : (
                                <span>{v}</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Worksheet Pagination Controls */}
          {totalWorksheetPages > 1 && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: '1.25rem',
                fontSize: '0.84rem',
                color: '#64748B'
              }}
            >
              <div>
                Page {worksheetCurrentPage} of {totalWorksheetPages}
              </div>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button
                  type="button"
                  onClick={() => setWorksheetCurrentPage((p) => Math.max(p - 1, 1))}
                  disabled={worksheetCurrentPage === 1}
                  style={{
                    padding: '0.35rem 0.75rem',
                    fontSize: '0.8rem',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    backgroundColor: '#FFFFFF',
                    cursor: worksheetCurrentPage === 1 ? 'not-allowed' : 'pointer',
                    opacity: worksheetCurrentPage === 1 ? 0.5 : 1
                  }}
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => setWorksheetCurrentPage((p) => Math.min(p + 1, totalWorksheetPages))}
                  disabled={worksheetCurrentPage === totalWorksheetPages}
                  style={{
                    padding: '0.35rem 0.75rem',
                    fontSize: '0.8rem',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    backgroundColor: '#FFFFFF',
                    cursor: worksheetCurrentPage === totalWorksheetPages ? 'not-allowed' : 'pointer',
                    opacity: worksheetCurrentPage === totalWorksheetPages ? 0.5 : 1
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: MAIN ACCESS CERTIFICATION LIST VIEW
  // =========================================================================
  return (
    <div className="page-container" style={{ maxWidth: '1600px' }}>
      {/* Top Banner Matching Screenshot */}
      <div
        className="page-header-banner animate-fade-in"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 50%, #3b82f6 100%)',
          borderRadius: '16px',
          padding: '2rem 2.25rem',
          position: 'relative',
          overflow: 'hidden',
          boxShadow: '0 10px 25px -5px rgba(37, 99, 235, 0.25)',
          marginBottom: '1rem',
          color: '#ffffff',
          flexWrap: 'wrap',
          gap: '1.25rem'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', position: 'relative', zIndex: 2 }}>
          <div
            style={{
              width: '52px',
              height: '52px',
              borderRadius: '12px',
              backgroundColor: 'rgba(255, 255, 255, 0.18)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}
          >
            <Award size={30} style={{ color: '#ffffff' }} />
          </div>
          <div>
            <h1
              style={{
                fontSize: '1.85rem',
                fontWeight: 800,
                fontFamily: 'var(--font-header, sans-serif)',
                margin: 0,
                letterSpacing: '-0.02em',
                color: '#ffffff'
              }}
            >
              Access Certification
            </h1>
          </div>
        </div>

      </div>



      {/* Error state if integration failed */}
      {error && (
        <div
          role="alert"
          className="animate-fade-in"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.85rem',
            backgroundColor: '#FEF2F2',
            border: '1px solid #F87171',
            borderRadius: '10px',
            padding: '1rem 1.25rem',
            marginBottom: '1.25rem',
            color: '#991B1B',
            fontSize: '0.88rem'
          }}
        >
          <AlertCircle size={18} style={{ color: '#DC2626', flexShrink: 0, marginTop: '0.1rem' }} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: '0.2rem' }}>Integration Notification</div>
            <div>{error}</div>
          </div>
          <button
            type="button"
            onClick={() => fetchCertifications(true)}
            style={{
              background: '#DC2626',
              border: 'none',
              borderRadius: '6px',
              color: '#ffffff',
              padding: '0.35rem 0.8rem',
              fontSize: '0.78rem',
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            Try Again
          </button>
        </div>
      )}

      {/* Main White Card with Table */}
      <div
        className="animate-fade-in"
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '14px',
          border: '1px solid #E2E8F0',
          boxShadow: '0 4px 12px -2px rgba(15, 23, 42, 0.05)',
          padding: '1.5rem',
          boxSizing: 'border-box'
        }}
      >
        {/* Top Controls Row */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1.25rem',
            flexWrap: 'wrap',
            gap: '1rem'
          }}
        >
          {/* Search bar */}
          <div style={{ position: 'relative', flex: '1 1 340px', maxWidth: '480px' }}>
            <span
              style={{
                position: 'absolute',
                left: '1rem',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#94A3B8',
                display: 'flex'
              }}
            >
              <Search size={16} />
            </span>
            <input
              type="text"
              placeholder="Search by certification name, ID, status, type, or date..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              style={{
                width: '100%',
                padding: '0.62rem 1rem 0.62rem 2.6rem',
                fontSize: '0.86rem',
                border: '1px solid #E2E8F0',
                borderRadius: '8px',
                backgroundColor: '#F8FAFC',
                color: '#0F172A',
                outline: 'none',
                boxSizing: 'border-box'
              }}
            />
          </div>

          {/* Right Action Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.84rem', color: '#64748B' }}>
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                style={{
                  padding: '0.45rem 0.75rem',
                  fontSize: '0.84rem',
                  border: '1px solid #E2E8F0',
                  borderRadius: '6px',
                  backgroundColor: '#FFFFFF',
                  color: '#334155',
                  cursor: 'pointer',
                  outline: 'none'
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => fetchCertifications(true)}
              disabled={loading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.48rem 0.95rem',
                fontSize: '0.84rem',
                fontWeight: 600,
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                backgroundColor: '#FFFFFF',
                color: '#1E293B',
                cursor: loading ? 'not-allowed' : 'pointer'
              }}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={exportCertificationsToExcel}
              disabled={filteredCertifications.length === 0}
              title="Export Access Certifications table to Excel (.xlsx)"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.48rem 0.95rem',
                fontSize: '0.84rem',
                fontWeight: 600,
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                backgroundColor: '#FFFFFF',
                color: '#1E293B',
                cursor: filteredCertifications.length === 0 ? 'not-allowed' : 'pointer',
                opacity: filteredCertifications.length === 0 ? 0.6 : 1
              }}
            >
              <FileSpreadsheet size={14} style={{ color: '#10B981' }} />
              <span>Export Excel</span>
            </button>
          </div>
        </div>

        {/* Counts Row */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '0.84rem',
            color: '#64748B',
            marginBottom: '0.85rem'
          }}
        >
          <div>
            <strong style={{ color: '#0F172A' }}>{totalRecords}</strong> records returned by Oracle BIP
          </div>
          <div>
            Showing {totalRecords > 0 ? (currentPage - 1) * pageSize + 1 : 0}-
            {Math.min(currentPage * pageSize, totalRecords)} of {totalRecords}
          </div>
        </div>

        {/* Table Container */}
        <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '8px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.86rem' }}>
            <thead>
              <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569' }}>
                <th style={{ padding: '0.85rem 1rem', width: '50px', fontWeight: 700 }}>#</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700 }}>CERTIFICATION NAME</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700 }}>TYPE</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700 }}>STATUS</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700, minWidth: '160px' }}>CERTIFICATION % COMPLETE</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700 }}>DUE DATE</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700 }}>CREATION DATE</th>
                <th style={{ padding: '0.85rem 1rem', fontWeight: 700, textAlign: 'center', width: '110px' }}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <TableLoadingState
                  title="Loading Access Certifications from Oracle Fusion..."
                  subtitle="Retrieving active certifications and compliance schedules"
                  colSpan={8}
                  skeletonRows={4}
                />
              ) : paginatedCertifications.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: '3rem 1rem', textAlign: 'center', color: '#64748B' }}>
                    <Award size={32} style={{ color: '#94A3B8', margin: '0 auto 0.75rem auto' }} />
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', color: '#334155' }}>
                      No Access Certifications found.
                    </div>
                    <div style={{ fontSize: '0.82rem', marginTop: '0.25rem', color: '#94A3B8' }}>
                      {searchTerm ? 'No records match your search filter.' : 'Oracle BI Publisher returned 0 certification rows.'}
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedCertifications.map((item, idx) => {
                  const rowNum = (currentPage - 1) * pageSize + idx + 1;
                  const pct = getPercentValue(item.certificationPercentComplete);
                  const certId = String(item.certificationId ?? item.id ?? '').trim();
                  const certName = item.name || item.certificationName || '—';

                  return (
                    <tr
                      key={certId || certName ? `${certName}_${certId || idx}` : idx}
                      style={{
                        borderBottom: '1px solid #F1F5F9',
                        transition: 'background-color 0.15s ease'
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#F8FAFC')}
                      onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                    >
                      <td style={{ padding: '0.9rem 1rem', fontWeight: 700, color: '#334155' }}>{rowNum}</td>
                      <td style={{ padding: '0.9rem 1rem' }}>
                        <button
                          type="button"
                          onClick={() => openCertificationDrillDown(item)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            margin: 0,
                            textAlign: 'left',
                            fontWeight: 700,
                            fontSize: '0.88rem',
                            color: '#1D4ED8',
                            cursor: 'pointer'
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                          onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                        >
                          {certName}
                        </button>
                      </td>
                      <td style={{ padding: '0.9rem 1rem', color: '#334155' }}>{item.type || 'Standard'}</td>
                      <td style={{ padding: '0.9rem 1rem' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '0.2rem 0.55rem',
                            fontSize: '0.78rem',
                            fontWeight: 700,
                            borderRadius: '9999px',
                            backgroundColor: String(item.status).toLowerCase() === 'active' ? '#DCFCE7' : '#F1F5F9',
                            color: String(item.status).toLowerCase() === 'active' ? '#166534' : '#475569'
                          }}
                        >
                          {item.status || 'Active'}
                        </span>
                      </td>
                      <td style={{ padding: '0.9rem 1rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: '130px' }}>
                          <div
                            style={{
                              flex: 1,
                              height: '6px',
                              backgroundColor: '#E2E8F0',
                              borderRadius: '9999px',
                              overflow: 'hidden'
                            }}
                          >
                            <div
                              style={{
                                width: `${Math.min(Math.max(pct, 0), 100)}%`,
                                height: '100%',
                                backgroundColor: pct > 0 ? '#2563EB' : 'transparent',
                                borderRadius: '9999px'
                              }}
                            />
                          </div>
                          <span style={{ fontWeight: 700, fontSize: '0.86rem', color: '#0F172A' }}>{pct}%</span>
                        </div>
                      </td>
                      <td style={{ padding: '0.9rem 1rem', color: '#334155' }}>{formatDueDate(item.dueDate)}</td>
                      <td style={{ padding: '0.9rem 1rem', color: '#334155' }}>{formatCreationDate(item.creationDate)}</td>
                      <td style={{ padding: '0.9rem 1rem', textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => openCertificationDrillDown(item)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem',
                            padding: '0.38rem 0.85rem',
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            borderRadius: '6px',
                            border: '1px solid #2563EB',
                            backgroundColor: '#2563EB',
                            color: '#FFFFFF',
                            cursor: 'pointer',
                            transition: 'all 0.15s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.backgroundColor = '#1D4ED8';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.backgroundColor = '#2563EB';
                          }}
                        >
                          <Eye size={14} />
                          <span>View</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination controls if more than 1 page */}
        {totalPages > 1 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginTop: '1.25rem',
              fontSize: '0.84rem',
              color: '#64748B'
            }}
          >
            <div>
              Page {currentPage} of {totalPages}
            </div>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                disabled={currentPage === 1}
                style={{
                  padding: '0.35rem 0.75rem',
                  fontSize: '0.8rem',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  backgroundColor: '#FFFFFF',
                  cursor: currentPage === 1 ? 'not-allowed' : 'pointer',
                  opacity: currentPage === 1 ? 0.5 : 1
                }}
              >
                Previous
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                disabled={currentPage === totalPages}
                style={{
                  padding: '0.35rem 0.75rem',
                  fontSize: '0.8rem',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  backgroundColor: '#FFFFFF',
                  cursor: currentPage === totalPages ? 'not-allowed' : 'pointer',
                  opacity: currentPage === totalPages ? 0.5 : 1
                }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
