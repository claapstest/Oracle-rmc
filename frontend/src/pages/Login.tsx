import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, Lock, Mail, AlertCircle, ArrowLeft, Key, Check, X, Eye, EyeOff, Shield, Users, FileText, ShieldAlert, Clock, ArrowRight } from 'lucide-react';
import { api } from '../services/api';
import { AuthPage } from '../components/ui/auth-page';
import { normalizeEmail, validateLoginInputs, mapLoginError, isActiveSessionError, type LoginFieldErrors } from '../utils/loginValidation';

interface LoginProps {
  onLoginSuccess: (
    username: string,
    token: string,
    envMode?: 'DEMO' | 'ORACLE_FUSION',
    auth?: { role?: string; permissions?: string[]; isAdmin?: boolean; sessionTimeoutMinutes?: number }
  ) => void;
  sessionExpiredNotice?: string;
}

export default function Login({ onLoginSuccess, sessionExpiredNotice }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pendingPassword, setPendingPassword] = useState('');
  const [overridePassword, setOverridePassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // The landing curtain is skipped when the form has to be shown straight away: a session that
  // expired, or a Microsoft Entra redirect whose ?code=/?error= must reach the handler below.
  const skipIntro = Boolean(sessionExpiredNotice) || (() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.has('code') || params.has('error');
    } catch (_) {
      return false;
    }
  })();

  // VYR-016: Deployment-level authentication provider selection
  const [authProvider, setAuthProvider] = useState<'LOCAL' | 'ENTRA'>('LOCAL');
  const [entraEnabled, setEntraEnabled] = useState(false);
  const [entraLoading, setEntraLoading] = useState(false);
  const entraCallbackHandled = useRef(false);

  useEffect(() => {
    let cancelled = false;
    api.getAuthConfig()
      .then((res: any) => {
        if (!cancelled) {
          setEntraEnabled(Boolean(res?.entraEnabled));
          if (res?.provider === 'ENTRA' || res?.provider === 'LOCAL') {
            setAuthProvider(res.provider);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEntraEnabled(false);
          setAuthProvider('LOCAL');
        }
      });
    return () => { cancelled = true; };
  }, []);

  // Handles the IdP redirect once. The code/state are exchanged server-side.
  useEffect(() => {
    if (entraCallbackHandled.current) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const oauthError = params.get('error');
    if (!code && !oauthError) return;

    entraCallbackHandled.current = true;

    // Strip IdP params so a refresh cannot replay the callback.
    const url = new URL(window.location.href);
    ['code', 'state', 'session_state', 'error', 'error_description'].forEach((key) => url.searchParams.delete(key));
    window.history.replaceState({}, '', url.toString());

    if (oauthError) {
      setError(oauthError === 'access_denied'
        ? 'Microsoft sign-in was cancelled. Please try again.'
        : 'Microsoft sign-in could not be completed. Please try again.');
      return;
    }

    if (!code || !state) {
      setError('Microsoft sign-in could not be completed. Please try again.');
      return;
    }

    setLoading(true);
    api.completeEntraLogin({ code, state })
      .then((res: any) => {
        if (res?.success && res.token) {
          onLoginSuccess(res.email, res.token, res.environmentMode, {
            role: res.role,
            permissions: res.permissions,
            isAdmin: res.isAdmin,
            sessionTimeoutMinutes: res.sessionTimeoutMinutes
          });
        } else {
          setError(mapLoginError(res));
        }
      })
      .catch((err: any) => setError(mapLoginError(err)))
      .finally(() => setLoading(false));
  }, [onLoginSuccess]);

  const handleEntraLogin = async () => {
    if (entraLoading || loading) return;
    setError('');
    setEntraLoading(true);
    try {
      const res = await api.startEntraLogin();
      if (res?.authorizationUrl) {
        window.location.assign(res.authorizationUrl);
        return;
      }
      setError('Microsoft sign-in could not be started. Please try again.');
    } catch (err: any) {
      setError(mapLoginError(err));
    } finally {
      setEntraLoading(false);
    }
  };

  // View control: 'LOGIN', 'RESET_PASSWORD', or 'ACTIVE_SESSION'
  const [view, setView] = useState<'LOGIN' | 'RESET_PASSWORD' | 'ACTIVE_SESSION'>('LOGIN');

  // Reset Password form fields
  const [resetEmail, setResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Password criteria checks
  const criteria = {
    length: newPassword.length >= 8,
    upper: /[A-Z]/.test(newPassword),
    lower: /[a-z]/.test(newPassword),
    number: /[0-9]/.test(newPassword),
    special: /[!@#$%^&*(),.?":{}|<>]/.test(newPassword)
  };

  const handleBackToLogin = () => {
    setView('LOGIN');
    setPassword('');
    setPendingPassword('');
    setOverridePassword('');
    setError('');
    setFieldErrors({});
    setSuccessMsg('');
  };

  const handleForceLogin = async () => {
    const pw = pendingPassword || overridePassword;
    if (loading || !email || !pw) return;
    setLoading(true);
    setError('');
    try {
      const cleanEmail = normalizeEmail(email);
      const res = await api.login({ email: cleanEmail, password: pw, force: true });
      const token = res.token || res.accessToken;
      if (res.success && token) {
        onLoginSuccess(res.email, token, res.environmentMode, {
          role: res.role,
          permissions: res.permissions,
          isAdmin: res.isAdmin,
          sessionTimeoutMinutes: res.sessionTimeoutMinutes
        });
      } else {
        setError(mapLoginError(res));
        setView('LOGIN');
      }
    } catch (err: any) {
      setError(mapLoginError(err));
      setView('LOGIN');
    } finally {
      setLoading(false);
      setPendingPassword('');
      setOverridePassword('');
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // AC9 — never stack concurrent login requests
    if (loading) return;
    setError('');
    setSuccessMsg('');

    // AC2/AC3/AC4 — client-side validation first; no API call when invalid
    const errs = validateLoginInputs(email, password);
    setFieldErrors(errs);
    if (errs.email || errs.password) return;

    // AC2 — trim + case-insensitive; AC8 — admin@admin.com stays on this local flow
    const cleanEmail = normalizeEmail(email);

    setLoading(true);
    try {
      // ponytail: Entra ID seam — Phase 2 routes non-admin users to Microsoft
      // Entra ID here; admin@admin.com must always stay on this local VEYRA flow.
      // AC5 — local VEYRA auth only; frontend never touches the database directly.
      const res = await api.login({ email: cleanEmail, password });
      const token = res.token || res.accessToken;
      if (res.success && token) {
        onLoginSuccess(res.email, token, res.environmentMode, {
          role: res.role,
          permissions: res.permissions,
          isAdmin: res.isAdmin,
          sessionTimeoutMinutes: res.sessionTimeoutMinutes
        });
      } else if (isActiveSessionError(res)) {
        // Backend returned active session conflict in 200 payload wrapper
        setPendingPassword(password);
        setView('ACTIVE_SESSION');
        setPassword('');
        setError('');
      } else {
        // AC6/AC7/AC10 — mapped, never raw backend text
        setError(mapLoginError(res));
      }
    } catch (err: any) {
      if (isActiveSessionError(err)) {
        // HTTP 409 Conflict: Active Session Exists
        // Show dedicated screen and offer to terminate existing session
        setPendingPassword(password);
        setView('ACTIVE_SESSION');
        setPassword('');
        setError('');
        return;
      }
      setError(mapLoginError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');

    const cleanEmail = resetEmail.trim().toLowerCase();
    if (!cleanEmail || !resetCode || !newPassword || !confirmPassword) {
      setError('Please fill in all security fields.');
      return;
    }

    const emailRegex = /^[a-zA-Z]+\.[a-zA-Z]+@claaps\.com$/i;
    if (!emailRegex.test(cleanEmail)) {
      setError('Invalid company email format.');
      return;
    }

    // Password criteria check
    const allCriteriaMet = Object.values(criteria).every(Boolean);
    if (!allCriteriaMet) {
      setError('Password does not meet the safety requirements listed below.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.resetPassword({
        email: cleanEmail,
        resetCode: resetCode.trim(),
        newPassword
      });
      if (res.success) {
        setSuccessMsg(res.message || 'Password reset successful. You can now sign in.');
        setView('LOGIN');
        // Clear fields
        setEmail(cleanEmail);
        setPassword('');
        setResetEmail('');
        setResetCode('');
        setNewPassword('');
        setConfirmPassword('');
      } else {
        setError(mapLoginError(res.message || 'Failed to reset password.'));
      }
    } catch (err: any) {
      setError(mapLoginError(err?.message || ''));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthPage
      className="veyra-login-page"
      skipIntro={skipIntro}
      intro={(enter) => (
        <div className="veyra-intro">
          <span className="veyra-intro-badge">
            <ShieldCheck size={13} />
            Oracle Fusion Security &amp; Risk
          </span>
          <h1 className="veyra-intro-title">
            Audit Intelligence
            <br />
            <span className="veyra-intro-grad">for Oracle Fusion.</span>
          </h1>
          <p className="veyra-intro-sub">
            Every identity, role, privilege and audit event in one place &mdash; answered in plain
            language, with the evidence attached.
          </p>
          {/* Deliberately not live tenant counts: this screen is reachable without
              authenticating, so real identity/role figures would disclose the
              customer's security posture to anyone who loads it. */}
          <ul className="veyra-intro-points">
            <li><Shield size={15} /> Role &amp; privilege intelligence</li>
            <li><ShieldAlert size={15} /> Segregation-of-duties controls</li>
            <li><FileText size={15} /> Evidence-ready audit trail</li>
          </ul>
          <button type="button" className="veyra-intro-cta" onClick={enter}>
            Enter the platform
            <ArrowRight size={17} />
          </button>
          <span className="veyra-intro-hint">click anywhere, or press Enter</span>
        </div>
      )}
      logo={
        <span className="veyra-login-logo">
          <img src="/logo.png" alt="" draggable={false} />
          <span>CLAAPS VEYRA</span>
        </span>
      }
      brandContent={
        <div className="veyra-login-brand-copy">
          <div>
            <div className="veyra-login-brand-title">Audit Intelligence Platform</div>
            <div className="veyra-login-brand-sub">Trusted data. Deeper insights. Stronger audits.</div>
          </div>
          <div className="veyra-login-brand-features">
            <div><Shield size={17} /> <span>Role &amp; Privilege Intelligence</span></div>
            <div><Users size={17} /> <span>SoD &amp; Access Controls</span></div>
            <div><FileText size={17} /> <span>Audit-Ready Evidence Trail</span></div>
          </div>
          <blockquote className="veyra-login-brand-quote">
            &ldquo;From Access to Insight &mdash; Powered for Audit.&rdquo;
          </blockquote>
        </div>
      }
    >
      <style>{`
        .veyra-field-error {
          color: #dc2626;
          font-size: 0.78rem;
          margin-top: 0.35rem;
        }
        .veyra-input-invalid {
          border-color: #dc2626 !important;
        }
      `}</style>
        <div className="veyra-login-card animate-fade-in">
          {view !== 'ACTIVE_SESSION' && (
            <div style={{ marginBottom: '1.5rem' }}>
              <h1 style={{ fontSize: '1.4rem', fontWeight: 800, margin: 0, color: '#0a2540' }}>
                {view === 'LOGIN' ? 'Sign in' : 'Reset Password'}
              </h1>
              <p style={{ color: '#64748b', fontSize: '0.88rem', margin: '0.3rem 0 0' }}>
                {view === 'LOGIN' ? 'to continue to CLAAPS VEYRA' : 'Enter your reset code to choose a new password'}
              </p>
            </div>
          )}

          {sessionExpiredNotice && !error && view !== 'ACTIVE_SESSION' && (
            <div role="status" style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              backgroundColor: '#FFF7ED',
              border: '1px solid #FED7AA',
              borderRadius: '8px',
              padding: '0.7rem 0.9rem',
              color: '#C2410C',
              fontSize: '0.85rem',
              marginBottom: '1.25rem',
              fontWeight: 500
            }}>
              <Clock size={16} style={{ flexShrink: 0 }} />
              <span>{sessionExpiredNotice}</span>
            </div>
          )}

          {error && view !== 'ACTIVE_SESSION' && (
            <div role="alert" style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              backgroundColor: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: '8px',
              padding: '0.7rem 0.9rem',
              color: '#b91c1c',
              fontSize: '0.85rem',
              marginBottom: '1.25rem'
            }}>
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}

          {successMsg && view !== 'ACTIVE_SESSION' && (
            <div role="status" style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              backgroundColor: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              borderRadius: '8px',
              padding: '0.7rem 0.9rem',
              color: '#047857',
              fontSize: '0.85rem',
              marginBottom: '1.25rem'
            }}>
              <ShieldCheck size={16} style={{ flexShrink: 0 }} />
              <span>{successMsg}</span>
            </div>
          )}

          {view === 'ACTIVE_SESSION' ? (
            <div className="veyra-active-session-wrap" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {/* Header badge & icon */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                <div style={{
                  width: '46px',
                  height: '46px',
                  borderRadius: '12px',
                  backgroundColor: '#fef3c7',
                  border: '1px solid #fde68a',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#d97706',
                  flexShrink: 0
                }}>
                  <ShieldAlert size={26} />
                </div>
                <div>
                  <h1 style={{ fontSize: '1.35rem', fontWeight: 800, margin: 0, color: '#0a2540' }}>
                    Active Session Detected
                  </h1>
                  <span style={{ fontSize: '0.78rem', color: '#b45309', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Security Policy Notice
                  </span>
                </div>
              </div>

              {/* Informational card */}
              <div style={{
                backgroundColor: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '8px',
                padding: '1.1rem',
                fontSize: '0.875rem',
                color: '#334155',
                lineHeight: 1.55
              }}>
                <p style={{ margin: '0 0 0.65rem 0', fontWeight: 600, color: '#0f172a' }}>
                  You already have an active session in VEYRA from another device or browser.
                </p>
                <p style={{ margin: 0, color: '#64748b', fontSize: '0.825rem' }}>
                  Please continue using your existing session or return to the login page.
                </p>
                {email && (
                  <div style={{
                    marginTop: '0.85rem',
                    paddingTop: '0.75rem',
                    borderTop: '1px solid #e2e8f0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    fontSize: '0.8rem',
                    color: '#475569'
                  }}>
                    <Mail size={14} style={{ color: '#94a3b8', flexShrink: 0 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      Account: <strong>{normalizeEmail(email)}</strong>
                    </span>
                  </div>
                )}
              </div>

              {/* Reassurance note */}
              <div style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.6rem',
                padding: '0.75rem 0.9rem',
                backgroundColor: 'rgba(59, 130, 246, 0.05)',
                border: '1px solid rgba(59, 130, 246, 0.18)',
                borderRadius: '8px',
                fontSize: '0.78rem',
                color: '#1e40af',
                lineHeight: 1.45
              }}>
                <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: '0.15rem', color: '#2563eb' }} />
                <span>
                  Your existing session remains valid and untouched. No session tokens were issued to this browser.
                </span>
              </div>

              {/* Actions: Terminate session or return */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '0.5rem' }}>
                {!pendingPassword && (
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', color: '#475569', marginBottom: '0.35rem', fontWeight: 600 }}>
                      Enter Password to Confirm & Terminate
                    </label>
                    <input
                      type="password"
                      className="form-input"
                      placeholder="Enter your password"
                      value={overridePassword}
                      onChange={(e) => setOverridePassword(e.target.value)}
                      style={{ width: '100%', boxSizing: 'border-box' }}
                    />
                  </div>
                )}

                <button
                  type="button"
                  id="veyra-terminate-session-btn"
                  onClick={handleForceLogin}
                  disabled={loading || (!pendingPassword && !overridePassword)}
                  style={{
                    width: '100%',
                    padding: '0.75rem',
                    background: '#dc2626',
                    border: '1px solid #b91c1c',
                    color: '#ffffff',
                    borderRadius: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.5rem',
                    fontWeight: 600,
                    fontSize: '0.9rem',
                    cursor: (loading || (!pendingPassword && !overridePassword)) ? 'not-allowed' : 'pointer',
                    opacity: (loading || (!pendingPassword && !overridePassword)) ? 0.7 : 1
                  }}
                >
                  <ShieldAlert size={16} />
                  <span>{loading ? 'Terminating & Signing In...' : 'Terminate Previous Session & Sign In'}</span>
                </button>

                <button
                  type="button"
                  id="veyra-back-to-login-btn"
                  onClick={handleBackToLogin}
                  style={{
                    width: '100%',
                    padding: '0.65rem',
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    color: '#475569',
                    borderRadius: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.5rem',
                    fontWeight: 600,
                    fontSize: '0.85rem',
                    cursor: 'pointer'
                  }}
                >
                  <ArrowLeft size={16} />
                  <span>Return to Sign In</span>
                </button>
              </div>
            </div>
          ) : view === 'LOGIN' ? (
            <form onSubmit={handleLoginSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
              <div>
                <label htmlFor="veyra-email" style={{ display: 'block', fontSize: '0.78rem', color: '#475569', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Email
                </label>
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: '0.85rem', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }}>
                    <Mail size={17} />
                  </span>
                  <input
                    id="veyra-email"
                    type="email"
                    name="username"
                    className={`form-input${fieldErrors.email ? ' veyra-input-invalid' : ''}`}
                    style={{ paddingLeft: '2.5rem', width: '100%', boxSizing: 'border-box' }}
                    placeholder="someone@company.com"
                    value={email}
                    onChange={(e) => { setEmail(e.target.value); setFieldErrors(prev => ({ ...prev, email: undefined })); }}
                    disabled={loading}
                    autoComplete="username"
                    aria-invalid={!!fieldErrors.email}
                    aria-describedby={fieldErrors.email ? 'veyra-email-error' : undefined}
                  />
                </div>
                {fieldErrors.email && <div id="veyra-email-error" role="alert" className="veyra-field-error">{fieldErrors.email}</div>}
              </div>

              <div>
                <label htmlFor="veyra-password" style={{ display: 'block', fontSize: '0.78rem', color: '#475569', marginBottom: '0.4rem', fontWeight: 600 }}>
                  Password
                </label>
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: '0.85rem', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }}>
                    <Lock size={17} />
                  </span>
                  <input
                    id="veyra-password"
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    className={`form-input${fieldErrors.password ? ' veyra-input-invalid' : ''}`}
                    style={{ paddingLeft: '2.5rem', paddingRight: '2.5rem', width: '100%', boxSizing: 'border-box' }}
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setFieldErrors(prev => ({ ...prev, password: undefined })); }}
                    disabled={loading}
                    autoComplete="current-password"
                    aria-invalid={!!fieldErrors.password}
                    aria-describedby={fieldErrors.password ? 'veyra-password-error' : undefined}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(prev => !prev)}
                    disabled={loading}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                    style={{ position: 'absolute', right: '0.7rem', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', padding: '0.15rem', display: 'flex' }}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
                {fieldErrors.password && <div id="veyra-password-error" role="alert" className="veyra-field-error">{fieldErrors.password}</div>}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', fontSize: '0.8rem' }}>
                <button
                  type="button"
                  onClick={() => setView('RESET_PASSWORD')}
                  style={{ background: 'none', border: 'none', color: '#1d4ed8', cursor: 'pointer', outline: 'none', fontSize: '0.8rem', fontWeight: 600, padding: 0 }}
                >
                  Can&apos;t access your account?
                </button>
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: '100%', padding: '0.7rem', background: '#1d4ed8', borderColor: '#1d4ed8' }}
                disabled={loading}
                aria-busy={loading}
              >
                {loading ? 'Signing in…' : 'Sign In'}
              </button>

              {entraEnabled && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', margin: '0.25rem 0', color: '#94a3b8' }}>
                    <div style={{ flex: 1, height: '1px', background: '#e2e8f0' }} />
                    <span style={{ padding: '0 0.75rem', fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>OR</span>
                    <div style={{ flex: 1, height: '1px', background: '#e2e8f0' }} />
                  </div>

                  <button
                    type="button"
                    id="veyra-entra-login-btn"
                    onClick={handleEntraLogin}
                    disabled={entraLoading || loading}
                    style={{
                      width: '100%',
                      padding: '0.65rem',
                      background: '#ffffff',
                      border: '1px solid #cbd5e1',
                      borderRadius: '6px',
                      color: '#0f172a',
                      fontWeight: 600,
                      fontSize: '0.85rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.6rem',
                      cursor: (entraLoading || loading) ? 'not-allowed' : 'pointer',
                      boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
                    }}
                  >
                    <svg width="18" height="18" viewBox="0 0 21 21" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <rect x="1" y="1" width="9" height="9" fill="#F25022"/>
                      <rect x="11" y="1" width="9" height="9" fill="#7FBA00"/>
                      <rect x="1" y="11" width="9" height="9" fill="#00A4EF"/>
                      <rect x="11" y="11" width="9" height="9" fill="#FFB900"/>
                    </svg>
                    <span>{entraLoading ? 'Connecting to Microsoft…' : 'Sign in with Microsoft Entra'}</span>
                  </button>
                </>
              )}

              <div style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: 1.5, borderTop: '1px solid #e2e8f0', paddingTop: '1rem' }}>
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'flex-start' }}>
                  <ShieldCheck size={14} style={{ flexShrink: 0, marginTop: '0.15rem', color: '#1d4ed8' }} />
                  <span>
                    {entraEnabled
                      ? 'Single Sign-On is managed by Microsoft Entra ID. Site Admin (admin@admin.com) can sign in using local credentials above.'
                      : 'Your organization\'s security policies apply. Site Admin (admin@admin.com) always signs in here.'}
                  </span>
                </div>
              </div>
            </form>
          ) : (
            <form onSubmit={handleResetSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setView('LOGIN')}
                  style={{ background: 'none', border: 'none', color: '#475569', cursor: 'pointer', padding: 0 }}
                >
                  <ArrowLeft size={16} />
                </button>
                <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Back to Sign In</span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#475569', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Corporate Email
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="name.surname@claaps.com"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  disabled={loading}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#475569', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Reset Code
                </label>
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: '1rem', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }}>
                    <Key size={16} />
                  </span>
                  <input
                    type="text"
                    className="form-input"
                    style={{ paddingLeft: '2.5rem' }}
                    placeholder="Enter 8-digit alphanumeric code"
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value)}
                    disabled={loading}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#475569', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  New Password
                </label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="Choose a strong password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={loading}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#475569', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Confirm Password
                </label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="Confirm your new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={loading}
                />
              </div>

              <div style={{
                backgroundColor: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '8px',
                padding: '0.75rem 1rem',
                fontSize: '0.75rem',
                color: '#475569',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.35rem'
              }}>
                <span style={{ fontWeight: 600, marginBottom: '0.25rem' }}>Secure Password Requirements:</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  {criteria.length ? <Check size={12} style={{ color: '#059669' }} /> : <X size={12} style={{ color: '#dc2626' }} />}
                  <span>At least 8 characters long</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  {criteria.upper && criteria.lower ? <Check size={12} style={{ color: '#059669' }} /> : <X size={12} style={{ color: '#dc2626' }} />}
                  <span>Contains uppercase & lowercase letters</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  {criteria.number ? <Check size={12} style={{ color: '#059669' }} /> : <X size={12} style={{ color: '#dc2626' }} />}
                  <span>Contains at least one number</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  {criteria.special ? <Check size={12} style={{ color: '#059669' }} /> : <X size={12} style={{ color: '#dc2626' }} />}
                  <span>Contains at least one special character</span>
                </div>
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: '100%', padding: '0.75rem', marginTop: '0.5rem' }}
                disabled={loading}
              >
                {loading ? 'Changing Password...' : 'Save & Update Password'}
              </button>
            </form>
          )}
        </div>
    </AuthPage>
  );
}
