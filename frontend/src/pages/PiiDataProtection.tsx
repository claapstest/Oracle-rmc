import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Shield,
  Search,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Edit3,
  Eye,
  Clock,
  Filter,
  X,
  Save,
  Info,
  FileText,
  Activity,
  Database,
  Lock,
  Trash2
} from 'lucide-react';
import { apiRequest } from '../services/api.js';

// ═══════════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════════

interface PiiPolicy {
  policyName: string;
  enforcementEnabled: boolean;
  policyVersion: number;
  registeredFields: number;
  configuredRules: number;
  lastUpdated: string;
  description: string;
}

interface PiiHealth {
  status: string;
  policyVersion: number;
  registeredFields: number;
  configuredRules: number;
  lastLoaded: string | null;
  error: string | null;
}

interface PiiFieldRule {
  id: string;
  maskingType: string;
  maskCharacter: string;
  visiblePrefix: number;
  visibleSuffix: number;
}

interface PiiField {
  id: string;
  fieldKey: string;
  displayName: string;
  category: string;
  aliases: string[];
  dataType: string;
  mandatory: boolean;
  description: string;
  rule: PiiFieldRule | null;
}

interface PiiAuditEntry {
  id: string;
  policyVersion: number;
  fieldKey: string;
  action: string;
  oldConfiguration: any;
  newConfiguration: any;
  changedBy: string;
  changedAt: string;
}

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

type TabId = 'overview' | 'fields' | 'audit';

// ═══════════════════════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════════════════════

const CATEGORIES = ['', 'IDENTITY', 'FINANCIAL', 'CONTACT', 'GOVERNMENT', 'EMPLOYMENT'] as const;
const CATEGORY_LABELS: Record<string, string> = {
  '': 'All Categories',
  IDENTITY: 'Identity',
  FINANCIAL: 'Financial',
  CONTACT: 'Contact',
  GOVERNMENT: 'Government',
  EMPLOYMENT: 'Employment',
};
const MASKING_TYPES = ['FULL', 'PARTIAL', 'EMAIL'] as const;
const MASK_CHARACTERS = ['*', '#', 'X', '•'] as const;
const DATA_TYPES = ['STRING', 'EMAIL', 'PHONE', 'NUMERIC', 'ADDRESS'] as const;

// ═══════════════════════════════════════════════════════════════════════════════
// Main Component
// ═══════════════════════════════════════════════════════════════════════════════

interface PiiDataProtectionProps {
  isActive?: boolean;
}

export default function PiiDataProtection({ isActive = true }: PiiDataProtectionProps) {
  const [activeTab, setActiveTab] = useState<TabId>('overview');

  // FE-PII-001: Overview state
  const [policy, setPolicy] = useState<PiiPolicy | null>(null);
  const [health, setHealth] = useState<PiiHealth | null>(null);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [policyError, setPolicyError] = useState('');

  // FE-PII-002: Fields state
  const [fields, setFields] = useState<PiiField[]>([]);
  const [fieldsPagination, setFieldsPagination] = useState<Pagination>({ page: 1, limit: 20, total: 0, totalPages: 0 });
  const [fieldsSearch, setFieldsSearch] = useState('');
  const [fieldsCategory, setFieldsCategory] = useState('');
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const [fieldsError, setFieldsError] = useState('');
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // FE-PII-003: Rule Editor state
  const [editingField, setEditingField] = useState<PiiField | null>(null);
  const [ruleForm, setRuleForm] = useState({ maskingType: 'FULL', maskCharacter: '*', visiblePrefix: 0, visibleSuffix: 0 });
  const [ruleSaving, setRuleSaving] = useState(false);
  const [ruleError, setRuleError] = useState('');
  const [ruleSuccess, setRuleSuccess] = useState('');

  // FE-PII-004: Preview state
  const [previewSample, setPreviewSample] = useState('');
  const [previewResult, setPreviewResult] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  // FE-PII-005: Audit state
  const [auditEntries, setAuditEntries] = useState<PiiAuditEntry[]>([]);
  const [auditPagination, setAuditPagination] = useState<Pagination>({ page: 1, limit: 20, total: 0, totalPages: 0 });
  const [auditFieldKey, setAuditFieldKey] = useState('');
  const [auditChangedBy, setAuditChangedBy] = useState('');
  const [auditFrom, setAuditFrom] = useState('');
  const [auditTo, setAuditTo] = useState('');
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');

  // Register new field state
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [registerForm, setRegisterForm] = useState({
    fieldKey: '', displayName: '', category: 'IDENTITY' as string, dataType: 'STRING' as string,
    description: '', maskingType: 'FULL' as string, maskCharacter: '*', visiblePrefix: 0, visibleSuffix: 0,
  });
  const [registerSaving, setRegisterSaving] = useState(false);
  const [registerError, setRegisterError] = useState('');

  // Delete field state
  const [deletingField, setDeletingField] = useState<PiiField | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // ─── API calls ──────────────────────────────────────────────────────────────

  const loadPolicy = useCallback(async () => {
    setPolicyLoading(true);
    setPolicyError('');
    try {
      const [pRes, hRes] = await Promise.all([
        apiRequest('/admin/pii/policy'),
        apiRequest('/admin/pii/health').catch(() => null),
      ]);
      setPolicy(pRes);
      if (hRes) setHealth(hRes);
    } catch (err: any) {
      setPolicyError(err?.data?.message || err?.message || 'Failed to load PII policy.');
    } finally {
      setPolicyLoading(false);
    }
  }, []);

  const loadFields = useCallback(async (page = 1, search = fieldsSearch, category = fieldsCategory) => {
    setFieldsLoading(true);
    setFieldsError('');
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '20');
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      const res = await apiRequest(`/admin/pii/fields?${params.toString()}`);
      setFields(res.fields || []);
      setFieldsPagination(res.pagination || { page: 1, limit: 20, total: 0, totalPages: 0 });
    } catch (err: any) {
      setFieldsError(err?.data?.message || err?.message || 'Failed to load PII fields.');
    } finally {
      setFieldsLoading(false);
    }
  }, [fieldsSearch, fieldsCategory]);

  const loadAudit = useCallback(async (page = 1) => {
    setAuditLoading(true);
    setAuditError('');
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      if (auditFieldKey) params.set('fieldKey', auditFieldKey);
      if (auditChangedBy) params.set('changedBy', auditChangedBy);
      if (auditFrom) params.set('from', auditFrom);
      if (auditTo) params.set('to', auditTo);
      const res = await apiRequest(`/admin/pii/audit?${params.toString()}`);
      setAuditEntries(res.entries || []);
      setAuditPagination(res.pagination || { page: 1, limit: 20, total: 0, totalPages: 0 });
    } catch (err: any) {
      setAuditError(err?.data?.message || err?.message || 'Failed to load audit history.');
    } finally {
      setAuditLoading(false);
    }
  }, [auditFieldKey, auditChangedBy, auditFrom, auditTo]);

  useEffect(() => {
    if (isActive) loadPolicy();
  }, [isActive, loadPolicy]);

  useEffect(() => {
    if (isActive && activeTab === 'fields') loadFields(1, fieldsSearch, fieldsCategory);
  }, [isActive, activeTab, fieldsCategory]);

  useEffect(() => {
    if (isActive && activeTab === 'audit') loadAudit(1);
  }, [isActive, activeTab]);

  const handleSearchChange = (val: string) => {
    setFieldsSearch(val);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      loadFields(1, val, fieldsCategory);
    }, 500);
  };

  // ─── FE-PII-003: Rule editor handlers ───────────────────────────────────────

  const openRuleEditor = (field: PiiField) => {
    setShowRegisterForm(false);
    setDeletingField(null);
    setDeleteError('');
    setEditingField(field);
    setRuleForm({
      maskingType: field.rule?.maskingType || 'FULL',
      maskCharacter: field.rule?.maskCharacter || '*',
      visiblePrefix: field.rule?.visiblePrefix ?? 0,
      visibleSuffix: field.rule?.visibleSuffix ?? 0,
    });
    setRuleError('');
    setRuleSuccess('');
    setPreviewSample('');
    setPreviewResult('');
    setPreviewError('');
  };

  const closeRuleEditor = () => {
    setEditingField(null);
    setRuleError('');
    setRuleSuccess('');
    setPreviewSample('');
    setPreviewResult('');
    setPreviewError('');
  };

  const saveRule = async () => {
    if (!editingField) return;
    setRuleSaving(true);
    setRuleError('');
    setRuleSuccess('');
    try {
      await apiRequest(`/admin/pii/fields/${encodeURIComponent(editingField.fieldKey)}/rule`, {
        method: 'PUT',
        body: JSON.stringify({
          maskingType: ruleForm.maskingType,
          maskCharacter: ruleForm.maskCharacter,
          visiblePrefix: ruleForm.visiblePrefix,
          visibleSuffix: ruleForm.visibleSuffix,
        }),
      });
      setRuleSuccess('Rule saved successfully.');
      loadFields(fieldsPagination.page, fieldsSearch, fieldsCategory);
      loadPolicy();
    } catch (err: any) {
      setRuleError(err?.data?.message || err?.message || 'Failed to save rule.');
    } finally {
      setRuleSaving(false);
    }
  };

  // ─── FE-PII-004: Preview handler ────────────────────────────────────────────

  const runPreview = async () => {
    if (!editingField || !previewSample.trim()) return;
    setPreviewLoading(true);
    setPreviewResult('');
    setPreviewError('');
    try {
      const res = await apiRequest('/admin/pii/preview', {
        method: 'POST',
        body: JSON.stringify({
          fieldKey: editingField.fieldKey,
          sampleValue: previewSample.trim(),
          maskingType: ruleForm.maskingType,
          maskCharacter: ruleForm.maskCharacter,
          visiblePrefix: ruleForm.visiblePrefix,
          visibleSuffix: ruleForm.visibleSuffix,
        }),
      });
      setPreviewResult(res.maskedValue);
      setPreviewSample('');
    } catch (err: any) {
      setPreviewError(err?.data?.message || err?.message || 'Preview failed.');
    } finally {
      setPreviewLoading(false);
    }
  };

  // ─── Register field handler ──────────────────────────────────────────────────

  const registerField = async () => {
    setRegisterSaving(true);
    setRegisterError('');
    try {
      if (!registerForm.fieldKey || !/^[A-Z][A-Z0-9_]*$/.test(registerForm.fieldKey)) {
        setRegisterError('Field key must be uppercase alphanumeric with underscores (e.g. MY_FIELD).');
        setRegisterSaving(false);
        return;
      }
      if (!registerForm.displayName.trim()) {
        setRegisterError('Display name is required.');
        setRegisterSaving(false);
        return;
      }
      await apiRequest('/admin/pii/fields', {
        method: 'POST',
        body: JSON.stringify({
          fieldKey: registerForm.fieldKey,
          displayName: registerForm.displayName.trim(),
          category: registerForm.category,
          dataType: registerForm.dataType,
          description: registerForm.description.trim() || undefined,
          rule: {
            maskingType: registerForm.maskingType,
            maskCharacter: registerForm.maskCharacter,
            visiblePrefix: registerForm.visiblePrefix,
            visibleSuffix: registerForm.visibleSuffix,
          },
        }),
      });
      setShowRegisterForm(false);
      setRegisterForm({ fieldKey: '', displayName: '', category: 'IDENTITY', dataType: 'STRING', description: '', maskingType: 'FULL', maskCharacter: '*', visiblePrefix: 0, visibleSuffix: 0 });
      loadFields(1, fieldsSearch, fieldsCategory);
      loadPolicy();
    } catch (err: any) {
      setRegisterError(err?.data?.message || err?.message || 'Failed to register field.');
    } finally {
      setRegisterSaving(false);
    }
  };

  // ─── Delete field handlers ──────────────────────────────────────────────────

  const openDeleteConfirm = (field: PiiField) => {
    setEditingField(null);
    setShowRegisterForm(false);
    setDeletingField(field);
    setDeleteError('');
  };

  const closeDeleteConfirm = () => {
    setDeletingField(null);
    setDeleteError('');
  };

  const confirmDeleteField = async () => {
    if (!deletingField) return;
    setDeleteLoading(true);
    setDeleteError('');
    try {
      await apiRequest(`/admin/pii/fields/${encodeURIComponent(deletingField.fieldKey)}`, {
        method: 'DELETE',
      });
      const nextPage = fields.length === 1 && fieldsPagination.page > 1
        ? fieldsPagination.page - 1
        : fieldsPagination.page;
      setDeletingField(null);
      loadFields(nextPage, fieldsSearch, fieldsCategory);
      loadPolicy();
    } catch (err: any) {
      setDeleteError(err?.data?.message || err?.message || 'Failed to delete field.');
    } finally {
      setDeleteLoading(false);
    }
  };

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  const fmtDate = (d: string) => {
    if (!d) return '—';
    try { return new Date(d).toLocaleString(); } catch { return d; }
  };

  const categoryBadge = (cat: string) => {
    const colors: Record<string, string> = {
      IDENTITY: 'var(--accent-blue)',
      FINANCIAL: 'var(--accent-green, #22c55e)',
      CONTACT: 'var(--accent-purple, #a855f7)',
      GOVERNMENT: 'var(--accent-red)',
      EMPLOYMENT: 'var(--accent-gold)',
    };
    const c = colors[cat] || 'var(--text-secondary)';
    return (
      <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.15rem 0.5rem', borderRadius: '9999px', backgroundColor: `color-mix(in srgb, ${c} 15%, transparent)`, color: c, border: `1px solid color-mix(in srgb, ${c} 30%, transparent)` }}>
        {cat}
      </span>
    );
  };

  const maskingBadge = (type: string | undefined) => {
    if (!type) return <span style={{ fontSize: '0.75rem', color: 'var(--accent-red)' }}>No Rule</span>;
    const colors: Record<string, string> = { FULL: 'var(--accent-red)', PARTIAL: 'var(--accent-gold)', EMAIL: 'var(--accent-blue)' };
    const c = colors[type] || 'var(--text-muted)';
    return (
      <span style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.15rem 0.5rem', borderRadius: '9999px', backgroundColor: `color-mix(in srgb, ${c} 15%, transparent)`, color: c, border: `1px solid color-mix(in srgb, ${c} 30%, transparent)` }}>
        {type}
      </span>
    );
  };

  // ═══════════════════════════════════════════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════════════════════════════════════════

  return (
    <div style={{ padding: '1.5rem 1.5rem 2rem', maxWidth: '100%', overflowX: 'hidden' }}>
      {/* ─── Header ──────────────────────────────────────────────────────────── */}
      <div className="page-header-banner animate-fade-in">
        <div style={{ position: 'relative', zIndex: 2 }}>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Shield size={26} />
            PII Data Protection
          </h1>
          <p>
            Global PII masking policy configuration, field registry and audit history.
          </p>
        </div>
      </div>

      {/* ─── Tab Navigation ──────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', gap: '0.25rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0' }}>
        {([
          { id: 'overview' as TabId, label: 'Overview', icon: Activity },
          { id: 'fields' as TabId, label: 'Field Registry', icon: Database },
          { id: 'audit' as TabId, label: 'Audit History', icon: Clock },
        ]).map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: '0.4rem',
              padding: '0.6rem 1rem', fontSize: '0.85rem', fontWeight: activeTab === tab.id ? 600 : 400,
              color: activeTab === tab.id ? 'var(--accent-blue)' : 'var(--text-secondary)',
              background: 'none', border: 'none', borderBottom: activeTab === tab.id ? '2px solid var(--accent-blue)' : '2px solid transparent',
              cursor: 'pointer', transition: 'all 0.15s', marginBottom: '-1px',
            }}
          >
            <tab.icon size={15} />
            {tab.label}
          </button>
        ))}
      </div>

      {/* ═══ FE-PII-001: Overview Tab ═════════════════════════════════════════ */}
      {activeTab === 'overview' && (
        <div className="animate-fade-in">
          {policyLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {[1, 2, 3].map(i => <div key={i} className="skeleton" style={{ height: '80px', borderRadius: '10px' }} />)}
            </div>
          ) : policyError ? (
            <div className="glass-panel" style={{ padding: '1.5rem', borderLeft: '4px solid var(--accent-red)', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <AlertCircle size={20} style={{ color: 'var(--accent-red)' }} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>Policy Unavailable</div>
                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{policyError}</div>
              </div>
              <button onClick={loadPolicy} className="btn btn-secondary" style={{ fontSize: '0.8rem', padding: '0.35rem 0.8rem' }}>Retry</button>
            </div>
          ) : policy && (
            <>
              {/* Summary Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
                <div className="glass-panel" style={{ padding: '1.25rem' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Lock size={14} style={{ color: 'var(--accent-green, #22c55e)' }} />
                    Enforcement Status
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, fontFamily: 'var(--font-header)', color: 'var(--accent-green, #22c55e)' }}>
                    ACTIVE
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Mandatory — cannot be disabled
                  </div>
                </div>

                <div className="glass-panel" style={{ padding: '1.25rem' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Database size={14} style={{ color: 'var(--accent-blue)' }} />
                    Registered Fields
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, fontFamily: 'var(--font-header)' }}>
                    {policy.registeredFields}
                  </div>
                </div>

                <div className="glass-panel" style={{ padding: '1.25rem' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Shield size={14} style={{ color: 'var(--accent-purple, #a855f7)' }} />
                    Configured Rules
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, fontFamily: 'var(--font-header)' }}>
                    {policy.configuredRules}
                  </div>
                </div>

                <div className="glass-panel" style={{ padding: '1.25rem' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <FileText size={14} style={{ color: 'var(--accent-gold)' }} />
                    Policy Version
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, fontFamily: 'var(--font-header)' }}>
                    v{policy.policyVersion}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Updated {fmtDate(policy.lastUpdated)}
                  </div>
                </div>
              </div>

              {/* Policy Details */}
              <div className="glass-panel" style={{ padding: '1.25rem', marginBottom: '1.5rem' }}>
                <h3 style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Info size={15} style={{ color: 'var(--accent-blue)' }} />
                  Policy Details
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '0.75rem', fontSize: '0.85rem' }}>
                  <div><span style={{ color: 'var(--text-muted)' }}>Policy Name:</span> <strong>{policy.policyName}</strong></div>
                  <div><span style={{ color: 'var(--text-muted)' }}>Description:</span> {policy.description || '—'}</div>
                </div>
              </div>

              {/* Health Status */}
              {health && (
                <div className="glass-panel" style={{ padding: '1.25rem' }}>
                  <h3 style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Activity size={15} style={{ color: health.status === 'HEALTHY' ? 'var(--accent-green, #22c55e)' : 'var(--accent-red)' }} />
                    Enforcement Health
                  </h3>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem' }}>
                    {health.status === 'HEALTHY' ? (
                      <CheckCircle2 size={16} style={{ color: 'var(--accent-green, #22c55e)' }} />
                    ) : (
                      <AlertCircle size={16} style={{ color: 'var(--accent-red)' }} />
                    )}
                    <span>Engine {health.status === 'HEALTHY' ? 'loaded and enforcing' : 'not loaded'}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                      ({health.registeredFields} fields, {health.configuredRules} rules)
                    </span>
                    {health.lastLoaded && (
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                        — Last reload: {fmtDate(health.lastLoaded)}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ═══ FE-PII-002: Fields Tab ═══════════════════════════════════════════ */}
      {activeTab === 'fields' && (
        <div className="animate-fade-in">
          {/* Rule Editor Overlay — FE-PII-003 & FE-PII-004 */}
          {editingField && (
            <div className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1.5rem', borderLeft: '4px solid var(--accent-blue)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
                <div>
                  <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.25rem' }}>
                    Edit Masking Rule
                  </h3>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                    <strong>{editingField.displayName}</strong> ({editingField.fieldKey})
                    {' '}{categoryBadge(editingField.category)} {editingField.mandatory && (
                      <span style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--accent-red)', marginLeft: '0.4rem' }}>MANDATORY</span>
                    )}
                  </div>
                </div>
                <button onClick={closeRuleEditor} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                  <X size={18} />
                </button>
              </div>

              {/* Rule Form */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.3rem' }}>Masking Type</label>
                  <select
                    value={ruleForm.maskingType}
                    onChange={e => setRuleForm(f => ({ ...f, maskingType: e.target.value }))}
                    className="input-field"
                    style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}
                  >
                    {MASKING_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.3rem' }}>Mask Character</label>
                  <select
                    value={ruleForm.maskCharacter}
                    onChange={e => setRuleForm(f => ({ ...f, maskCharacter: e.target.value }))}
                    className="input-field"
                    style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}
                  >
                    {MASK_CHARACTERS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.3rem' }}>Visible Prefix</label>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={ruleForm.visiblePrefix}
                    onChange={e => setRuleForm(f => ({ ...f, visiblePrefix: Math.max(0, parseInt(e.target.value) || 0) }))}
                    className="input-field"
                    style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.3rem' }}>Visible Suffix</label>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={ruleForm.visibleSuffix}
                    onChange={e => setRuleForm(f => ({ ...f, visibleSuffix: Math.max(0, parseInt(e.target.value) || 0) }))}
                    className="input-field"
                    style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}
                  />
                </div>
              </div>

              {/* Save / Error / Success */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem' }}>
                <button onClick={saveRule} disabled={ruleSaving} className="btn btn-primary" style={{ fontSize: '0.82rem', padding: '0.45rem 1rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                  <Save size={14} />
                  {ruleSaving ? 'Saving...' : 'Save Rule'}
                </button>
                <button onClick={closeRuleEditor} className="btn btn-secondary" style={{ fontSize: '0.82rem', padding: '0.45rem 1rem' }}>Cancel</button>
                {ruleError && <span style={{ fontSize: '0.8rem', color: 'var(--accent-red)' }}>{ruleError}</span>}
                {ruleSuccess && <span style={{ fontSize: '0.8rem', color: 'var(--accent-green, #22c55e)' }}>{ruleSuccess}</span>}
              </div>

              {/* FE-PII-004: Preview Panel */}
              <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                <h4 style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Eye size={14} />
                  Preview Masking
                </h4>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end', marginBottom: '0.5rem' }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Synthetic Sample</label>
                    <input
                      type="text"
                      value={previewSample}
                      onChange={e => setPreviewSample(e.target.value)}
                      placeholder="Enter test value (e.g. john.doe@example.com)"
                      className="input-field"
                      style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}
                      maxLength={500}
                    />
                  </div>
                  <button
                    onClick={runPreview}
                    disabled={previewLoading || !previewSample.trim()}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.82rem', padding: '0.5rem 1rem', display: 'flex', alignItems: 'center', gap: '0.3rem', whiteSpace: 'nowrap' }}
                  >
                    <Eye size={14} />
                    {previewLoading ? 'Running...' : 'Preview'}
                  </button>
                </div>
                {previewError && <div style={{ fontSize: '0.8rem', color: 'var(--accent-red)', marginBottom: '0.3rem' }}>{previewError}</div>}
                {previewResult && (
                  <div style={{ fontSize: '0.85rem', padding: '0.5rem 0.75rem', background: 'rgba(99,102,241,0.08)', borderRadius: '6px', border: '1px solid rgba(99,102,241,0.2)', fontFamily: 'monospace' }}>
                    Masked: <strong>{previewResult}</strong>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Delete Confirmation Overlay */}
          {deletingField && (
            <div className="glass-panel" style={{ padding: '1.25rem 1.5rem', marginBottom: '1.5rem', borderLeft: '4px solid var(--accent-red)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
                <div>
                  <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--accent-red)', marginBottom: '0.25rem' }}>
                    Delete PII Field
                  </h3>
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Are you sure you want to delete <strong>{deletingField.displayName}</strong> (<code>{deletingField.fieldKey}</code>)? This will permanently remove the field and its masking rule from the registry.
                  </div>
                </div>
                <button onClick={closeDeleteConfirm} disabled={deleteLoading} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                  <X size={18} />
                </button>
              </div>
              {deleteError && <div style={{ fontSize: '0.8rem', color: 'var(--accent-red)', marginBottom: '0.75rem' }}>{deleteError}</div>}
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button
                  onClick={confirmDeleteField}
                  disabled={deleteLoading}
                  className="btn"
                  style={{
                    fontSize: '0.82rem', padding: '0.45rem 1rem',
                    display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                    backgroundColor: 'var(--accent-red)', color: '#fff', border: 'none',
                  }}
                >
                  <Trash2 size={14} />
                  {deleteLoading ? 'Deleting...' : 'Confirm Delete'}
                </button>
                <button onClick={closeDeleteConfirm} disabled={deleteLoading} className="btn btn-secondary" style={{ fontSize: '0.82rem', padding: '0.45rem 1rem' }}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Register New Field Form */}
          {showRegisterForm && (
            <div className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1.5rem', borderLeft: '4px solid var(--accent-green, #22c55e)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
                <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Register New PII Field</h3>
                <button onClick={() => { setShowRegisterForm(false); setRegisterError(''); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                  <X size={18} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Field Key *</label>
                  <input type="text" value={registerForm.fieldKey} onChange={e => setRegisterForm(f => ({ ...f, fieldKey: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') }))} placeholder="e.g. SSN" className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Display Name *</label>
                  <input type="text" value={registerForm.displayName} onChange={e => setRegisterForm(f => ({ ...f, displayName: e.target.value }))} placeholder="e.g. Social Security Number" className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Category *</label>
                  <select value={registerForm.category} onChange={e => setRegisterForm(f => ({ ...f, category: e.target.value }))} className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}>
                    {CATEGORIES.filter(c => c !== '').map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Data Type</label>
                  <select value={registerForm.dataType} onChange={e => setRegisterForm(f => ({ ...f, dataType: e.target.value }))} className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}>
                    {DATA_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Masking Type *</label>
                  <select value={registerForm.maskingType} onChange={e => setRegisterForm(f => ({ ...f, maskingType: e.target.value }))} className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}>
                    {MASKING_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Mask Character</label>
                  <select value={registerForm.maskCharacter} onChange={e => setRegisterForm(f => ({ ...f, maskCharacter: e.target.value }))} className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }}>
                    {MASK_CHARACTERS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              </div>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>Description</label>
                <input type="text" value={registerForm.description} onChange={e => setRegisterForm(f => ({ ...f, description: e.target.value }))} placeholder="Optional description" className="input-field" style={{ width: '100%', padding: '0.5rem', fontSize: '0.85rem' }} />
              </div>
              {registerError && <div style={{ fontSize: '0.8rem', color: 'var(--accent-red)', marginBottom: '0.5rem' }}>{registerError}</div>}
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button onClick={registerField} disabled={registerSaving} className="btn btn-primary" style={{ fontSize: '0.82rem', padding: '0.45rem 1rem' }}>
                  {registerSaving ? 'Registering...' : 'Register Field'}
                </button>
                <button onClick={() => { setShowRegisterForm(false); setRegisterError(''); }} className="btn btn-secondary" style={{ fontSize: '0.82rem', padding: '0.45rem 1rem' }}>Cancel</button>
              </div>
            </div>
          )}

          {/* Search / Filter Bar */}
          <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: '200px' }}>
              <Search size={15} style={{ position: 'absolute', left: '0.65rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
              <input
                type="text"
                value={fieldsSearch}
                onChange={e => handleSearchChange(e.target.value)}
                placeholder="Search by field key or display name..."
                className="input-field"
                style={{ width: '100%', padding: '0.55rem 0.65rem 0.55rem 2.1rem', fontSize: '0.85rem' }}
              />
            </div>
            <select
              value={fieldsCategory}
              onChange={e => setFieldsCategory(e.target.value)}
              className="input-field"
              style={{ padding: '0.55rem', fontSize: '0.85rem', minWidth: '150px' }}
            >
              {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
            <button onClick={() => { setShowRegisterForm(true); setEditingField(null); setDeletingField(null); setDeleteError(''); }} className="btn btn-primary" style={{ fontSize: '0.82rem', padding: '0.5rem 1rem', whiteSpace: 'nowrap' }}>
              + Register Field
            </button>
          </div>

          {/* Fields Grid */}
          {fieldsLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {[1, 2, 3, 4].map(i => <div key={i} className="skeleton" style={{ height: '48px', borderRadius: '8px' }} />)}
            </div>
          ) : fieldsError ? (
            <div className="glass-panel" style={{ padding: '1.25rem', borderLeft: '4px solid var(--accent-red)', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <AlertCircle size={18} style={{ color: 'var(--accent-red)' }} />
              <span style={{ fontSize: '0.85rem', flex: 1 }}>{fieldsError}</span>
              <button onClick={() => loadFields(1, fieldsSearch, fieldsCategory)} className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.3rem 0.6rem' }}>Retry</button>
            </div>
          ) : fields.length === 0 ? (
            <div className="glass-panel" style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
              <Database size={32} style={{ marginBottom: '0.5rem', opacity: 0.4 }} />
              <div style={{ fontSize: '0.9rem', fontWeight: 600 }}>No PII fields registered</div>
              <div style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>Use "Register Field" to add your first PII field definition.</div>
            </div>
          ) : (
            <>
              {/* Top Pagination Controls */}
              {fieldsPagination.total > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', fontSize: '0.82rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <span>
                    Showing <strong style={{ color: 'var(--text-primary)' }}>{((fieldsPagination.page - 1) * fieldsPagination.limit) + 1}–{Math.min(fieldsPagination.page * fieldsPagination.limit, fieldsPagination.total)}</strong> of <strong style={{ color: 'var(--text-primary)' }}>{fieldsPagination.total}</strong> fields
                  </span>

                  {fieldsPagination.totalPages > 1 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      <button onClick={() => loadFields(fieldsPagination.page - 1, fieldsSearch, fieldsCategory)} disabled={fieldsPagination.page <= 1} className="btn btn-secondary" style={{ padding: '0.25rem 0.5rem', fontSize: '0.78rem', display: 'flex', alignItems: 'center' }}>
                        <ChevronLeft size={14} />
                      </button>
                      <span style={{ padding: '0 0.35rem', fontSize: '0.78rem', color: 'var(--text-primary)' }}>Page {fieldsPagination.page} of {fieldsPagination.totalPages}</span>
                      <button onClick={() => loadFields(fieldsPagination.page + 1, fieldsSearch, fieldsCategory)} disabled={fieldsPagination.page >= fieldsPagination.totalPages} className="btn btn-secondary" style={{ padding: '0.25rem 0.5rem', fontSize: '0.78rem', display: 'flex', alignItems: 'center' }}>
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="glass-panel" style={{ overflow: 'hidden' }}>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Field Key</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Display Name</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Category</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Data Type</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Masking</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Details</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'center', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fields.map(field => (
                        <tr key={field.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                          <td style={{ padding: '0.6rem 0.75rem' }}>
                            <code style={{ fontSize: '0.78rem', fontWeight: 600 }}>{field.fieldKey}</code>
                            {field.mandatory && <span style={{ fontSize: '0.65rem', color: 'var(--accent-red)', fontWeight: 700, marginLeft: '0.3rem' }}>REQ</span>}
                          </td>
                          <td style={{ padding: '0.6rem 0.75rem' }}>{field.displayName}</td>
                          <td style={{ padding: '0.6rem 0.75rem' }}>{categoryBadge(field.category)}</td>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{field.dataType}</td>
                          <td style={{ padding: '0.6rem 0.75rem' }}>{maskingBadge(field.rule?.maskingType)}</td>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                            {field.rule ? (
                              <span>char: {field.rule.maskCharacter} | prefix: {field.rule.visiblePrefix} | suffix: {field.rule.visibleSuffix}</span>
                            ) : '—'}
                          </td>
                          <td style={{ padding: '0.6rem 0.75rem', textAlign: 'center' }}>
                            <button
                              onClick={() => openRuleEditor(field)}
                              className="btn btn-secondary"
                              style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                            >
                              <Edit3 size={12} />
                              Edit
                            </button>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                              <button
                                onClick={() => openRuleEditor(field)}
                                className="btn btn-secondary"
                                style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                              >
                                <Edit3 size={12} />
                                Edit
                              </button>
                              <button
                                onClick={() => openDeleteConfirm(field)}
                                disabled={field.mandatory}
                                title={field.mandatory ? 'Mandatory PII fields cannot be deleted' : `Delete ${field.fieldKey}`}
                                className="btn btn-secondary"
                                style={{
                                  fontSize: '0.75rem', padding: '0.25rem 0.5rem',
                                  display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
                                  color: field.mandatory ? 'var(--text-muted)' : 'var(--accent-red)',
                                  opacity: field.mandatory ? 0.45 : 1,
                                  cursor: field.mandatory ? 'not-allowed' : 'pointer',
                                }}
                              >
                                <Trash2 size={12} />
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Pagination */}
              {fieldsPagination.totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  <span>
                    Showing {((fieldsPagination.page - 1) * fieldsPagination.limit) + 1}–{Math.min(fieldsPagination.page * fieldsPagination.limit, fieldsPagination.total)} of {fieldsPagination.total}
                  </span>
                  <div style={{ display: 'flex', gap: '0.35rem' }}>
                    <button onClick={() => loadFields(fieldsPagination.page - 1, fieldsSearch, fieldsCategory)} disabled={fieldsPagination.page <= 1} className="btn btn-secondary" style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem' }}>
                      <ChevronLeft size={14} />
                    </button>
                    <span style={{ padding: '0.3rem 0.6rem' }}>Page {fieldsPagination.page} of {fieldsPagination.totalPages}</span>
                    <button onClick={() => loadFields(fieldsPagination.page + 1, fieldsSearch, fieldsCategory)} disabled={fieldsPagination.page >= fieldsPagination.totalPages} className="btn btn-secondary" style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem' }}>
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ═══ FE-PII-005: Audit History Tab ════════════════════════════════════ */}
      {activeTab === 'audit' && (
        <div className="animate-fade-in">
          {/* Filters */}
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Field Key</label>
              <input type="text" value={auditFieldKey} onChange={e => setAuditFieldKey(e.target.value)} placeholder="e.g. SSN" className="input-field" style={{ padding: '0.45rem', fontSize: '0.82rem', width: '120px' }} />
            </div>
            <div>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>Changed By</label>
              <input type="text" value={auditChangedBy} onChange={e => setAuditChangedBy(e.target.value)} placeholder="Actor" className="input-field" style={{ padding: '0.45rem', fontSize: '0.82rem', width: '140px' }} />
            </div>
            <div>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>From</label>
              <input type="date" value={auditFrom} onChange={e => setAuditFrom(e.target.value)} className="input-field" style={{ padding: '0.45rem', fontSize: '0.82rem' }} />
            </div>
            <div>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.2rem' }}>To</label>
              <input type="date" value={auditTo} onChange={e => setAuditTo(e.target.value)} className="input-field" style={{ padding: '0.45rem', fontSize: '0.82rem' }} />
            </div>
            <button onClick={() => loadAudit(1)} className="btn btn-primary" style={{ fontSize: '0.78rem', padding: '0.45rem 0.8rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
              <Filter size={13} />
              Apply
            </button>
            <button onClick={() => { setAuditFieldKey(''); setAuditChangedBy(''); setAuditFrom(''); setAuditTo(''); setTimeout(() => loadAudit(1), 50); }} className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.45rem 0.8rem' }}>
              Clear
            </button>
          </div>

          {/* Audit Grid */}
          {auditLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {[1, 2, 3].map(i => <div key={i} className="skeleton" style={{ height: '48px', borderRadius: '8px' }} />)}
            </div>
          ) : auditError ? (
            <div className="glass-panel" style={{ padding: '1.25rem', borderLeft: '4px solid var(--accent-red)', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <AlertCircle size={18} style={{ color: 'var(--accent-red)' }} />
              <span style={{ fontSize: '0.85rem', flex: 1 }}>{auditError}</span>
              <button onClick={() => loadAudit(1)} className="btn btn-secondary" style={{ fontSize: '0.78rem', padding: '0.3rem 0.6rem' }}>Retry</button>
            </div>
          ) : auditEntries.length === 0 ? (
            <div className="glass-panel" style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
              <Clock size={32} style={{ marginBottom: '0.5rem', opacity: 0.4 }} />
              <div style={{ fontSize: '0.9rem', fontWeight: 600 }}>No audit records</div>
              <div style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>Configuration changes will appear here.</div>
            </div>
          ) : (
            <>
              {/* Top Pagination Controls */}
              {auditPagination.total > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', fontSize: '0.82rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <span>
                    Showing <strong style={{ color: 'var(--text-primary)' }}>{((auditPagination.page - 1) * auditPagination.limit) + 1}–{Math.min(auditPagination.page * auditPagination.limit, auditPagination.total)}</strong> of <strong style={{ color: 'var(--text-primary)' }}>{auditPagination.total}</strong> audit entries
                  </span>

                  {auditPagination.totalPages > 1 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      <button onClick={() => loadAudit(auditPagination.page - 1)} disabled={auditPagination.page <= 1} className="btn btn-secondary" style={{ padding: '0.25rem 0.5rem', fontSize: '0.78rem', display: 'flex', alignItems: 'center' }}>
                        <ChevronLeft size={14} />
                      </button>
                      <span style={{ padding: '0 0.35rem', fontSize: '0.78rem', color: 'var(--text-primary)' }}>Page {auditPagination.page} of {auditPagination.totalPages}</span>
                      <button onClick={() => loadAudit(auditPagination.page + 1)} disabled={auditPagination.page >= auditPagination.totalPages} className="btn btn-secondary" style={{ padding: '0.25rem 0.5rem', fontSize: '0.78rem', display: 'flex', alignItems: 'center' }}>
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="glass-panel" style={{ overflow: 'hidden' }}>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Timestamp</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Field Key</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Action</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Old Rule</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>New Rule</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Changed By</th>
                        <th style={{ padding: '0.65rem 0.75rem', textAlign: 'left', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Version</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditEntries.map(entry => (
                        <tr key={entry.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{fmtDate(entry.changedAt)}</td>
                          <td style={{ padding: '0.6rem 0.75rem' }}><code style={{ fontSize: '0.78rem' }}>{entry.fieldKey}</code></td>
                          <td style={{ padding: '0.6rem 0.75rem' }}>
                            <span style={{
                              fontSize: '0.7rem', fontWeight: 600, padding: '0.1rem 0.4rem', borderRadius: '4px',
                              backgroundColor: entry.action === 'CREATE_FIELD'
                                ? 'rgba(34,197,94,0.12)'
                                : entry.action === 'DELETE_FIELD'
                                  ? 'rgba(239,68,68,0.12)'
                                  : 'rgba(234,179,8,0.12)',
                              color: entry.action === 'CREATE_FIELD'
                                ? 'var(--accent-green, #22c55e)'
                                : entry.action === 'DELETE_FIELD'
                                  ? 'var(--accent-red)'
                                  : 'var(--accent-gold)',
                            }}>
                              {entry.action}
                            </span>
                          </td>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.75rem', color: 'var(--text-muted)', maxWidth: '180px' }}>
                            {entry.oldConfiguration ? formatRuleConfig(entry.oldConfiguration) : '—'}
                          </td>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.75rem', color: 'var(--text-secondary)', maxWidth: '180px' }}>
                            {entry.newConfiguration ? formatRuleConfig(entry.newConfiguration) : '—'}
                          </td>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.78rem' }}>{entry.changedBy}</td>
                          <td style={{ padding: '0.6rem 0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>v{entry.policyVersion}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Pagination */}
              {auditPagination.totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  <span>
                    Showing {((auditPagination.page - 1) * auditPagination.limit) + 1}–{Math.min(auditPagination.page * auditPagination.limit, auditPagination.total)} of {auditPagination.total}
                  </span>
                  <div style={{ display: 'flex', gap: '0.35rem' }}>
                    <button onClick={() => loadAudit(auditPagination.page - 1)} disabled={auditPagination.page <= 1} className="btn btn-secondary" style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem' }}>
                      <ChevronLeft size={14} />
                    </button>
                    <span style={{ padding: '0.3rem 0.6rem' }}>Page {auditPagination.page} of {auditPagination.totalPages}</span>
                    <button onClick={() => loadAudit(auditPagination.page + 1)} disabled={auditPagination.page >= auditPagination.totalPages} className="btn btn-secondary" style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem' }}>
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatRuleConfig(config: any): string {
  if (!config) return '—';
  const parts: string[] = [];
  if (config.maskingType) parts.push(config.maskingType);
  if (config.maskCharacter) parts.push(`char: ${config.maskCharacter}`);
  if (typeof config.visiblePrefix === 'number') parts.push(`pre: ${config.visiblePrefix}`);
  if (typeof config.visibleSuffix === 'number') parts.push(`suf: ${config.visibleSuffix}`);
  if (config.category) parts.push(config.category);
  if (config.dataType) parts.push(config.dataType);
  return parts.join(' | ') || '—';
}
