/**
 * Account Settings panel (opened from the sidebar account menu).
 * Read-only view of the signed-in account, loaded live from GET /auth/status:
 * profile, role, sign-in method, environment, session timeout and accessible modules.
 * Passwords are changed through the existing admin reset-code flow (there is no
 * self-service change-password endpoint), so the panel explains that flow.
 */
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X, Mail, ShieldCheck, KeyRound, Clock, Server, LayoutGrid, LogOut, Loader2, AlertCircle } from 'lucide-react';

import { api } from '../services/api';

interface SessionStatus {
  email?: string;
  displayName?: string;
  role?: string;
  authProvider?: string;
  environmentMode?: string;
  sessionTimeoutMinutes?: number;
}

export interface AccountSettingsModalProps {
  open: boolean;
  onClose: () => void;
  email: string;
  displayName: string;
  initials: string;
  roleLabel: string;
  isAdmin: boolean;
  /** Labels of the modules this account can open (already permission-filtered). */
  modules: string[];
  onSignOut: () => void;
}

function providerLabel(p?: string) {
  const v = (p || '').toUpperCase();
  if (v.includes('ENTRA') || v.includes('AZURE') || v.includes('MICROSOFT')) return 'Microsoft Entra ID (SSO)';
  if (v.includes('LOCAL') || !v) return 'Email & password';
  return p as string;
}

function environmentLabel(m?: string) {
  const v = (m || '').toUpperCase();
  if (v === 'ORACLE_FUSION') return 'Oracle Fusion (live)';
  if (v === 'DEMO') return 'Demo data';
  return m || '—';
}

export default function AccountSettingsModal({
  open, onClose, email, displayName, initials, roleLabel, isAdmin, modules, onSignOut,
}: AccountSettingsModalProps) {
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError('');
    api.getSessionStatus()
      .then((res: any) => { if (alive) setStatus(res || null); })
      .catch((e: any) => { if (alive) setError(e?.message || 'Could not load session details.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const isSso = /ENTRA|AZURE|MICROSOFT/i.test(status?.authProvider || '');
  const name = status?.displayName || displayName;
  const mail = status?.email || email;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="acct-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
          <motion.div
            className="acct-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="acct-title"
            initial={{ opacity: 0, y: 28, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 18, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 340, damping: 30 }}
          >
            {/* Header */}
            <div className="acct-hero">
              <button type="button" className="acct-close" onClick={onClose} aria-label="Close account settings">
                <X size={18} />
              </button>
              <div className="acct-avatar">{initials}</div>
              <div className="acct-hero-text">
                <h2 id="acct-title">{name}</h2>
                <div className="acct-hero-mail">{mail}</div>
                <span className={`acct-role ${isAdmin ? 'is-admin' : ''}`}>{roleLabel}</span>
              </div>
            </div>

            <div className="acct-body">
              {error && (
                <div className="acct-alert" role="alert"><AlertCircle size={15} /> {error}</div>
              )}

              {/* Account details */}
              <section className="acct-section">
                <h3>Account</h3>
                <div className="acct-grid">
                  <div className="acct-item"><Mail size={16} /><div><small>Email</small><span>{mail}</span></div></div>
                  <div className="acct-item"><ShieldCheck size={16} /><div><small>Role</small><span>{roleLabel}</span></div></div>
                  <div className="acct-item"><KeyRound size={16} /><div><small>Sign-in method</small><span>{loading && !status ? <Loader2 size={13} className="animate-spin" /> : providerLabel(status?.authProvider)}</span></div></div>
                  <div className="acct-item"><Server size={16} /><div><small>Environment</small><span>{loading && !status ? <Loader2 size={13} className="animate-spin" /> : environmentLabel(status?.environmentMode)}</span></div></div>
                  <div className="acct-item"><Clock size={16} /><div><small>Auto sign-out after inactivity</small><span>{loading && !status ? <Loader2 size={13} className="animate-spin" /> : status?.sessionTimeoutMinutes ? `${status.sessionTimeoutMinutes} minutes` : '—'}</span></div></div>
                </div>
              </section>

              {/* Access */}
              <section className="acct-section">
                <h3><LayoutGrid size={14} /> Modules you can access <em>{modules.length}</em></h3>
                <div className="acct-chips">
                  {modules.length ? modules.map((m) => <span key={m} className="acct-chip">{m}</span>) : <span className="acct-muted">No modules assigned.</span>}
                </div>
              </section>

              {/* Password */}
              <section className="acct-section">
                <h3>Password</h3>
                {isSso ? (
                  <p className="acct-note">Your password is managed by Microsoft Entra ID. Change it through your organisation&apos;s Microsoft account settings.</p>
                ) : (
                  <p className="acct-note">
                    To change your password, ask your Site Administrator for a <b>reset code</b>. Then sign out and choose
                    <b> Reset Password</b> on the sign-in screen to set a new one.
                  </p>
                )}
              </section>
            </div>

            <div className="acct-foot">
              <button type="button" className="acct-btn acct-btn-ghost" onClick={onClose}>Close</button>
              <button type="button" className="acct-btn acct-btn-danger" onClick={onSignOut}>
                <LogOut size={15} /> Sign out
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
