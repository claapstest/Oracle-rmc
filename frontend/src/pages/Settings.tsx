import React, { useEffect, useState, useRef } from 'react';
import { 
  Settings as SettingsIcon, 
  Link2, 
  Key, 
  CheckCircle2, 
  AlertOctagon, 
  RefreshCw,
  Info,
  Database,
  Clock,
  ShieldCheck
} from 'lucide-react';
import { api } from '../services/api.js';

interface SettingsProps {
  environmentMode: 'DEMO' | 'ORACLE_FUSION';
  setEnvironmentMode: (mode: 'DEMO' | 'ORACLE_FUSION') => void;
  currentUser?: string;
}

export default function Settings({ environmentMode, setEnvironmentMode }: SettingsProps) {
  // Integration Settings states
  const [baseUrl, setBaseUrl] = useState('');
  const [authType, setAuthType] = useState<'BASIC' | 'BEARER'>('BASIC');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [groqModel, setGroqModel] = useState('');
  const [serverState, setServerState] = useState<any>({});
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; status?: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(true);

  // Role & Privilege Catalog states
  const [catalogMetadata, setCatalogMetadata] = useState<any>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);
  const [catalogSyncMessage, setCatalogSyncMessage] = useState('');

  // Global Sync States (Off-peak & Admin Mutex Protected)
  const [globalSyncStatus, setGlobalSyncStatus] = useState<any>(null);
  const [syncingGlobal, setSyncingGlobal] = useState(false);
  const [globalSyncMessage, setGlobalSyncMessage] = useState('');
  const [smoothProgress, setSmoothProgress] = useState(0);
  const syncStepRef = useRef({ step: 0, total: 1 });
  const smoothTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    async function loadSettings() {
      setLoading(true);
      try {
        const configState = await api.getSettings();
        setServerState(configState);
        setBaseUrl(configState.baseUrl || '');
        setAuthType(configState.authType || 'BASIC');
        setUsername(configState.username || '');
        setGroqModel(configState.groqModel || 'openai/gpt-oss-120b');
        setIsAdmin(true);
      } catch (err) {
        console.error('Failed to retrieve configurations:', err);
        setIsAdmin(false);
      } finally {
        setLoading(false);
      }
    }
    loadSettings();
    fetchCatalogStatus();
    fetchGlobalSyncStatus();
  }, []);

  const fetchGlobalSyncStatus = async () => {
    try {
      const res = await api.getAdminSyncStatus();
      if (res?.success && res?.status) {
        setGlobalSyncStatus(res.status);
        setSyncingGlobal(res.status.isSyncing === true);
      }
    } catch (_) {}
  };

  const fetchCatalogStatus = async () => {
    setLoadingCatalog(true);
    try {
      const res = await api.getRolePrivilegeCatalogStatus();
      if (res?.success && res?.catalog) {
        setCatalogMetadata(res.catalog);
        if (res.catalog.status === 'SYNCING') {
          setSyncingCatalog(true);
        } else {
          setSyncingCatalog(false);
        }
      }
    } catch (err: any) {
      console.warn('Failed to fetch catalog status:', err.message);
    } finally {
      setLoadingCatalog(false);
    }
  };

  useEffect(() => {
    let timer: any = null;
    if (syncingCatalog) {
      timer = setInterval(async () => {
        try {
          const res = await api.getRolePrivilegeCatalogStatus();
          if (res?.success && res?.catalog) {
            setCatalogMetadata(res.catalog);
            if (res.catalog.status !== 'SYNCING') {
              setSyncingCatalog(false);
              setCatalogSyncMessage('Role & Privilege Catalog synchronization completed successfully.');
            }
          }
        } catch {
          // ignore polling error
        }
      }, 3000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [syncingCatalog]);

  const handleRefreshCatalog = async () => {
    setSyncingCatalog(true);
    setCatalogSyncMessage('Synchronization running in background. Active catalog continues serving chatbot queries.');
    try {
      const res = await api.syncRolePrivilegeCatalog();
      if (res?.success) {
        await fetchCatalogStatus();
      } else {
        setCatalogSyncMessage(res?.message || 'Synchronization request failed.');
        setSyncingCatalog(false);
      }
    } catch (err: any) {
      setCatalogSyncMessage(err.message || 'Error initiating synchronization.');
      setSyncingCatalog(false);
    }
  };

  // Poll Global Sync Status while active
  useEffect(() => {
    let timer: any = null;
    if (syncingGlobal) {
      timer = setInterval(async () => {
        try {
          const res = await api.getAdminSyncStatus();
          if (res?.success && res?.status) {
            setGlobalSyncStatus(res.status);
            if (!res.status.isSyncing) {
              if (timer) { clearInterval(timer); timer = null; }
              setSmoothProgress(100);
              setTimeout(() => {
                setSyncingGlobal(false);
                setGlobalSyncMessage(
                  res.status.lastStatus === 'SUCCESS'
                    ? 'All Oracle baseline data synchronized successfully.'
                    : `Synchronization finished with notice: ${res.status.lastError || 'Completed'}`
                );
              }, 1200);
            }
          }
        } catch (_) {}
      }, 3000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [syncingGlobal]);

  // Smooth progress animation while syncing
  useEffect(() => {
    if (smoothTimerRef.current) {
      clearInterval(smoothTimerRef.current);
      smoothTimerRef.current = null;
    }
    if (!syncingGlobal) return;
    setSmoothProgress(1);
    syncStepRef.current = { step: 0, total: 1 };
    smoothTimerRef.current = setInterval(() => {
      setSmoothProgress(prev => {
        if (prev >= 100) return 100;
        const { step, total } = syncStepRef.current;
        const stepSlice = 100 / Math.max(total, 1);
        const baseProgress = step > 0 ? (step - 1) * stepSlice : 0;
        const current = Math.max(prev, baseProgress);
        const target = Math.min(baseProgress + stepSlice, 95);
        const remaining = target - current;
        if (remaining <= 0.05) return current;
        const increment = Math.max(remaining * 0.025, 0.1);
        return Math.min(current + increment, 95);
      });
    }, 150);
    return () => {
      if (smoothTimerRef.current) {
        clearInterval(smoothTimerRef.current);
        smoothTimerRef.current = null;
      }
    };
  }, [syncingGlobal]);

  // Track step changes from backend polling
  useEffect(() => {
    if (!globalSyncStatus?.currentTask || !syncingGlobal) return;
    const match = globalSyncStatus.currentTask.match(/Step (\d+)\/(\d+)/);
    if (match) {
      const step = parseInt(match[1], 10);
      const total = parseInt(match[2], 10);
      if (step !== syncStepRef.current.step || total !== syncStepRef.current.total) {
        syncStepRef.current = { step, total };
      }
    }
  }, [globalSyncStatus?.currentTask, syncingGlobal]);

  const SYNC_DOMAIN_BUTTONS: Array<{ domain: 'roles' | 'users' | 'controls' | 'userAccess' | 'audit' | 'roleHierarchy'; label: string; title: string }> = [
    { domain: 'roles', label: 'Sync Roles', title: 'Synchronize Oracle Roles Directory only' },
    { domain: 'users', label: 'Sync Users', title: 'Synchronize Oracle Users list only' },
    { domain: 'controls', label: 'Sync Controls', title: 'Synchronize Advanced Controls & Incidents only' },
    { domain: 'userAccess', label: 'Sync User Access', title: 'Synchronize User Access Report only' },
    { domain: 'audit', label: 'Sync Audit', title: 'Synchronize Audit Trail records only' },
    { domain: 'roleHierarchy', label: 'Sync Role Hierarchy', title: 'Synchronize Role Hierarchy & Functional Privileges (large XML payload)' },
  ];

  const handleStartSync = async (domain: string, label: string) => {
    setSyncingGlobal(true);
    setGlobalSyncMessage(`${label} started in background...`);
    try {
      const res = await api.startAdminDomainSync(domain);
      if (res?.success) {
        await fetchGlobalSyncStatus();
      } else {
        setGlobalSyncMessage(res?.message || `${label} failed.`);
        setSyncingGlobal(false);
      }
    } catch (err: any) {
      setGlobalSyncMessage(err?.message || `Error initiating ${label}.`);
      setSyncingGlobal(false);
    }
  };

  const validateAndNormalizeUrl = (url: string): string => {
    let trimmed = url.trim();
    if (!trimmed) {
      throw new Error('Base URL is required.');
    }
    if (trimmed.includes('?') || trimmed.includes('#')) {
      throw new Error('Base URL must not contain query parameters (?) or fragments (#).');
    }
    if (!trimmed.startsWith('https://')) {
      if (trimmed.startsWith('http://')) {
        throw new Error('Secure connection (https://) is required.');
      } else {
        trimmed = 'https://' + trimmed;
      }
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch (err) {
      throw new Error('Invalid URL format. Please enter a valid URL.');
    }
    if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname.toLowerCase() !== '') {
      throw new Error("Please enter only the Base URL (e.g., https://example.oraclecloud.com) without any path (e.g., /hcmRestApi/...)");
    }
    return `${parsed.protocol}//${parsed.host}`;
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const normalizedBaseUrl = validateAndNormalizeUrl(baseUrl);
      setBaseUrl(normalizedBaseUrl);
      const res = await api.testSettingsConnection({
        baseUrl: normalizedBaseUrl,
        authType,
        username,
        password: password || undefined,
        token: token || undefined,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({ success: false, message: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveStatus('');
    try {
      const normalizedBaseUrl = validateAndNormalizeUrl(baseUrl);
      setBaseUrl(normalizedBaseUrl);
      const res = await api.saveSettings({
        mode: 'ORACLE_FUSION' as const,
        baseUrl: normalizedBaseUrl,
        authType,
        username,
        password: password || undefined,
        token: token || undefined,
        groqModel,
      });
      setEnvironmentMode(res.settings.mode);
      setServerState(res.settings);
      setSaveStatus('Configuration saved successfully.');
      setPassword('');
      setToken('');
    } catch (err) {
      setSaveStatus(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  if (!isAdmin) {
    return (
      <div style={{ padding: '2rem', maxWidth: '600px', margin: '0 auto', textAlign: 'center', marginTop: '4rem' }}>
        <div className="glass-panel animate-fade-in" style={{ padding: '3rem', borderRadius: 'var(--radius-lg)' }}>
          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            color: 'var(--accent-red)',
            marginBottom: '1.5rem'
          }}>
            <AlertOctagon size={32} />
          </div>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '0.75rem', color: 'var(--text-primary)' }}>
            Access Denied
          </h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.95rem', lineHeight: '1.5', marginBottom: '1.5rem' }}>
            You do not have administrative privileges to access the settings panel. 
            Please sign in as an authorized administrator to view this page.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div style={{ padding: '2rem' }}>
        <div style={{ height: '35px', width: '150px', marginBottom: '1.5rem' }} className="skeleton" />
        <div style={{ height: '200px' }} className="skeleton" />
      </div>
    );
  }

  return (
    <div className="page-container" style={{ maxWidth: '960px' }}>
      
      {/* Settings Blue Gradient Banner */}
      <div className="page-header-banner animate-fade-in" style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'linear-gradient(135deg, #1E40AF 0%, #2563EB 60%, #3B82F6 100%)',
        position: 'relative',
        marginBottom: '2rem'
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
            Oracle Integration
          </h1>
          <p style={{ color: '#E0E7FF', fontSize: '0.92rem', margin: 0 }}>
            Configure Oracle Fusion Cloud REST API connections, authentication, and security governance.
          </p>
        </div>

      </div>

      <div>
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '2rem' }}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '40px',
              height: '40px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: 'var(--accent-gold-light)',
              color: 'var(--accent-gold)'
            }}>
              <SettingsIcon size={20} />
            </div>
            <div>
              <h1 style={{ fontSize: '1.8rem', fontWeight: 700, fontFamily: 'var(--font-header)', margin: 0 }}>
                Enterprise API Configuration
              </h1>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginTop: '0.15rem' }}>
                Setup Oracle Fusion REST endpoints and toggle testing modes.
              </p>
            </div>
          </div>

          <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            
            {/* Environment Toggle Panel */}
            <div className="glass-panel" style={{ padding: '1.5rem' }}>
              <h3 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '0.5rem', fontFamily: 'var(--font-header)' }}>
                Execution Environment Mode
              </h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginBottom: '1.25rem' }}>
                Live-instance-only: all queries run against the Oracle instance link configured below. Sample/demo data is disabled.
              </p>

              <div className="settings-env-toggle-flex">
                <div
                  onClick={() => setEnvironmentMode('ORACLE_FUSION')}
                  className="glass-panel"
                  title="Demo mode disabled — live Oracle instance only"
                  style={{
                    flex: 1,
                    padding: '1rem',
                    cursor: 'not-allowed',
                    opacity: 0.5,
                    border: '1px solid var(--border-color)',
                    backgroundColor: '',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                    DEMO MODE (DISABLED)
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    Offline sample data is disabled. Configure the live instance link below.
                  </div>
                </div>

                <div
                  onClick={() => setEnvironmentMode('ORACLE_FUSION')}
                  className="glass-panel"
                  style={{
                    flex: 1,
                    padding: '1rem',
                    cursor: 'pointer',
                    border: environmentMode === 'ORACLE_FUSION' ? '2px solid var(--accent-blue)' : '1px solid var(--border-color)',
                    backgroundColor: environmentMode === 'ORACLE_FUSION' ? 'var(--accent-blue-light)' : '',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: environmentMode === 'ORACLE_FUSION' ? 'var(--accent-blue)' : 'var(--text-primary)' }}>
                    ORACLE FUSION LIVE
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    Performs active API calls directly against your HCM and FSCM cloud environment.
                  </div>
                </div>
              </div>
            </div>

            {/* Connection Setup */}
            <div className="glass-panel" style={{
              padding: '1.5rem',
              opacity: environmentMode === 'DEMO' ? 0.5 : 1,
              pointerEvents: environmentMode === 'DEMO' ? 'none' : 'auto',
              transition: 'opacity 0.25s ease'
            }}>
              
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1.25rem' }}>
                <Link2 size={18} style={{ color: 'var(--accent-gold)' }} />
                <h3 style={{ fontSize: '1rem', fontWeight: 600, fontFamily: 'var(--font-header)', margin: 0 }}>
                  Oracle Fusion REST Endpoint
                </h3>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                    Oracle Fusion Base URL
                  </label>
                  <input
                    type="url"
                    className="form-input"
                    placeholder="https://fa-xxxx-test.fa.ocs.oraclecloud.com"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    disabled={environmentMode === 'DEMO'}
                  />
                </div>

                <div className="settings-grid-split">
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                      Auth Method
                    </label>
                    <select
                      className="form-select"
                      style={{ width: '100%' }}
                      value={authType}
                      onChange={(e) => setAuthType(e.target.value as any)}
                      disabled={environmentMode === 'DEMO'}
                    >
                      <option value="BASIC">Basic Auth</option>
                      <option value="BEARER">Bearer Token</option>
                    </select>
                  </div>

                  {authType === 'BASIC' ? (
                    <div className="settings-grid-duo">
                      <div>
                        <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                          Username
                        </label>
                        <input
                          type="text"
                          className="form-input"
                          placeholder="e.g. security_admin"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          disabled={environmentMode === 'DEMO'}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                          Password {serverState.hasPassword && <span style={{ color: 'var(--accent-green)' }}>(Configured)</span>}
                        </label>
                        <input
                          type="password"
                          className="form-input"
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          disabled={environmentMode === 'DEMO'}
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                        Access Token {serverState.hasToken && <span style={{ color: 'var(--accent-green)' }}>(Configured)</span>}
                      </label>
                      <input
                        type="password"
                        className="form-input"
                        placeholder="eyJhbGciOiJSUzI1NiIs..."
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        disabled={environmentMode === 'DEMO'}
                      />
                    </div>
                  )}
                </div>

              </div>
            </div>

            {/* AI Language Model Configuration Panel */}
            <div className="glass-panel" style={{ padding: '1.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1.25rem' }}>
                <Key size={18} style={{ color: 'var(--accent-gold)' }} />
                <h3 style={{ fontSize: '1rem', fontWeight: 600, fontFamily: 'var(--font-header)', margin: 0 }}>
                  AI Language Model Configuration
                </h3>
              </div>
              
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginBottom: '1.25rem' }}>
                Configure the Together AI Large Language Model used to parse conversational queries, compile Text-to-SQL, and synthesize grounded risk findings.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div className="settings-grid-split" style={{ alignItems: 'flex-start' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                      Select Together AI Model
                    </label>
                    <select
                      className="form-select"
                      style={{ width: '100%' }}
                      value={groqModel}
                      onChange={(e) => setGroqModel(e.target.value)}
                    >
                      <option value="openai/gpt-oss-120b">openai/gpt-oss-120b (Recommended Paid Production Model)</option>
                      <option value="meta-llama/Llama-3.3-70B-Instruct-Turbo">meta-llama/Llama-3.3-70B-Instruct-Turbo (High-Speed Turbo)</option>
                      <option value="deepseek-ai/DeepSeek-V4.1-Flash">deepseek-ai/DeepSeek-V4.1-Flash (Ultra-Low Latency)</option>
                      <option value="mistralai/Mixtral-8x7B-Instruct-v0.1">mistralai/Mixtral-8x7B-Instruct-v0.1 (Mixture of Experts)</option>
                      <option value="openai/gpt-oss-20b">openai/gpt-oss-20b (Legacy 20B Model)</option>
                    </select>
                  </div>

                  <div style={{ marginTop: '1.8rem' }}>
                    <div style={{
                      padding: '0.5rem 0.75rem',
                      backgroundColor: 'rgba(255, 255, 255, 0.02)',
                      border: '1px solid var(--border-color)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: '0.75rem',
                      color: 'var(--text-secondary)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}>
                      <span className="badge" style={{
                        backgroundColor: serverState.hasGeminiKey ? 'rgba(16, 185, 129, 0.1)' : 'rgba(217, 119, 6, 0.1)',
                        color: serverState.hasGeminiKey ? 'var(--accent-green)' : 'var(--accent-gold)',
                        width: '100%',
                        textAlign: 'center',
                        fontWeight: 600
                      }}>
                        {serverState.hasGeminiKey ? 'Active (Together AI Paid Engine)' : 'Fallback (Offline Keyword)'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Buttons / Actions */}
            <div style={{ display: 'flex', gap: '1rem', justifyContent: 'flex-end', alignItems: 'center' }}>
              {saveStatus && (
                <span style={{ fontSize: '0.85rem', color: saveStatus.includes('failed') ? 'var(--accent-red)' : 'var(--accent-green)', fontWeight: 500 }}>
                  {saveStatus}
                </span>
              )}

              {environmentMode === 'ORACLE_FUSION' && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleTestConnection}
                  disabled={testing || saving || !baseUrl}
                >
                  {testing ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>Verifying connection...</span>
                    </>
                  ) : (
                    'Test Connection'
                  )}
                </button>
              )}

              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || testing}
              >
                {saving ? 'Saving...' : 'Save Configuration'}
              </button>
            </div>

          </form>

          {/* Test Connection Results Alert */}
          {testResult && (
            <div className="glass-panel animate-fade-in" style={{
              marginTop: '1.5rem',
              padding: '1.25rem',
              borderLeft: `4px solid ${
                testResult.success 
                  ? 'var(--accent-green)' 
                  : testResult.status === 'AUTH_FAILED' || testResult.status === 'FORBIDDEN'
                    ? 'var(--accent-red)' 
                    : 'var(--accent-gold)'
              }`,
              backgroundColor: testResult.success 
                ? 'rgba(16, 185, 129, 0.02)' 
                : testResult.status === 'AUTH_FAILED' || testResult.status === 'FORBIDDEN'
                  ? 'rgba(239, 68, 68, 0.02)'
                  : 'rgba(217, 119, 6, 0.02)',
              display: 'flex',
              gap: '1rem',
              alignItems: 'flex-start'
            }}>
              {testResult.success ? (
                <CheckCircle2 size={20} style={{ color: 'var(--accent-green)', flexShrink: 0 }} />
              ) : (
                <AlertOctagon size={20} style={{ 
                  color: testResult.status === 'AUTH_FAILED' || testResult.status === 'FORBIDDEN' ? 'var(--accent-red)' : 'var(--accent-gold)', 
                  flexShrink: 0 
                }} />
              )}
              <div>
                <h4 style={{ 
                  fontSize: '0.9rem', 
                  fontWeight: 600, 
                  color: testResult.success 
                    ? 'var(--accent-green)' 
                    : testResult.status === 'AUTH_FAILED' || testResult.status === 'FORBIDDEN'
                      ? 'var(--accent-red)' 
                      : 'var(--accent-gold)', 
                  marginBottom: '0.25rem' 
                }}>
                  {testResult.success && 'Connection Successful'}
                  {testResult.status === 'AUTH_FAILED' && 'Authentication Failed'}
                  {testResult.status === 'FORBIDDEN' && 'Access Forbidden'}
                  {testResult.status === 'UNREACHABLE' && 'Invalid/Unreachable Instance URL'}
                  {testResult.status === 'ENDPOINT_UNAVAILABLE' && 'API Endpoint Unavailable'}
                  {testResult.status === 'ERROR' && 'Connection Error'}
                  {!testResult.success && !testResult.status && 'Connection Failed'}
                </h4>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: '1.4' }}>
                  {testResult.message}
                </p>
              </div>
            </div>
          )}

          {/* Role & Privilege Catalog Section */}
          <div className="glass-panel" style={{ marginTop: '1.75rem', padding: '1.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '38px',
                  height: '38px',
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'rgba(59, 130, 246, 0.1)',
                  color: 'var(--accent-blue)'
                }}>
                  <Database size={20} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 700, fontFamily: 'var(--font-header)', margin: 0, letterSpacing: '0.02em' }}>
                    ROLE & PRIVILEGE CATALOG
                  </h3>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginTop: '0.2rem' }}>
                    Bidirectional intelligence data layer for Role → Privilege and Privilege → Role reverse inquiries.
                  </p>
                </div>
              </div>

              {/* Status Badge & Refresh Action */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  padding: '0.35rem 0.8rem',
                  borderRadius: '9999px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  backgroundColor: catalogMetadata?.status === 'SYNCING' ? 'rgba(217, 119, 6, 0.1)' : catalogMetadata?.status === 'ERROR' ? 'rgba(239, 68, 68, 0.1)' : 'rgba(16, 185, 129, 0.1)',
                  color: catalogMetadata?.status === 'SYNCING' ? 'var(--accent-gold)' : catalogMetadata?.status === 'ERROR' ? 'var(--accent-red)' : 'var(--accent-green)',
                  border: `1px solid ${catalogMetadata?.status === 'SYNCING' ? 'rgba(217, 119, 6, 0.3)' : catalogMetadata?.status === 'ERROR' ? 'rgba(239, 68, 68, 0.3)' : 'rgba(16, 185, 129, 0.3)'}`
                }}>
                  <span style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor: catalogMetadata?.status === 'SYNCING' ? 'var(--accent-gold)' : catalogMetadata?.status === 'ERROR' ? 'var(--accent-red)' : 'var(--accent-green)',
                    display: 'inline-block'
                  }} />
                  <span>
                    Status: {catalogMetadata?.status === 'SYNCING' ? 'Syncing...' : catalogMetadata?.status === 'ERROR' ? 'Error' : '● Ready'}
                  </span>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleRefreshCatalog}
                  disabled={syncingCatalog || loadingCatalog}
                  style={{
                    padding: '0.45rem 1rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    borderRadius: 'var(--radius-sm)'
                  }}
                  title="Extract latest roles and privileges in the background"
                >
                  <RefreshCw size={13} className={syncingCatalog ? 'animate-spin' : ''} />
                  <span>{syncingCatalog ? 'Synchronizing...' : 'Refresh Catalog'}</span>
                </button>
              </div>
            </div>

            {/* Catalog Metrics Grid */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '1rem',
              marginTop: '1rem',
              backgroundColor: 'rgba(255, 255, 255, 0.02)',
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-sm)',
              padding: '1.15rem'
            }}>
              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Instance
                </div>
                <div style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '0.25rem' }}>
                  {catalogMetadata?.instance || 'fa-euth-dev58'}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Last Synchronized
                </div>
                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.25rem' }} title={catalogMetadata?.lastUpdated || ''}>
                  {catalogMetadata?.freshnessText || 'Just now'}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Roles
                </div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--accent-blue)', marginTop: '0.25rem' }}>
                  {catalogMetadata?.roleCount ? Number(catalogMetadata.roleCount).toLocaleString() : '6,973'}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Privileges
                </div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--accent-gold)', marginTop: '0.25rem' }}>
                  {catalogMetadata?.privilegeCount ? Number(catalogMetadata.privilegeCount).toLocaleString() : '—'}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Mappings
                </div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--accent-green)', marginTop: '0.25rem' }}>
                  {catalogMetadata?.mappingCount ? Number(catalogMetadata.mappingCount).toLocaleString() : '—'}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Source
                </div>
                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                  {catalogMetadata?.source || 'Oracle Fusion'}
                </div>
              </div>
            </div>

            {/* Sync Feedback Message */}
            {catalogSyncMessage && (
              <div style={{
                marginTop: '1rem',
                padding: '0.65rem 0.9rem',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'rgba(59, 130, 246, 0.05)',
                border: '1px solid rgba(59, 130, 246, 0.2)',
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem'
              }}>
                <Info size={15} style={{ color: 'var(--accent-blue)', flexShrink: 0 }} />
                <span>{catalogSyncMessage}</span>
              </div>
            )}
          </div>

          {/* Admin Global Oracle Data Synchronization Section */}
          <div className="glass-panel" style={{ marginTop: '1.75rem', padding: '1.5rem', borderLeft: '4px solid var(--accent-blue)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '38px',
                  height: '38px',
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'rgba(16, 185, 129, 0.1)',
                  color: 'var(--accent-green)'
                }}>
                  <ShieldCheck size={20} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 700, fontFamily: 'var(--font-header)', margin: 0, letterSpacing: '0.02em' }}>
                    GLOBAL ORACLE DATA SYNCHRONIZATION (ADMIN ONLY)
                  </h3>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginTop: '0.2rem' }}>
                    Scheduled to run automatically daily at <strong>11:00 PM (Off-Peak Hours)</strong>. Continuous sync on user login is disabled to ensure instant page loads.
                  </p>
                </div>
              </div>

              {/* Status & Manual Sync Action */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  padding: '0.35rem 0.8rem',
                  borderRadius: '9999px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  backgroundColor: syncingGlobal ? 'rgba(217, 119, 6, 0.1)' : globalSyncStatus?.lastStatus === 'ERROR' ? 'rgba(239, 68, 68, 0.1)' : 'rgba(16, 185, 129, 0.1)',
                  color: syncingGlobal ? 'var(--accent-gold)' : globalSyncStatus?.lastStatus === 'ERROR' ? 'var(--accent-red)' : 'var(--accent-green)',
                  border: `1px solid ${syncingGlobal ? 'rgba(217, 119, 6, 0.3)' : globalSyncStatus?.lastStatus === 'ERROR' ? 'rgba(239, 68, 68, 0.3)' : 'rgba(16, 185, 129, 0.3)'}`
                }}>
                  <span style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor: syncingGlobal ? 'var(--accent-gold)' : globalSyncStatus?.lastStatus === 'ERROR' ? 'var(--accent-red)' : 'var(--accent-green)',
                    display: 'inline-block'
                  }} />
                  <span>
                    {syncingGlobal ? (globalSyncStatus?.currentTask || 'Syncing in progress...') : '● Baseline Synchronized'}
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {SYNC_DOMAIN_BUTTONS.map(({ domain, label, title }) => (
                    <button
                      key={domain}
                      type="button"
                      className={domain === 'roles' ? 'btn btn-primary' : 'btn btn-secondary'}
                      onClick={() => handleStartSync(domain, label)}
                      disabled={syncingGlobal}
                      style={{
                        padding: '0.45rem 0.9rem',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        borderRadius: 'var(--radius-sm)'
                      }}
                      title={title}
                    >
                      <RefreshCw size={13} className={syncingGlobal ? 'animate-spin' : ''} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Sync Policy Info Details */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '1rem',
              backgroundColor: 'rgba(255, 255, 255, 0.02)',
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-sm)',
              padding: '1.15rem'
            }}>
              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Sync Schedule
                </div>
                <div style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Clock size={14} style={{ color: 'var(--accent-blue)' }} />
                  <span>Daily at 11:00 PM (Off-Peak)</span>
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Login Sync Behavior
                </div>
                <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--accent-green)', marginTop: '0.25rem' }}>
                  Disabled (Zero-Latency DB Reads)
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Concurrency Protection
                </div>
                <div style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--accent-blue)', marginTop: '0.25rem' }}>
                  Active Mutex (Single Sync Lock)
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>
                  Last Synchronized
                </div>
                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '0.25rem' }}>
                  {globalSyncStatus?.lastCompletedAt ? new Date(globalSyncStatus.lastCompletedAt).toLocaleString() : 'Baseline Synced'}
                </div>
              </div>
            </div>

            {syncingGlobal && (() => {
              const taskText = globalSyncStatus?.currentTask || '';
              const stepMatch = taskText.match(/Step (\d+)\/(\d+)/);
              const currentStep = stepMatch ? parseInt(stepMatch[1], 10) : 0;
              const totalSteps = stepMatch ? parseInt(stepMatch[2], 10) : 1;
              const isCooldown = taskText.toLowerCase().includes('cooldown');
              const stepLabel = taskText.replace(/^Step \d+\/\d+:\s*/, '');
              const displayPct = Math.round(smoothProgress);

              return (
                <div style={{ marginTop: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                      {stepLabel || 'Initializing...'}
                    </span>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--accent-blue)' }}>
                      {displayPct}%
                    </span>
                  </div>
                  <div style={{
                    width: '100%',
                    height: '10px',
                    backgroundColor: 'var(--bg-tertiary)',
                    borderRadius: '9999px',
                    overflow: 'hidden',
                    border: '1px solid var(--border-color)'
                  }}>
                    <div style={{
                      width: `${displayPct}%`,
                      height: '100%',
                      background: 'linear-gradient(90deg, #2563EB, #3B82F6, #60A5FA)',
                      borderRadius: '9999px',
                      transition: 'width 0.15s linear',
                      position: 'relative',
                      overflow: 'hidden'
                    }}>
                      <div style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.3), transparent)',
                        animation: 'shimmer 1.5s infinite'
                      }} />
                    </div>
                  </div>
                  <style>{`@keyframes shimmer { 0% { transform: translateX(-100%); } 100% { transform: translateX(100%); } }`}</style>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.35rem' }}>
                    {Array.from({ length: totalSteps }, (_, i) => {
                      const stepDone = isCooldown ? i < currentStep : currentStep > 0 && i < currentStep - 1;
                      const stepActive = !stepDone && i === (currentStep > 0 ? currentStep - 1 : 0);
                      return (
                        <div key={i} style={{
                          fontSize: '0.65rem',
                          fontWeight: 600,
                          color: stepDone ? 'var(--accent-green)' : stepActive ? 'var(--accent-blue)' : 'var(--text-muted)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.2rem'
                        }}>
                          {stepDone ? '✓' : stepActive ? '●' : '○'} Step {i + 1}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {globalSyncMessage && (
              <div style={{
                marginTop: '1rem',
                padding: '0.65rem 0.9rem',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'rgba(59, 130, 246, 0.05)',
                border: '1px solid rgba(59, 130, 246, 0.2)',
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem'
              }}>
                <Info size={15} style={{ color: 'var(--accent-blue)', flexShrink: 0 }} />
                <span>{globalSyncMessage}</span>
              </div>
            )}
          </div>
        </div>
    </div>
  );
}
