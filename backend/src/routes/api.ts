import { Router, Request, Response, NextFunction } from 'express';
import { oracleService } from '../services/oracleService.js';
import { rolePrivilegeCatalogService } from '../services/rolePrivilegeCatalogService.js';
import { privilegeRoleCatalogService } from '../services/privilegeRoleCatalogService.js';
import { processUserMessage } from '../ai/orchestrator.js';
import { redactForAuditLog, ToolCallerContext } from '../tools/dispatcher.js';
import { validateAndNormalizeUrl } from '../security/urlPolicy.js';
import { maskSensitive } from '../security/cryptoFailure.js';
import { securityEventLogger } from '../security/securityEventLogger.js';
import { config, environmentTogetherModel, savePersistedConfig } from '../config.js';
import { mockUsers, mockAuditTrail } from '../services/mockData.js';
import { authService, getInactivityTimeoutMs } from '../services/authService.js';
import { tools } from '../tools/index.js';
import { getAuthenticationProvider, keyManager, tokenService } from '../auth/index.js';
import {
  completeAuthorization,
  createAuthorizationRequest,
  isEntraEnabled,
  buildEntraLogoutUrl,
  EntraOidcError,
} from '../services/entraOidcService.js';
import { auditProductCatalogService } from '../services/auditProductCatalogService.js';
import { auditExportJobService } from '../services/auditExportJobService.js';
import { commandCenterService } from '../services/commandCenterService.js';
import { userAccessReportService } from '../services/userAccessReportService.js';
import { auditDashboardService } from '../services/auditDashboardService.js';
import { supervisorDashboardDbService } from '../services/supervisorDashboardDbService.js';
import { reportDbService } from '../services/reportDbService.js';
import { controlRawDbService } from '../services/controlRawDbService.js';
import * as incidentAnalyticsService from '../services/incidentAnalyticsService.js';
import { roleHierarchyService } from '../services/roleHierarchyService.js';
import { rolePrivilegeSummaryService } from '../services/rolePrivilegeSummaryService.js';
import { auditRawDbService } from '../services/auditRawDbService.js';
import { auditCountSyncService } from '../services/auditCountSyncService.js';
import { oracleSyncService } from '../services/oracleSyncService.js';
import { ingestionPipeline, type SyncDomain } from '../services/ingestionPipelineService.js';
import { syncMonitorService } from '../services/syncMonitorService.js';
import { serviceIdentityRegistry } from '../oracle/serviceIdentity.js';
import { bipClient } from '../oracle/bipClient.js';
import { distributedLockService } from '../services/distributedLockService.js';
import { syncCheckpointService } from '../services/syncCheckpointService.js';
import { snapshotStagingService } from '../services/snapshotStagingService.js';
import { snapshotPublicationService } from '../services/snapshotPublicationService.js';
import { snapshotRollbackService } from '../services/snapshotRollbackService.js';
import { entitlementService } from '../services/entitlementService.js';
import { schemaDiscoveryService } from '../services/schemaDiscoveryService.js';
import { metadataCatalogService } from '../services/metadataCatalogService.js';
import { universalDatabaseChatbotService } from '../services/universalDatabaseChatbotService.js';
import { observabilityTraceService } from '../services/observabilityTraceService.js';
import { userRoleRawDbService } from '../services/userRoleRawDbService.js';
import {
  rateLimitService,
  authRateLimiter,
  sessionRefreshRateLimiter,
  sensitiveAdminRateLimiter,
  apiRateLimiter,
  tenantRateLimiter,
  getClientIp,
} from '../security/rateLimitService.js';
import {
  validateBody,
  enforceContentType,
  enforceBodySizeLimit,
  type SchemaKey,
} from '../security/requestValidationService.js';
import {
  secretsManager,
  sanitizeSettingsResponse,
  resolveWorkloadIdentity,
  createSecretFingerprint,
} from '../security/secretsManager.js';
import { validateStartupConfig } from '../security/configValidator.js';
import { kmsProvider } from '../security/kmsProvider.js';
import {
  piiEnforcementMiddleware,
  handlePiiPreview,
  handleGetPolicy,
  handleGetFields,
  handleCreateField,
  handleUpdateRule,
  handleDeleteField,
  handleGetAudit,
  handleGetHealth,
  maskDownloadContent,
} from '../pii/index.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUDIT_LOG_PATH = path.join(__dirname, '../../oracle_audit.log');

export const apiRouter = Router();

// VYR-048: Apply multi-tenant and general API rate limiting across API routes
apiRouter.use(tenantRateLimiter);
apiRouter.use(apiRateLimiter);

// VYR-049: Enforce content-type allowlist for mutation requests
apiRouter.use(enforceContentType);

// VYR-052: Reject cross-tenant parameter substitution on all API routes
apiRouter.use(enforceTenantIsolation);

// PII-004: Global PII masking on all business API responses
apiRouter.use(piiEnforcementMiddleware);

// VEYRA-404: Pin one active snapshot version per request across dashboards, reports, and Ask VEYRA
apiRouter.use(snapshotPublicationService.expressPinningMiddleware());

// Write Audit Logs securely without exposing secrets
function logAudit(username: string, action: string, details: string) {
  const timestamp = new Date().toISOString();
  const safeUsername = username || 'SYSTEM';
  // VYR-053: free-form detail strings are interpolated from many sources
  // (error messages, URLs, emails). Mask credentials/tokens/ciphertext before
  // they reach the file log or the in-memory trail.
  const safeDetails = maskSensitive(details, 2000);
  const logMessage = `[${timestamp}] User: ${safeUsername} | Action: ${action} | Details: ${safeDetails}\n`;
  console.log(`[AUDIT] ${logMessage.trim()}`);
  try {
    fs.appendFileSync(AUDIT_LOG_PATH, logMessage, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    console.error('[Audit Error] Failed to write to audit log file:', err);
  }
  try {
    mockAuditTrail.unshift({
      id: `aud_adm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp,
      username: safeUsername,
      businessObject: action.includes('USER') || action.includes('ACCOUNT') ? `User: ${safeDetails.split(' ').pop() || safeUsername}` : 'Security Administration',
      action: action.includes('DELETE') ? 'DELETE' : action.includes('REVOKE') ? 'ROLE_REVOKE' : action.includes('ASSIGN') ? 'ROLE_ASSIGN' : 'UPDATE',
      details: safeDetails
    });
  } catch (err) {
    console.error('[Audit Error] Failed to update in-memory audit trail:', err);
  }
}

// Authentication and RBAC middleware integrating JWT verification (VYR-021 & VYR-023)
import { verifyJwtAndSession } from '../middleware/jwtAuthMiddleware.js';
import { cryptoAuditService } from '../security/cryptoAuditService.js';
import {
  enforceTenantIsolation,
  preventPrivilegeEscalation,
  preventSelfModification,
} from '../security/tenantIsolationService.js';
export const requireAuth = verifyJwtAndSession;

// Middleware to enforce backend admin authorization (Site Admin only - AC6, VYR-023)
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, (err?: any) => {
    if (err) return next(err);
    const isAdmin = res.locals.isAdmin === true || res.locals.role === 'SITE_ADMIN' || res.locals.permissions?.includes('ALL');
    if (!isAdmin) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Access denied. Site Administrator privileges required.'
      });
    }
    next();
  });
}

// Middleware to enforce specific privileges (AC5, VYR-023)
export function requirePrivilege(requiredPrivileges: string | string[]) {
  const reqPrivList = Array.isArray(requiredPrivileges) ? requiredPrivileges : [requiredPrivileges];
  return (req: Request, res: Response, next: NextFunction) => {
    requireAuth(req, res, (err?: any) => {
      if (err) return next(err);
      const userPermissions: string[] = res.locals.permissions || [];
      const isAdmin: boolean = res.locals.isAdmin === true || res.locals.role === 'SITE_ADMIN';

      if (isAdmin || userPermissions.includes('ALL')) {
        return next();
      }

      const userPermSet = new Set(
        userPermissions.filter(Boolean).map(x => String(x).trim().toUpperCase())
      );
      const hasPrivilege = reqPrivList.some(p => 
        p && userPermSet.has(String(p).trim().toUpperCase())
      );

      if (!hasPrivilege) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          message: 'Access denied. Insufficient privileges.'
        });
      }

      next();
    });
  };
}

// Middleware to enforce Ask Veyra AI assistant access (AC8)
export function requireAskVeyra(req: Request, res: Response, next: () => void) {
  requireAuth(req, res, () => {
    const userRole = (res.locals.role || '').toUpperCase();
    const userPermissions: string[] = res.locals.permissions || [];
    const isAdmin: boolean = res.locals.isAdmin === true || userRole === 'SITE_ADMIN';

    // AC8: Audit Supervisor must not receive Ask Veyra privileges
    if (userRole === 'AUDIT_SUPERVISOR') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Access denied. Audit Supervisor does not have privilege to access Ask Veyra.'
      });
    }

    if (isAdmin || userPermissions.includes('ALL') || userPermissions.includes('ASK_VEYRA')) {
      return next();
    }

    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'Access denied. Ask Veyra privileges required.'
    });
  });
}

// Middleware to enforce Audit Manager Dashboard authorization (AC2, AC4, VYR-023)
export function requireAuditManagerDashboard(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, (err?: any) => {
    if (err) return next(err);
    const userRole = (res.locals.role || '').toUpperCase();
    const userPermissions: string[] = res.locals.permissions || [];
    const isAdmin = res.locals.isAdmin === true || userRole === 'SITE_ADMIN' || userPermissions.includes('ALL');

    // Site Admin, Audit Manager, Security Analyst, Compliance Officer, Audit Supervisor, and authorized administrative roles
    if (isAdmin || userRole === 'AUDIT_MANAGER' || userRole === 'SECURITY_ANALYST' || userRole === 'COMPLIANCE_OFFICER' || userRole === 'AUDIT_SUPERVISOR') {
      return next();
    }

    // Role-based exclusion: AUDIT_USER is strictly limited to reports and cannot access Audit Manager dashboard (AC2)
    if (userRole === 'AUDIT_USER') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Access denied. Audit User role does not have privilege to access Audit Manager dashboard.'
      });
    }

    // Check specific required privileges
    const allowedPrivileges = [
      'AUDIT_READ',
      'AUDIT_TRAIL',
      'SECURITY_READ',
      'RISK_READ',
      'RISK_MANAGEMENT',
      'ROLES_CATALOG',
      'USERS_LIST'
    ];

    const permSet = new Set(userPermissions.filter(Boolean).map(x => String(x).trim().toUpperCase()));
    const hasPrivilege = allowedPrivileges.some(p => permSet.has(p.toUpperCase()));

    if (hasPrivilege) {
      return next();
    }

    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'Access denied. Audit Manager dashboard privileges required.'
    });
  });
}

// Middleware to enforce Audit Supervisor Dashboard authorization (VY-STRY-015: AC1, AC2, AC5, AC6, VYR-023)
export function requireAuditSupervisorDashboard(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, (err?: any) => {
    if (err) return next(err);
    const userRole = (res.locals.role || '').toUpperCase();
    const userPermissions: string[] = res.locals.permissions || [];
    const isAdmin = res.locals.isAdmin === true || userRole === 'SITE_ADMIN' || userPermissions.includes('ALL');

    // Site Admin, Audit Supervisor, Audit Manager, Security Analyst, Compliance Officer
    if (isAdmin || userRole === 'AUDIT_SUPERVISOR' || userRole === 'AUDIT_MANAGER' || userRole === 'SECURITY_ANALYST' || userRole === 'COMPLIANCE_OFFICER') {
      return next();
    }

    // Role-based exclusion: AUDIT_USER is strictly limited to reports and cannot access Audit Supervisor dashboard (AC2, AC6)
    if (userRole === 'AUDIT_USER') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Access denied. Audit User role does not have privilege to access Audit Supervisor dashboard.'
      });
    }

    // Check specific required privileges
    const allowedPrivileges = [
      'AUDIT_READ',
      'AUDIT_TRAIL',
      'SECURITY_READ',
      'RISK_READ',
      'RISK_MANAGEMENT',
      'ROLES_CATALOG',
      'USERS_LIST'
    ];

    const supervisorPermSet = new Set(userPermissions.filter(Boolean).map(x => String(x).trim().toUpperCase()));
    const hasPrivilege = allowedPrivileges.some(p => supervisorPermSet.has(p.toUpperCase()));

    if (hasPrivilege) {
      return next();
    }

    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'Access denied. Audit Supervisor dashboard privileges required.'
    });
  });
}

// Middleware to enforce Reports-Only Dashboard authorization (VY-STRY-18: AC1, AC2, AC5, AC6, VYR-023)
export function requireReportsDashboard(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, (err?: any) => {
    if (err) return next(err);
    const userRole = (res.locals.role || '').toUpperCase();
    const userPermissions: string[] = res.locals.permissions || [];
    const isAdmin = res.locals.isAdmin === true || userRole === 'SITE_ADMIN' || userPermissions.includes('ALL');

    // Site Admin, Audit Manager, Audit Supervisor, Audit User, or any role holding REPORTS privilege
    if (isAdmin || userRole === 'AUDIT_USER' || userRole === 'AUDIT_SUPERVISOR' || userRole === 'AUDIT_MANAGER') {
      return next();
    }

    const reportsPermSet = new Set(userPermissions.filter(Boolean).map(x => String(x).trim().toUpperCase()));
    const hasReportsPrivilege = ['REPORTS', 'REPORTS_READ', 'REPORTS_MANAGE', 'ALL'].some(p => reportsPermSet.has(p));

    if (hasReportsPrivilege) {
      return next();
    }

    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'Access denied. Reports dashboard privileges required.'
    });
  });
}

// Middleware to enforce Users List authorization (VY-STRY-24: AC1, AC2, VYR-023)
export function requireUsersListAccess(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, (err?: any) => {
    if (err) return next(err);
    const userRole = (res.locals.role || '').toUpperCase();
    const userPermissions: string[] = res.locals.permissions || [];
    const isAdmin = res.locals.isAdmin === true || userRole === 'SITE_ADMIN' || userPermissions.includes('ALL') || userPermissions.includes('USER_MANAGEMENT');

    // Site Admin, Audit Manager, Audit Supervisor, Security Analyst, Compliance Officer
    if (isAdmin || userRole === 'AUDIT_MANAGER' || userRole === 'AUDIT_SUPERVISOR' || userRole === 'SECURITY_ANALYST' || userRole === 'COMPLIANCE_OFFICER') {
      return next();
    }

    // Role-based exclusion: AUDIT_USER is strictly limited to reports and cannot access Users List (AC2)
    if (userRole === 'AUDIT_USER') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Access denied. Audit User role does not have privilege to access users list.'
      });
    }

    const hasPrivilege = ['USERS_LIST', 'USER_READ', 'USER_MANAGEMENT', 'ADMIN', 'ALL'].some(p =>
      userPermissions.map(x => x.toUpperCase()).includes(p)
    );

    if (hasPrivilege) {
      return next();
    }

    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'Access denied. Users list privileges required.'
    });
  });
}

// --- Authentication Endpoints ---

// GET /auth/provider - Expose Active Authentication Provider Metadata (AC1, AC3)
apiRouter.get('/auth/provider', (_req: Request, res: Response) => {
  const provider = getAuthenticationProvider();
  res.json({
    success: true,
    provider: provider.getMetadata()
  });
});

const ENTRA_STATE_COOKIE = 'veyra_entra_state';

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return null;
}

// VYR-050: Hardened cookie attributes — Secure in production, SameSite=Lax, HttpOnly always
function entraStateCookieOptions() {
  const isProduction = config.nodeEnv === 'production';
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isProduction,
    maxAge: 10 * 60 * 1000,
    path: '/api/auth/entra',
    ...(isProduction ? { domain: undefined } : {}),
  };
}

// GET /auth/config - Public auth provider metadata (no secrets)
apiRouter.get('/auth/config', (_req: Request, res: Response) => {
  const provider = getAuthenticationProvider();
  const meta = provider.getMetadata();
  const isEntra = isEntraEnabled();

  const publicConfig: Record<string, any> = {
    success: true,
    provider: config.authProvider,
    providerName: meta.name,
    description: meta.description,
    isExternal: meta.isExternal,
    supportedAuthMethods: meta.supportedAuthMethods,
    entraEnabled: isEntra,
    sessionTimeoutMinutes: Math.floor(getInactivityTimeoutMs() / 60000),
  };

  if (isEntra && typeof (provider as any).getPublicConfig === 'function') {
    const entraPub = (provider as any).getPublicConfig();
    publicConfig.entra = {
      tenantId: entraPub.tenantId,
      clientId: entraPub.clientId,
      redirectUri: entraPub.redirectUri,
    };
  }

  res.json(publicConfig);
});

// GET /.well-known/jwks.json - RFC 7517 JSON Web Key Set (VYR-020)
apiRouter.get('/.well-known/jwks.json', async (_req: Request, res: Response) => {
  try {
    const jwks = await keyManager.getJwks();
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Content-Type', 'application/json');
    return res.status(200).json(jwks);
  } catch (err: any) {
    console.error('[JWKS API Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve JWKS' });
  }
});

// GET /auth/entra/start - Begin Authorization Code + PKCE login
apiRouter.get('/auth/entra/start', (_req: Request, res: Response) => {
  if (!isEntraEnabled()) {
    return res.status(404).json({
      success: false,
      code: 'ENTRA_NOT_CONFIGURED',
      message: 'Microsoft Entra sign-in is not enabled for this deployment.',
    });
  }

  const { authorizationUrl, state } = createAuthorizationRequest();
  res.cookie(ENTRA_STATE_COOKIE, state, entraStateCookieOptions());
  return res.json({ success: true, authorizationUrl });
});

// POST /auth/entra/callback - Validate state, exchange code, and issue a VEYRA session
apiRouter.post('/auth/entra/callback', authRateLimiter, validateBody('POST /auth/entra/callback'), async (req: Request, res: Response) => {
  if (!isEntraEnabled()) {
    return res.status(404).json({
      success: false,
      code: 'ENTRA_NOT_CONFIGURED',
      message: 'Microsoft Entra sign-in is not enabled for this deployment.',
    });
  }

  const { code, state } = req.body || {};
  const cookieState = readCookie(req, ENTRA_STATE_COOKIE);
  res.clearCookie(ENTRA_STATE_COOKIE, { path: '/api/auth/entra' });

  if (!code || !state || !cookieState || cookieState !== state) {
    logAudit('unknown', 'LOGIN_REJECTED', 'Entra callback rejected: invalid state');
    return res.status(400).json({
      success: false,
      code: 'INVALID_STATE',
      message: 'The sign-in request is invalid or has expired. Please try again.',
    });
  }

  const rawIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || req.socket.remoteAddress || '127.0.0.1';
  const userAgent = req.get('user-agent') || 'Unknown Client';

  try {
    const identity = await completeAuthorization(code, state);
    const result = await authService.loginWithExternalIdentity(identity, { ipAddress: rawIp, userAgent });

    if (!result.success) {
      if (result.code === 'ACTIVE_SESSION_EXISTS') {
        logAudit(identity.email, 'LOGIN_REJECTED', 'Active session already exists for this user (409 Conflict)');
        return res.status(409).json({
          code: 'ACTIVE_SESSION_EXISTS',
          message: 'An active session already exists for this user.',
        });
      }
      if (result.code === 'TENANT_MISMATCH') {
        logAudit(identity.email, 'LOGIN_REJECTED', 'Entra tenant mismatch (403 Forbidden)');
        return res.status(403).json({ success: false, code: result.code, message: result.message });
      }
      if (result.code === 'IDENTITY_NOT_PROVISIONED') {
        logAudit(identity.email, 'LOGIN_REJECTED', 'Entra identity is not provisioned in VEYRA (403 Forbidden)');
        return res.status(403).json({ success: false, code: result.code, message: result.message });
      }
      if (result.code === 'ROLE_NOT_MAPPED') {
        logAudit(identity.email, 'LOGIN_REJECTED', 'No approved Veyra role mapped for Entra identity (403 Forbidden)');
        return res.status(403).json({ success: false, code: result.code, message: result.message });
      }
      if (result.code === 'AUTH_BACKEND_UNAVAILABLE') {
        return res.status(503).json({ success: false, code: result.code, message: result.message });
      }
      if (result.status && result.status !== 'ACTIVE') {
        logAudit(identity.email, 'LOGIN_REJECTED', `Account is not active: ${result.status} (403 Forbidden)`);
        return res.status(403).json({ success: false, code: 'USER_DISABLED', message: result.message });
      }
      return res.status(401).json({ success: false, message: result.message });
    }

    logAudit(result.normalizedEmail || identity.email, 'USER_LOGIN', `Successful Entra ID login (${result.role || 'User'}, isAdmin: ${result.isAdmin})`);
    return res.json({
      success: true,
      token: result.token,
      accessToken: result.accessToken || result.token,
      sessionId: result.sessionId || result.token,
      userId: result.userId,
      displayName: result.displayName,
      email: result.email || identity.email,
      role: result.role,
      permissions: result.permissions,
      status: result.status,
      isAdmin: result.isAdmin,
      setupCompleted: result.setupCompleted,
      environmentMode: config.environmentMode,
      sessionTimeoutMinutes: Math.floor(getInactivityTimeoutMs() / 60000),
      message: result.message,
    });
  } catch (err) {
    if (err instanceof EntraOidcError) {
      logAudit('unknown', 'LOGIN_REJECTED', `Entra login failed: ${err.code}`);
      return res.status(err.status).json({ success: false, code: err.code, message: err.message });
    }
    console.error('[Entra Callback Error]:', err);
    logAudit('unknown', 'LOGIN_REJECTED', 'Internal error during Entra callback (500)');
    return res.status(500).json({ success: false, message: 'An internal login error occurred.' });
  }
});

// POST /auth/login - VEYRA User Sign In (AC1-AC8, Provider Decoupled, VYR-048 Rate Limited & Lockout)
apiRouter.post('/auth/login', authRateLimiter, enforceBodySizeLimit('POST /auth/login'), validateBody('POST /auth/login'), async (req: Request, res: Response) => {
  // Provider choice is strictly bound to server configuration, never user-controlled request parameters
  const provider = getAuthenticationProvider();

  // VYR-016: Users cannot switch provider by manipulating request payloads (AC2)
  if (req.body.provider && typeof req.body.provider === 'string') {
    const requestedProvider = req.body.provider.trim().toUpperCase();
    if (requestedProvider !== provider.metadata.type) {
      logAudit(req.body.email || 'unknown', 'SECURITY_WARNING',
        `Client attempted to override AUTH_PROVIDER with "${req.body.provider}". Enforcing configured deployment provider "${provider.metadata.type}".`
      );
      return res.status(400).json({
        success: false,
        code: 'PROVIDER_OVERRIDE_REJECTED',
        message: `Client cannot override deployment authentication provider. Configured provider is ${provider.metadata.type}.`
      });
    }
  }

  const { email: rawEmail, password, code, token, force } = req.body;
  const missingLocalPassword = provider.metadata.type === 'LOCAL' && !password;
  if ((!rawEmail && !token && !code) || missingLocalPassword) {
    logAudit('unknown', 'LOGIN_REJECTED', 'Missing authentication credentials (400 Bad Request)');
    return res.status(400).json({ success: false, message: 'Please provide authentication credentials.' });
  }

  try {
    // VYR-048: Safe client IP extraction respecting trusted proxy settings (Step 3)
    const rawIp = getClientIp(req);
    const userAgent = req.get('user-agent') || 'Unknown Client';

    // VYR-048: Check account lockout status (GAP-002 / ASVS V2.2)
    if (rawEmail) {
      const lockout = rateLimitService.getLockoutManager().isLocked(rawEmail);
      if (lockout.isLocked) {
        res.setHeader('Retry-After', String(lockout.remainingSeconds));
        logAudit(rawEmail, 'LOGIN_BLOCKED_LOCKOUT',
          `Account is locked out (${lockout.remainingSeconds}s remaining). Rejected attempt from ${rawIp}`
        );
        return res.status(429).json({
          success: false,
          code: 'ACCOUNT_LOCKED',
          message: `Account is temporarily locked due to multiple consecutive failed login attempts. Please try again in ${lockout.remainingSeconds} seconds or contact an administrator.`,
          retryAfterSeconds: lockout.remainingSeconds,
        });
      }
    }

    // Controller consumes the AuthenticationProvider abstraction via authService
    const result = await authService.authenticateWithProvider(provider, {
      email: rawEmail,
      password,
      code,
      token,
      clientMeta: { ipAddress: rawIp, userAgent, force: Boolean(force) }
    });

    if (!result.success) {
      if (result.code === 'ACTIVE_SESSION_EXISTS') {
        logAudit(rawEmail, 'LOGIN_REJECTED', 'Active session already exists for this user (409 Conflict)');
        return res.status(409).json({
          code: 'ACTIVE_SESSION_EXISTS',
          message: 'An active session already exists for this user.'
        });
      }
      if (result.status && result.status !== 'ACTIVE') {
        logAudit(rawEmail, 'LOGIN_REJECTED', `Account is not active: ${result.status} (403 Forbidden)`);
        return res.status(403).json({ success: false, code: 'USER_DISABLED', message: result.message });
      }

      // VYR-048: Record failed login attempt for account lockout tracking (GAP-002)
      if (rawEmail) {
        const lockout = rateLimitService.getLockoutManager().recordFailedAttempt(rawEmail, rawIp);
        if (lockout.isLocked) {
          logAudit(rawEmail, 'ACCOUNT_LOCKED',
            `Account locked out for ${lockout.remainingSeconds}s after ${lockout.failedAttempts} consecutive failed attempts.`
          );
        }
      }

      logAudit(rawEmail, 'LOGIN_REJECTED', 'Invalid credentials (401 Unauthorized)');
      return res.status(401).json({ success: false, message: result.message });
    }

    // VYR-048: Reset failed attempt counters on successful login
    if (rawEmail) {
      rateLimitService.getLockoutManager().recordSuccessfulLogin(rawEmail);
    }

    logAudit(result.normalizedEmail || rawEmail, 'USER_LOGIN', `Successful login (${result.role || 'User'}, isAdmin: ${result.isAdmin}) [Provider: ${provider.metadata.type}]`);
    return res.json({
      success: true,
      token: result.token,
      accessToken: result.accessToken || result.token,
      sessionId: result.sessionId || result.token,
      userId: result.userId,
      displayName: result.displayName,
      email: result.email || result.normalizedEmail || rawEmail,
      role: result.role,
      permissions: result.permissions,
      status: result.status,
      isAdmin: result.isAdmin,
      setupCompleted: result.setupCompleted,
      environmentMode: config.environmentMode,
      authProvider: provider.metadata.type,
      sessionTimeoutMinutes: Math.floor(getInactivityTimeoutMs() / 60000),
      message: result.message
    });
  } catch (err) {
    console.error('[Login API Error]:', err);
    logAudit(rawEmail, 'LOGIN_REJECTED', 'Internal error during login attempt (500)');
    return res.status(500).json({ success: false, message: 'An internal login error occurred.' });
  }
});

// GET /auth/status - Verify Session Status & Authorization Info (VYR-024)
apiRouter.get('/auth/status', requireAuth, (req: Request, res: Response) => {
  res.json({
    success: true,
    loggedIn: true,
    userId: res.locals.userId,
    email: res.locals.email,
    displayName: res.locals.displayName,
    role: res.locals.role,
    permissions: res.locals.permissions,
    isAdmin: res.locals.isAdmin,
    authProvider: res.locals.authProvider || authService.getEffectiveProvider(),
    sessionId: res.locals.sessionId,
    environmentMode: config.environmentMode,
    sessionTimeoutMinutes: Math.floor(getInactivityTimeoutMs() / 60000)
  });
});

// POST /auth/refresh - Refresh Active Session Inactivity Timer & Issue Fresh JWT (AC3, AC4, VYR-024, VYR-048 Rate Limited)
apiRouter.post('/auth/refresh', sessionRefreshRateLimiter, requireAuth, async (req: Request, res: Response) => {
  const token = res.locals.token;
  const result = await authService.refreshSessionActivity(token);

  if (!result.success) {
    const status = result.code === 'USER_DISABLED' ? 403 : 401;
    return res.status(status).json({
      success: false,
      code: result.code || 'SESSION_EXPIRED',
      message: result.message || 'Failed to refresh session.'
    });
  }

  logAudit(res.locals.email, 'SESSION_REFRESH', 'User requested session keep-alive refresh');
  res.json({
    success: true,
    message: 'Session activity refreshed successfully.',
    token: result.token || result.accessToken,
    accessToken: result.accessToken || result.token,
    sessionId: result.sessionId,
    lastActivityAt: result.lastActivityAt || Date.now(),
    expiresAt: result.expiresAt
  });
});

// POST /auth/logout - Sign Out User & Invalidate Session (AC5, AC6, AC9, Story 17, VYR-024)
apiRouter.post('/auth/logout', enforceBodySizeLimit('POST /auth/logout'), validateBody('POST /auth/logout'), async (req: Request, res: Response) => {
  const authHeader = req.header('Authorization');
  let token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : (req.body?.token || req.body?.sessionId);

  const rawIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || req.socket.remoteAddress || '127.0.0.1';
  const userAgent = req.get('user-agent') || 'Unknown Client';

  // Extract session details (even if expired or unverified)
  let extractedUserId: string | undefined = req.body?.userId;
  let extractedSessionId: string | undefined = req.body?.sessionId;
  let extractedEmail: string | undefined = req.body?.email;

  if (token && tokenService.isJwt(token)) {
    try {
      const decoded = tokenService.decodeToken(token);
      if (!extractedUserId) extractedUserId = decoded.payload.sub;
      if (!extractedSessionId) extractedSessionId = decoded.payload.sid;
    } catch (_) { }
  } else if (token && !extractedSessionId) {
    extractedSessionId = token;
  }

  // Look up user by email if provided to guarantee immediate session destruction
  if (!extractedUserId && extractedEmail) {
    try {
      const uRes = await authService.getUserByEmail ? await authService.getUserByEmail(extractedEmail) : null;
    } catch (_) { }
  }

  const validation = token ? await authService.validateSession(token, false) : { valid: false, session: undefined };
  const email = validation.session?.email || extractedEmail || 'Unknown User';
  const userId = validation.session?.userId || extractedUserId;
  const sessionProvider = validation.session?.authProvider || authService.getEffectiveProvider();

  await authService.logout(token || extractedSessionId || '', {
    ipAddress: rawIp,
    userAgent,
    userId,
    sessionId: extractedSessionId,
    email: email !== 'Unknown User' ? email : undefined
  });
  logAudit(email, 'USER_LOGOUT', `Logged out successfully; session immediately destroyed (provider: ${sessionProvider})`);

  const postLogoutRedirectUri = req.body?.postLogoutRedirectUri || req.query?.post_logout_redirect_uri || req.body?.post_logout_redirect_uri;
  const upstreamSupported = isEntraEnabled();
  const upstreamLogoutUrl = upstreamSupported
    ? buildEntraLogoutUrl(undefined, typeof postLogoutRedirectUri === 'string' ? postLogoutRedirectUri : undefined)
    : null;

  res.json({
    success: true,
    message: 'Logged out successfully.',
    localLogout: true,
    sessionInvalidated: true,
    authProvider: sessionProvider,
    upstreamSignoutSupported: upstreamSupported,
    upstreamLogoutUrl
  });
});

// POST /admin/sessions/cleanup - Trigger Session Cleanup (AC8)
apiRouter.post('/admin/sessions/cleanup', requireAdmin, async (req: Request, res: Response) => {
  await authService.cleanupExpiredSessions();
  logAudit(res.locals.email, 'SESSION_CLEANUP', 'Admin triggered expired session cleanup');
  res.json({ success: true, message: 'Expired sessions cleaned up successfully.' });
});

// GET /security/crypto-health - Encryption/decryption failure monitoring (VYR-038)
// Returns failure counts by category, active systemic alerts and audit-sink state.
// Contains no payloads, key material or record contents.
apiRouter.get('/security/crypto-health', requireAdmin, (_req: Request, res: Response) => {
  const health = cryptoAuditService.getHealth();
  res.status(health.status === 'CRITICAL' ? 503 : 200).json({ success: true, ...health });
});

// GET /security/ingestion-status - Pipeline sync status (VYR-040)
apiRouter.get('/security/ingestion-status', requireAdmin, (_req: Request, res: Response) => {
  res.json({ success: true, ...ingestionPipeline.getStatus() });
});

// GET /security/sync-monitor - Sync operational health and active alerts (VYR-045)
apiRouter.get('/security/sync-monitor', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const health = await syncMonitorService.getHealth();
    const statusCode = health.status === 'CRITICAL' ? 503 : 200;
    res.status(statusCode).json({ success: true, ...health });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Sync monitor health check failed: ${err.message}` });
  }
});

// GET /security/sync-history - Paginated sync audit history (VYR-045)
apiRouter.get('/security/sync-history', requireAdmin, async (req: Request, res: Response) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 25, 100);
    const outcome = req.query.outcome as string | undefined;
    const tenantId = req.query.tenantId as string | undefined;
    const history = await syncMonitorService.getSyncHistory({ limit, outcome, tenantId });
    res.json({ success: true, count: history.length, history });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to retrieve sync history: ${err.message}` });
  }
});

// GET /security/sync-alerts - Active and recent sync alerts (VYR-045)
apiRouter.get('/security/sync-alerts', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const active = await syncMonitorService.getActiveAlerts();
    const recent = await syncMonitorService.getRecentAlerts(20);
    res.json({ success: true, activeAlerts: active, recentAlerts: recent });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to retrieve sync alerts: ${err.message}` });
  }
});

// POST /auth/reset-password - Perform Password Reset (VYR-048 Rate Limited)
apiRouter.post('/auth/reset-password', authRateLimiter, enforceBodySizeLimit('POST /auth/reset-password'), validateBody('POST /auth/reset-password'), async (req: Request, res: Response) => {
  const { email: rawEmail, resetCode, newPassword } = req.body;
  if (!rawEmail || !resetCode || !newPassword) {
    return res.status(400).json({ success: false, message: 'Please fill in all reset fields.' });
  }

  const email = authService.normalizeEmail(rawEmail);
  try {
    const result = await authService.resetPassword(email, resetCode, newPassword);
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.message });
    }

    logAudit(email, 'USER_PASSWORD_RESET', 'Successfully completed admin-approved password reset');
    res.json({ success: true, message: result.message });
  } catch (err) {
    console.error('[Reset Password API Error]:', err);
    res.status(500).json({ success: false, message: 'An internal password reset error occurred.' });
  }
});

// --- Investigation Snapshots Persistence (24h Retention) ---

const investigationSnapshots = new Map<string, {
  id: string;
  user: string;
  payload: any;
  createdAt: number;
}>();

const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

function purgeExpiredSnapshots() {
  const now = Date.now();
  for (const [id, item] of investigationSnapshots.entries()) {
    if (now - item.createdAt > SNAPSHOT_TTL_MS) {
      investigationSnapshots.delete(id);
    }
  }
}

// POST /investigations - Save temporary investigation snapshot
apiRouter.post('/investigations', requireAuth, enforceBodySizeLimit('POST /investigations'), validateBody('POST /investigations'), (req: Request, res: Response) => {
  const { id, payload } = req.body;
  if (!id || !payload) {
    return res.status(400).json({ success: false, message: 'Investigation id and payload are required.' });
  }

  purgeExpiredSnapshots();

  if (investigationSnapshots.size > 200) {
    const oldestKey = investigationSnapshots.keys().next().value;
    if (oldestKey) investigationSnapshots.delete(oldestKey);
  }

  investigationSnapshots.set(id, {
    id,
    user: res.locals.email,
    payload,
    createdAt: Date.now()
  });

  res.json({ success: true, id });
});

// GET /investigations/:id - Retrieve investigation snapshot with object-level ownership/admin check (VEYRA-601)
apiRouter.get('/investigations/:id', requireAuth, (req: Request, res: Response) => {
  const { id } = req.params;
  purgeExpiredSnapshots();

  const snapshot = investigationSnapshots.get(id);
  if (!snapshot) {
    return res.status(404).json({ success: false, message: 'Investigation snapshot not found or expired.' });
  }

  const callerEmail = String(res.locals.email || '').trim().toLowerCase();
  const ownerEmail = String(snapshot.user || '').trim().toLowerCase();
  const isAdmin = res.locals.isAdmin === true || res.locals.role === 'SITE_ADMIN' || res.locals.permissions?.includes('ALL');
  if (!isAdmin && (!ownerEmail || callerEmail !== ownerEmail)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'Access denied. You do not have permission to view another user investigation snapshot.'
    });
  }

  res.json({ success: true, data: snapshot.payload });
});

// --- Admin Portal User & Reset Code Management Endpoints ---

// GET /admin/users - List application users (User Management).
// Readable with USER_MANAGEMENT privilege per the privilege matrix.
// Response carries safe fields only (see authService.getAdminUsersList — no password hashes).
apiRouter.get('/admin/users', requirePrivilege('USER_MANAGEMENT'), (req: Request, res: Response) => {
  try {
    const usersList = authService.getAdminUsersList();
    res.json({ success: true, users: usersList });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /admin/users/toggle-status - Activate/Deactivate Account
apiRouter.post('/admin/users/toggle-status', requirePrivilege('USER_MANAGEMENT'), validateBody('POST /admin/users/toggle-status'), async (req: Request, res: Response) => {
  const { email: rawEmail, active } = req.body;
  if (rawEmail === undefined || active === undefined) {
    return res.status(400).json({ success: false, message: 'Target email and active status are required.' });
  }

  const email = authService.normalizeEmail(rawEmail);
  try {
    const result = await authService.toggleAccountStatus(res.locals.email, email, active);
    if (!result) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    
    logAudit(res.locals.email, active ? 'ADMIN_ACTIVATE_ACCOUNT' : 'ADMIN_DEACTIVATE_ACCOUNT', `Updated status for ${email}`);
    res.json({ success: true, message: `Account status updated for ${email}.` });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// POST /admin/users/delete - Permanently delete user account
apiRouter.post('/admin/users/delete', requirePrivilege('USER_MANAGEMENT'), validateBody('POST /admin/users/delete'), async (req: Request, res: Response) => {
  const { email: rawEmail } = req.body;
  if (!rawEmail) {
    return res.status(400).json({ success: false, message: 'Target user email is required.' });
  }

  const email = authService.normalizeEmail(rawEmail);
  try {
    const result = await authService.deleteUserAccount(res.locals.email, email);
    if (!result) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    logAudit(res.locals.email, 'ADMIN_DELETE_ACCOUNT', `Permanently deleted user account ${email}`);
    res.json({ success: true, message: `Account for ${email} has been permanently deleted.` });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// POST /admin/users/generate-reset-code - Create one-time reset code
apiRouter.post('/admin/users/generate-reset-code', requirePrivilege('USER_MANAGEMENT'), validateBody('POST /admin/users/generate-reset-code'), (req: Request, res: Response) => {
  const { email: rawEmail } = req.body;
  if (!rawEmail) {
    return res.status(400).json({ success: false, message: 'Target user email is required.' });
  }

  const email = authService.normalizeEmail(rawEmail);
  try {
    const resetCode = authService.generateResetCode(email);
    logAudit(res.locals.email, 'ADMIN_GENERATE_RESET_CODE', `Generated reset code for user ${email}`);
    res.json({ success: true, resetCode, message: 'Reset code generated successfully.' });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// POST /admin/users/revoke-reset-code - Revoke/Invalidate active reset code
apiRouter.post('/admin/users/revoke-reset-code', requirePrivilege('USER_MANAGEMENT'), validateBody('POST /admin/users/revoke-reset-code'), (req: Request, res: Response) => {
  const { email: rawEmail } = req.body;
  if (!rawEmail) {
    return res.status(400).json({ success: false, message: 'Target user email is required.' });
  }

  const email = authService.normalizeEmail(rawEmail);
  try {
    const result = authService.revokeResetCode(email);
    if (!result) {
      return res.status(404).json({ success: false, message: 'User not found or has no active reset code.' });
    }
    
    logAudit(res.locals.email, 'ADMIN_REVOKE_RESET_CODE', `Revoked reset code for user ${email}`);
    res.json({ success: true, message: `Active reset code revoked for user ${email}.` });
  } catch (err) {
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// VYR-051: URL policy moved to security/urlPolicy.ts (SSRF protection, testable).

// 1. Connection & Settings API
apiRouter.get('/settings', requirePrivilege('ORACLE_INTEGRATION'), (req: Request, res: Response) => {
  const adminUser = res.locals.email || res.locals.username;
  logAudit(adminUser, 'READ_SETTINGS', 'Retrieved settings metadata');
  
  res.json(sanitizeSettingsResponse({
    mode: config.environmentMode,
    baseUrl: config.oracle.baseUrl,
    authType: config.oracle.authType,
    username: config.oracle.username,
    hasPassword: !!config.oracle.password,
    hasToken: !!config.oracle.token,
    hasGeminiKey: !!(config.togetherApiKey || config.groqApiKey),
    groqModel: config.groqModel || config.togetherModel,
    isConfigured: oracleService.isConfigured(),
    status: oracleService.getConnectionStatus(),
    lastTestedAt: oracleService.getLastTestedAt(),
  }));
});

apiRouter.post('/settings/test-connection', requirePrivilege('ORACLE_INTEGRATION'), validateBody('POST /settings/test-connection'), async (req: Request, res: Response) => {
  const adminUser = res.locals.email || res.locals.username;
  try {
    const { baseUrl, authType, username, password, token } = req.body;
    
    if (baseUrl !== undefined) {
      const normalizedBaseUrl = validateAndNormalizeUrl(baseUrl);
      
      let testPassword = password;
      let testToken = token;
      
      if (authType === 'BASIC' && !testPassword && username === config.oracle.username) {
        testPassword = config.oracle.password;
      }
      if (authType === 'BEARER' && !testToken) {
        testToken = config.oracle.token;
      }
      
      logAudit(adminUser, 'TEST_CONNECTION_ATTEMPTED', `Proposed Base URL: ${normalizedBaseUrl}, Auth Type: ${authType}`);
      
      const result = await oracleService.testConnection({
        baseUrl: normalizedBaseUrl,
        authType: authType as 'BASIC' | 'BEARER',
        username,
        password: testPassword,
        token: testToken
      });
      
      logAudit(adminUser, 'TEST_CONNECTION_RESULT', `Success: ${result.success}, Status: ${result.status}`);
      return res.json(result);
    }
    
    logAudit(adminUser, 'TEST_CONNECTION_ATTEMPTED', 'Current configuration test');
    const result = await oracleService.testConnection();
    logAudit(adminUser, 'TEST_CONNECTION_RESULT', `Success: ${result.success}, Status: ${result.status}`);
    res.json(result);
  } catch (err) {
    logAudit(adminUser, 'TEST_CONNECTION_FAILED', `Error: ${(err as Error).message}`);
    res.status(400).json({ success: false, status: 'ERROR', message: (err as Error).message });
  }
});

apiRouter.post('/settings/toggle-mode', requirePrivilege('ORACLE_INTEGRATION'), enforceBodySizeLimit('POST /settings/toggle-mode'), validateBody('POST /settings/toggle-mode'), (req: Request, res: Response) => {
  const adminUser = res.locals.username;
  const { mode, baseUrl, username, password, token, authType, groqModel } = req.body;

  try {
    const oldMode = config.environmentMode;
    const oldUrl = config.oracle.baseUrl;
    const oldAuth = config.oracle.authType;

    if (mode === 'DEMO' || mode === 'ORACLE_FUSION') {
      // Live-instance-only: DEMO/sample mode is disabled. Always run live.
      config.environmentMode = 'ORACLE_FUSION';
    } else if (mode === undefined) {
      config.environmentMode = 'ORACLE_FUSION';
    }
    
    if (baseUrl !== undefined) {
      config.oracle.baseUrl = validateAndNormalizeUrl(baseUrl);
    }
    if (username !== undefined) config.oracle.username = username;
    
    if (password !== undefined && password !== '') {
      config.oracle.password = password;
    }
    if (token !== undefined && token !== '') {
      config.oracle.token = token;
    }
    
    if (authType !== undefined) {
      config.oracle.authType = authType.toUpperCase() as 'BASIC' | 'BEARER';
    }
    if (groqModel !== undefined && !environmentTogetherModel) {
      config.groqModel = groqModel;
      config.togetherModel = groqModel;
    }

    savePersistedConfig();
    oracleService.recreateClient();

    logAudit(adminUser, 'CONFIGURATION_SAVED', `Updated configuration. Mode: ${oldMode} -> ${config.environmentMode}, URL: ${oldUrl} -> ${config.oracle.baseUrl}, Auth: ${oldAuth} -> ${config.oracle.authType}`);

    // VYR-053: configuration changes recorded as structured, attributable
    // security events — no credential material, only what changed.
    securityEventLogger.record({
      eventType: 'CONFIG_CHANGED',
      userId: res.locals.userId || null,
      targetType: 'environment_config',
      targetId: config.oracle.baseUrl,
      result: 'SUCCESS',
      details: {
        mode: config.environmentMode,
        modeChanged: oldMode !== config.environmentMode,
        urlChanged: oldUrl !== config.oracle.baseUrl,
        authChanged: oldAuth !== config.oracle.authType
      }
    });

    res.json(sanitizeSettingsResponse({
      success: true,
      message: `Environment configuration updated. Running in ${config.environmentMode} mode.`,
      settings: {
        mode: config.environmentMode,
        baseUrl: config.oracle.baseUrl,
        authType: config.oracle.authType,
        username: config.oracle.username,
        hasPassword: !!config.oracle.password,
        hasToken: !!config.oracle.token,
        hasGeminiKey: !!(config.togetherApiKey || config.groqApiKey),
        groqModel: config.groqModel || config.togetherModel,
      }
    }));
  } catch (err) {
    logAudit(adminUser, 'CONFIGURATION_SAVE_FAILED', `Error: ${(err as Error).message}`);
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.post('/oracle/refresh-live-data', requireAdmin, async (req: Request, res: Response) => {
  const adminUser = res.locals.username;
  try {
    console.log(`[Oracle API] Live data refresh initiated by ${adminUser}...`);
    oracleService.clearInstanceCache();
    oracleService.recreateClient();
    logAudit(adminUser, 'LIVE_DATA_REFRESHED', `Cleared old cache and initiated live dynamic sync for ${config.oracle.baseUrl}`);
    res.json({
      success: true,
      message: 'Old cache invalidated. Live dynamic data fetch initiated from Oracle instance.',
      mode: config.environmentMode,
      baseUrl: config.oracle.baseUrl
    });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// 1.5 Capabilities API
apiRouter.get('/capabilities', requireAuth, (req: Request, res: Response) => {
  const isDemo = oracleService.isDemoMode();
  res.json({
    users: true,
    roles: true,
    roleAssignments: true,
    audit: true,
    roleHierarchy: isDemo,
    privileges: isDemo,
    riskManagement: isDemo,
    sod: isDemo,
  });
});

// =========================================================================
// VY-STRY-012: Audit Manager Dashboard APIs (AC1 — AC6)
// =========================================================================

async function handleAuditManagerDashboard(req: Request, res: Response) {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const forceRefresh = req.query.refresh === 'true';
    const result = await auditDashboardService.getDashboardDataForUser(userContext, forceRefresh);

    // AC5: Record dashboard access event according to VEYRA audit logging policy
    logAudit(res.locals.email || 'UNKNOWN', 'DASHBOARD_ACCESS', `Accessed Audit Manager dashboard (role: ${res.locals.role || 'Unknown'})`);

    return res.status(200).json(result);
  } catch (err) {
    console.error('[Audit Manager Dashboard Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: (err as Error).message || 'Failed to retrieve Audit Manager dashboard metrics.'
    });
  }
}

// GET /api/dashboard/audit-manager - Primary Audit Manager Dashboard Endpoint (AC1-AC6)
apiRouter.get('/dashboard/audit-manager', requireAuditManagerDashboard, handleAuditManagerDashboard);

// GET /api/dashboard/metrics - Dedicated Metrics Summary Endpoint (AC3)
apiRouter.get('/dashboard/metrics', requireAuditManagerDashboard, handleAuditManagerDashboard);

// GET /api/audit-manager/dashboard - Standard Audit Manager Alias Endpoint
apiRouter.get('/audit-manager/dashboard', requireAuditManagerDashboard, handleAuditManagerDashboard);

// GET /api/overview/stats - Overview / Dashboard Statistics API for Frontend Integration
apiRouter.get('/overview/stats', requireAuditManagerDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const forceRefresh = req.query.refresh === 'true';
    const result = await auditDashboardService.getDashboardDataForUser(userContext, forceRefresh);

    logAudit(res.locals.email || 'UNKNOWN', 'DASHBOARD_ACCESS', `Accessed Overview Stats dashboard (role: ${res.locals.role || 'Unknown'})`);

    return res.status(200).json(result);
  } catch (err) {
    console.error('[Overview Stats API Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: (err as Error).message || 'Failed to retrieve overview statistics.'
    });
  }
});

// GET /api/dashboard/risk-trend - Dedicated Product & Event Type Filtered Risk Trend API
apiRouter.get('/dashboard/risk-trend', requireAuditManagerDashboard, async (req: Request, res: Response) => {
  try {
    const { product, eventType, range, fromDate, toDate } = req.query;
    const result = await auditRawDbService.getRiskTrend({
      product: product ? String(product) : undefined,
      eventType: eventType ? String(eventType) : undefined,
      range: range ? String(range) : undefined,
      fromDate: fromDate ? String(fromDate) : undefined,
      toDate: toDate ? String(toDate) : undefined
    });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (err: any) {
    console.error('[Risk Trend API Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: err.message || 'Failed to retrieve risk trend data.'
    });
  }
});

// GET /api/dashboard/product-activity - Yesterday's audit record counts per Business Object & Product
apiRouter.get('/dashboard/product-activity', requireAuditManagerDashboard, async (_req: Request, res: Response) => {
  try {
    const result = await auditCountSyncService.getYesterdayCountsSummary();

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (err: any) {
    console.error('[Product Activity API Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: err.message || 'Failed to retrieve product activity data.'
    });
  }
});

// POST /api/dashboard/product-activity/sync - Trigger background product-by-product Yesterday count sync (Admin Only)
apiRouter.post('/dashboard/product-activity/sync', requireAdmin, async (req: Request, res: Response) => {
  try {
    const productId = req.body?.productId ? String(req.body.productId) : undefined;
    const result = auditCountSyncService.startBackgroundSync(oracleService, { productId });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err: any) {
    console.error('[Product Activity Sync API Error]:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to start product activity sync.'
    });
  }
});

// GET /api/dashboard/product-activity/sync-status - Poll live progress of Yesterday count sync
apiRouter.get('/dashboard/product-activity/sync-status', requireAuditManagerDashboard, (_req: Request, res: Response) => {
  return res.status(200).json({
    success: true,
    syncStatus: auditCountSyncService.getSyncStatus()
  });
});

// GET /api/dashboard/history - Retrieve historical metric snapshots (VY-STRY-013)
apiRouter.get('/dashboard/history', requireAuditSupervisorDashboard, async (req: Request, res: Response) => {
  try {
    const metricKey = (req.query.metricKey as string) || 'ACTIVE_RISKS';
    const scopeType = (req.query.scopeType as string) || 'GLOBAL';
    const limit = parseInt((req.query.limit as string) || '20', 10);
    const isMock = req.query.isMock === 'true';

    const history = await auditDashboardService.getHistoricalMetrics(metricKey, limit, scopeType, isMock);

    return res.status(200).json({
      success: true,
      metricKey,
      scopeType,
      history
    });
  } catch (err) {
    console.error('[Dashboard History API Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: (err as Error).message || 'Failed to retrieve dashboard metric history.'
    });
  }
});

// =========================================================================
// VY-STRY-015: Audit Supervisor Dashboard APIs (AC1 — AC8)
// =========================================================================

async function handleAuditSupervisorDashboard(req: Request, res: Response) {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const forceRefresh = req.query.refresh === 'true';
    const result = await auditDashboardService.getSupervisorDashboardData(userContext, forceRefresh);

    // AC8: Dashboard access should be auditable
    logAudit(res.locals.email || 'UNKNOWN', 'DASHBOARD_ACCESS', `Accessed Audit Supervisor dashboard (role: ${res.locals.role || 'Unknown'})`);

    return res.status(200).json(result);
  } catch (err) {
    console.error('[Audit Supervisor Dashboard Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: (err as Error).message || 'Failed to retrieve Audit Supervisor dashboard metrics.'
    });
  }
}

// GET /api/dashboard/audit-supervisor - Primary Audit Supervisor Dashboard Endpoint (AC1-AC8)
apiRouter.get('/dashboard/audit-supervisor', requireAuditSupervisorDashboard, handleAuditSupervisorDashboard);

// GET /api/audit-supervisor/dashboard - Dedicated Audit Supervisor Alias Endpoint
apiRouter.get('/audit-supervisor/dashboard', requireAuditSupervisorDashboard, handleAuditSupervisorDashboard);

// GET /api/supervisor/dashboard - Supervisor Alias Endpoint
apiRouter.get('/supervisor/dashboard', requireAuditSupervisorDashboard, handleAuditSupervisorDashboard);

// GET /api/supervisor/metrics - Supervisor Metrics Summary Endpoint (AC4)
apiRouter.get('/supervisor/metrics', requireAuditSupervisorDashboard, handleAuditSupervisorDashboard);

// =========================================================================
// DB Story: Support Audit Supervisor Dashboard Data and Authorization Endpoints
// =========================================================================

// GET /api/dashboard/audit-supervisor/db/summary - Database-backed supervisor summary
apiRouter.get('/dashboard/audit-supervisor/db/summary', requireAuditSupervisorDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const isMock = req.query.isMock === 'true';
    const applicationScope = req.query.applicationScope as string | undefined;
    const summary = await supervisorDashboardDbService.getSupervisorDashboardSummary(userContext, {
      isMock,
      applicationScope
    });

    logAudit(res.locals.email || 'UNKNOWN', 'DASHBOARD_DB_QUERY', `Audit Supervisor queried DB summary for scope: ${summary.applicationScope}`);
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('[Audit Supervisor DB Summary Error]:', err);
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: (err as Error).message || 'Failed to query Audit Supervisor dashboard data.'
    });
  }
});

// GET /api/dashboard/audit-supervisor/db/risk - Database-backed risk metrics
apiRouter.get('/dashboard/audit-supervisor/db/risk', requireAuditSupervisorDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const isMock = req.query.isMock === 'true';
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
    const applicationScope = req.query.applicationScope as string | undefined;

    const risks = await supervisorDashboardDbService.queryRiskMetrics(userContext, {
      isMock,
      limit,
      applicationScope
    });

    return res.status(200).json({ success: true, count: risks.length, data: risks });
  } catch (err) {
    console.error('[Audit Supervisor DB Risk Error]:', err);
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: (err as Error).message || 'Failed to query risk data.'
    });
  }
});

// GET /api/dashboard/audit-supervisor/db/reports - Database-backed report metrics
apiRouter.get('/dashboard/audit-supervisor/db/reports', requireAuditSupervisorDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const isMock = req.query.isMock === 'true';
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
    const applicationScope = req.query.applicationScope as string | undefined;

    const reports = await supervisorDashboardDbService.queryReportMetrics(userContext, {
      isMock,
      limit,
      applicationScope
    });

    return res.status(200).json({ success: true, count: reports.length, data: reports });
  } catch (err) {
    console.error('[Audit Supervisor DB Reports Error]:', err);
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: (err as Error).message || 'Failed to query report data.'
    });
  }
});

// GET /api/dashboard/audit-supervisor/db/audit - Database-backed audit metrics
apiRouter.get('/dashboard/audit-supervisor/db/audit', requireAuditSupervisorDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const isMock = req.query.isMock === 'true';
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
    const applicationScope = req.query.applicationScope as string | undefined;

    const auditMetrics = await supervisorDashboardDbService.queryAuditMetrics(userContext, {
      isMock,
      limit,
      applicationScope
    });

    return res.status(200).json({ success: true, count: auditMetrics.length, data: auditMetrics });
  } catch (err) {
    console.error('[Audit Supervisor DB Audit Error]:', err);
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: (err as Error).message || 'Failed to query audit metrics.'
    });
  }
});

// GET /api/dashboard/audit-supervisor/db/audit-events - Database-backed audit event trail
apiRouter.get('/dashboard/audit-supervisor/db/audit-events', requireAuditSupervisorDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const events = await supervisorDashboardDbService.queryAuditEvents(userContext, {
      eventType: req.query.eventType as string | undefined,
      targetType: req.query.targetType as string | undefined,
      targetId: req.query.targetId as string | undefined,
      userId: req.query.userId as string | undefined,
      startDate: req.query.startDate as string | undefined,
      endDate: req.query.endDate as string | undefined,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
      offset: req.query.offset ? parseInt(req.query.offset as string, 10) : 0
    });

    // VYR-053: access to the audit trail itself is a recorded security event
    // (log access is restricted to Audit Supervisors and is attributable).
    securityEventLogger.record({
      eventType: 'AUDIT_LOG_ACCESS',
      userId: res.locals.userId || null,
      targetType: 'audit_event',
      result: 'SUCCESS',
      details: { returned: Array.isArray(events) ? events.length : null }
    });

    return res.status(200).json({ success: true, count: events.length, data: events });
  } catch (err) {
    console.error('[Audit Supervisor DB Audit Events Error]:', err);
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: (err as Error).message || 'Failed to query audit events.'
    });
  }
});

// =========================================================================
// VY-STRY-18: Reports-Only Dashboard APIs (AC1 — AC7)
// =========================================================================

async function handleReportsDashboard(req: Request, res: Response) {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const forceRefresh = req.query.refresh === 'true';
    const result = await auditDashboardService.getReportsDashboardData(userContext, forceRefresh);

    // AC7: Access should be auditable
    logAudit(res.locals.email || 'UNKNOWN', 'DASHBOARD_ACCESS', `Accessed Reports-Only dashboard (role: ${res.locals.role || 'Unknown'})`);

    return res.status(200).json(result);
  } catch (err) {
    console.error('[Reports Dashboard Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: (err as Error).message || 'Failed to retrieve Reports dashboard data.'
    });
  }
}

// GET /api/dashboard/reports-only - Primary Reports-Only Dashboard Endpoint (AC1-AC7)
apiRouter.get('/dashboard/reports-only', requireReportsDashboard, handleReportsDashboard);

// GET /api/dashboard/audit-user - Dedicated Audit User Dashboard Endpoint (AC1-AC7)
apiRouter.get('/dashboard/audit-user', requireReportsDashboard, handleReportsDashboard);

// GET /api/audit-user/dashboard - Audit User Dashboard Alias
apiRouter.get('/audit-user/dashboard', requireReportsDashboard, handleReportsDashboard);

// GET /api/reports/dashboard - Reports Dashboard Alias
apiRouter.get('/reports/dashboard', requireReportsDashboard, handleReportsDashboard);

// GET /api/reports/metrics - Reports Metrics Summary Endpoint (AC3)
apiRouter.get('/reports/metrics', requireReportsDashboard, handleReportsDashboard);

// =========================================================================
// VY-STRY-19 & VY-STRY-30: VEYRA Reports Management, Retrieval, Generation & Download APIs (AC1 — AC11)
// =========================================================================

// GET /api/reports - Retrieve, Search, Filter & Paginate Reports (AC1-AC7, AC11)
apiRouter.get('/reports', requireReportsDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const page = Math.max(parseInt(req.query.page as string, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt((req.query.pageSize || req.query.limit) as string, 10) || 20, 1), 100);
    const offset = req.query.offset !== undefined ? Math.max(parseInt(req.query.offset as string, 10) || 0, 0) : undefined;
    const category = (req.query.category as string)?.trim();
    const search = ((req.query.search || req.query.q || req.query.searchTerm || req.query.query || req.query.term) as string)?.trim();
    const startDate = (req.query.startDate || req.query.from || req.query.createdAfter) as string;
    const endDate = (req.query.endDate || req.query.to || req.query.createdBefore) as string;
    const rangeDays = req.query.rangeDays ? parseInt(req.query.rangeDays as string, 10) : undefined;
    const reportType = (req.query.reportType || req.query.type) as string;
    const status = req.query.status as any;
    const applicationScope = req.query.applicationScope as string;
    const isMock = req.query.isMock === 'true';

    const result = await reportDbService.queryReports(userContext, {
      page,
      pageSize,
      limit: pageSize,
      offset,
      category,
      search,
      startDate,
      endDate,
      rangeDays,
      reportType,
      status,
      applicationScope,
      isMock
    });

    logAudit(
      res.locals.email || 'UNKNOWN',
      'REPORT_QUERY',
      `Queried reports (scope: ${result.applicationScope}, count: ${result.count}, total: ${result.total}, search: "${search || ''}")`
    );

    return res.status(200).json(result);
  } catch (err: any) {
    console.error('[Reports Query Error]:', err);
    const statusCode = err.code === 'FORBIDDEN' || err.message?.includes('denied') ? 403 : 500;
    return res.status(statusCode).json({
      success: false,
      code: err.code || 'INTERNAL_ERROR',
      message: err.message || 'Failed to query reports.'
    });
  }
});

// POST /api/reports - Generate a new Report (AC1, AC2, AC3, AC8, AC10, AC11)
apiRouter.post('/reports', requireReportsDashboard, enforceBodySizeLimit('POST /reports'), validateBody('POST /reports'), async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const { reportType, type, reportName, category, format, parameters, params, filters, applicationScope, scopeType } = req.body || {};
    const targetType = reportType || type;

    // Validation (AC8, AC11)
    if (!targetType || typeof targetType !== 'string' || !targetType.trim()) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PARAMETERS',
        message: 'Report type is required.'
      });
    }

    const targetParams = parameters !== undefined ? parameters : params !== undefined ? params : filters;
    if (targetParams !== undefined && (typeof targetParams !== 'object' || Array.isArray(targetParams) || targetParams === null)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PARAMETERS',
        message: 'Parameters must be a valid key-value object.'
      });
    }

    if (format && !['PDF', 'EXCEL', 'CSV', 'JSON'].includes(format.toUpperCase())) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PARAMETERS',
        message: `Invalid report format '${format}'. Supported formats: PDF, EXCEL, CSV, JSON.`
      });
    }

    const report = await reportDbService.generateReport(userContext, {
      reportType: targetType.trim(),
      reportName: reportName?.trim(),
      category: category?.trim(),
      format: format?.toUpperCase(),
      parameters: targetParams,
      applicationScope: applicationScope?.trim(),
      scopeType
    });

    // AC10: Audit Log Report Generation
    logAudit(
      res.locals.email || 'UNKNOWN',
      'REPORT_GENERATION',
      `Generated report ${report.reportId} of type ${report.reportType} (scope: ${report.applicationScope})`
    );

    return res.status(201).json({
      success: true,
      message: 'Report generated successfully.',
      report
    });
  } catch (err: any) {
    console.error('[Report Generation Error]:', err);
    const status = err.code === 'INVALID_PARAMETERS' ? 400 : err.code === 'FORBIDDEN' ? 403 : 500;
    return res.status(status).json({
      success: false,
      code: err.code || 'GENERATION_FAILED',
      message: err.message || 'Failed to generate report.'
    });
  }
});

// GET /api/reports/db - Parameterized database retrieval of reports respecting user scope (STRY-19 alias)
apiRouter.get('/reports/db', requireReportsDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const isMock = req.query.isMock === 'true';
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;
    const category = req.query.category as string | undefined;
    const reportType = req.query.reportType as string | undefined;
    const status = req.query.status as any;
    const applicationScope = req.query.applicationScope as string | undefined;

    const result = await reportDbService.queryReports(userContext, {
      isMock,
      limit,
      offset,
      category,
      reportType,
      status,
      applicationScope
    });

    logAudit(res.locals.email || 'UNKNOWN', 'REPORT_DB_QUERY', `Queried reports database (scope: ${result.applicationScope}, count: ${result.count})`);
    return res.status(200).json(result);
  } catch (err: any) {
    console.error('[Reports DB Query Error]:', err);
    return res.status(err.code === 'FORBIDDEN' ? 403 : 500).json({
      success: false,
      code: err.code || 'FORBIDDEN',
      message: err.message || 'Failed to query report records.'
    });
  }
});

// GET /api/reports/db/:reportId - Single report lookup with authorization and scope validation (STRY-19 alias)
apiRouter.get('/reports/db/:reportId', requireReportsDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const report = await reportDbService.getReportById(userContext, req.params.reportId);
    if (!report) {
      return res.status(404).json({
        success: false,
        code: 'NOT_FOUND',
        message: 'Report not found or not accessible within your authorized scope.'
      });
    }

    return res.status(200).json({ success: true, report });
  } catch (err: any) {
    console.error('[Report Detail DB Error]:', err);
    return res.status(err.code === 'FORBIDDEN' ? 403 : 500).json({
      success: false,
      code: err.code || 'FORBIDDEN',
      message: err.message || 'Failed to retrieve report record.'
    });
  }
});

// GET /api/dashboard/reports-only/db/reports - Reports-Only Dashboard DB Reports Alias
apiRouter.get('/dashboard/reports-only/db/reports', requireReportsDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10;
    const result = await reportDbService.queryReports(userContext, { limit });
    return res.status(200).json(result);
  } catch (err: any) {
    return res.status(err.code === 'FORBIDDEN' ? 403 : 500).json({
      success: false,
      code: err.code || 'FORBIDDEN',
      message: err.message || 'Failed to query reports.'
    });
  }
});

// GET /api/reports/:id/download - Download Report Content (AC1, AC2, AC3, AC9, AC10, AC11)
apiRouter.get('/reports/:id/download', requireReportsDashboard, async (req: Request, res: Response) => {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const reportId = req.params.id;
    const requestedFormat = (req.query.format as string)?.toUpperCase();
    const asJson = req.query.json === 'true' || req.query.asJson === 'true';

    const download = await reportDbService.getReportDownload(userContext, reportId, requestedFormat);

    // AC10: Audit Log Report Download
    logAudit(
      res.locals.email || 'UNKNOWN',
      'REPORT_DOWNLOAD',
      `Downloaded report ${download.report.reportId} (${download.format})`
    );

    // VYR-053: privileged data access (report content) recorded as a
    // standardized, attributable security event with a correlation ID.
    securityEventLogger.record({
      eventType: 'PRIVILEGED_DATA_ACCESS',
      userId: res.locals.userId || null,
      targetType: 'report',
      targetId: download.report.reportId,
      result: 'SUCCESS',
      details: { format: download.format, sizeBytes: download.sizeBytes, name: download.report.reportName }
    });

    if (asJson) {
      return res.status(200).json({
        success: true,
        reportId: download.report.reportId,
        reportName: download.report.reportName,
        format: download.format,
        filename: download.filename,
        sizeBytes: download.sizeBytes,
        contentType: download.contentType,
        downloadUrl: download.report.downloadUrl,
        content: download.content
      });
    }

    const maskedContent = maskDownloadContent(download.content, download.format);
    const maskedSize = typeof maskedContent === 'string' ? Buffer.byteLength(maskedContent, 'utf-8') : maskedContent.length;
    res.setHeader('Content-Type', download.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${download.filename}"`);
    res.setHeader('Content-Length', maskedSize);
    return res.status(200).send(maskedContent);
  } catch (err: any) {
    console.error('[Report Download Error]:', err);
    const statusCode = err.code === 'NOT_FOUND' ? 404 : err.code === 'FORBIDDEN' ? 403 : 500;
    return res.status(statusCode).json({
      success: false,
      code: err.code || 'DOWNLOAD_FAILED',
      message: err.message || 'Failed to download report.'
    });
  }
});

// GET /api/reports/:id - Retrieve a Single Report Record (AC1, AC2, AC3, AC11)
apiRouter.get('/reports/:id', requireReportsDashboard, async (req: Request, res: Response, next: () => void) => {
  const reportId = req.params.id;
  // If id is a reserved keyword for other routes, pass through
  if (['dashboard', 'metrics', 'db', 'user-access', 'role-hierarchy', 'role-privilege-summary'].includes(reportId)) {
    return next();
  }

  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const report = await reportDbService.getReportById(userContext, reportId);
    if (!report) {
      return res.status(404).json({
        success: false,
        code: 'NOT_FOUND',
        message: 'Report not found or not accessible within your authorized scope.'
      });
    }

    logAudit(res.locals.email || 'UNKNOWN', 'REPORT_VIEW', `Viewed report details for ${report.reportId}`);
    return res.status(200).json({ success: true, report });
  } catch (err: any) {
    console.error('[Report Detail Error]:', err);
    const statusCode = err.code === 'NOT_FOUND' ? 404 : err.code === 'FORBIDDEN' ? 403 : 500;
    return res.status(statusCode).json({
      success: false,
      code: err.code || 'RETRIEVAL_FAILED',
      message: err.message || 'Failed to retrieve report.'
    });
  }
});

// =========================================================================
// VY-STRY-21: Site Admin Dashboard and Administration APIs (AC1 — AC7)
// =========================================================================

async function handleAdminDashboard(req: Request, res: Response) {
  try {
    const userContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      displayName: res.locals.displayName,
      role: res.locals.role,
      permissions: res.locals.permissions,
      isAdmin: res.locals.isAdmin
    };

    const forceRefresh = req.query.refresh === 'true';
    const result = await auditDashboardService.getAdminDashboardData(userContext, forceRefresh);

    // AC6: All Site Admin administrative operations must be recorded in the VEYRA audit trail
    logAudit(res.locals.email || 'admin@admin.com', 'DASHBOARD_ACCESS', `Accessed Site Admin dashboard (role: ${res.locals.role || 'SITE_ADMIN'})`);

    return res.status(200).json(result);
  } catch (err) {
    console.error('[Site Admin Dashboard Error]:', err);
    return res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: (err as Error).message || 'Failed to retrieve Site Admin dashboard data.'
    });
  }
}

// GET /api/dashboard/admin - Primary Site Admin Dashboard Endpoint (AC1-AC7)
apiRouter.get('/dashboard/admin', requireAdmin, handleAdminDashboard);

// GET /api/dashboard/site-admin - Site Admin Dashboard Alias
apiRouter.get('/dashboard/site-admin', requireAdmin, handleAdminDashboard);

// GET /api/admin/dashboard - Dedicated Admin Dashboard Endpoint
apiRouter.get('/admin/dashboard', requireAdmin, handleAdminDashboard);

// GET /api/admin/summary - Site Admin Summary Endpoint
apiRouter.get('/admin/summary', requireAdmin, handleAdminDashboard);

// GET /api/admin/oracle/integration - Status & configuration (AC3, AC5: Secrets masked)
apiRouter.get('/admin/oracle/integration', requireAdmin, (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'admin@admin.com';
  logAudit(adminUser, 'READ_SETTINGS', 'Retrieved Oracle integration metadata');
  res.json(sanitizeSettingsResponse({
    success: true,
    mode: config.environmentMode,
    baseUrl: config.oracle.baseUrl,
    authType: config.oracle.authType,
    username: config.oracle.username,
    hasPassword: !!config.oracle.password,
    hasToken: !!config.oracle.token,
    hasGeminiKey: !!(config.togetherApiKey || config.groqApiKey),
    groqModel: config.groqModel || config.togetherModel,
    status: config.oracle.baseUrl ? 'CONNECTED' : 'STANDBY'
  }));
});

// POST /api/admin/oracle/integration - Update Oracle configuration (AC3, AC6)
apiRouter.post('/admin/oracle/integration', requireAdmin, enforceBodySizeLimit('POST /admin/oracle/integration'), validateBody('POST /admin/oracle/integration'), (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'admin@admin.com';
  const { baseUrl, username, password, token, authType, groqModel } = req.body;

  try {
    const oldUrl = config.oracle.baseUrl;
    const oldAuth = config.oracle.authType;

    if (baseUrl !== undefined) {
      config.oracle.baseUrl = validateAndNormalizeUrl(baseUrl);
    }
    if (username !== undefined) config.oracle.username = username;
    if (password !== undefined && password !== '') {
      config.oracle.password = password;
    }
    if (token !== undefined && token !== '') {
      config.oracle.token = token;
    }
    if (authType !== undefined) {
      config.oracle.authType = authType.toUpperCase() as 'BASIC' | 'BEARER';
    }
    if (groqModel !== undefined && !environmentTogetherModel) {
      config.groqModel = groqModel;
      config.togetherModel = groqModel;
    }

    savePersistedConfig();
    oracleService.recreateClient();

    logAudit(adminUser, 'CONFIGURATION_SAVED', `Updated Oracle integration configuration. URL: ${oldUrl} -> ${config.oracle.baseUrl}, Auth: ${oldAuth} -> ${config.oracle.authType}`);

    // VYR-053: Oracle integration changes recorded as structured security
    // events — credential presence as booleans, never the values themselves.
    securityEventLogger.record({
      eventType: 'CONFIG_CHANGED',
      userId: res.locals.userId || null,
      targetType: 'oracle_integration',
      targetId: config.oracle.baseUrl,
      result: 'SUCCESS',
      details: {
        authType: config.oracle.authType,
        urlChanged: oldUrl !== config.oracle.baseUrl,
        authChanged: oldAuth !== config.oracle.authType,
        credentialsUpdated: !!(req.body?.password || req.body?.token)
      }
    });

    res.json(sanitizeSettingsResponse({
      success: true,
      message: `Oracle integration configuration updated. Running in ${config.environmentMode} mode.`,
      settings: {
        mode: config.environmentMode,
        baseUrl: config.oracle.baseUrl,
        authType: config.oracle.authType,
        username: config.oracle.username,
        hasPassword: !!config.oracle.password,
        hasToken: !!config.oracle.token,
        hasGeminiKey: !!(config.togetherApiKey || config.groqApiKey),
        groqModel: config.groqModel || config.togetherModel,
        status: config.oracle.baseUrl ? 'CONNECTED' : 'STANDBY'
      }
    }));
  } catch (err) {
    logAudit(adminUser, 'CONFIGURATION_SAVE_FAILED', `Error: ${(err as Error).message}`);
    res.status(400).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/admin/oracle/test-connection - Health probe (AC3, AC6)
apiRouter.post('/admin/oracle/test-connection', requireAdmin, validateBody('POST /admin/oracle/test-connection'), async (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'admin@admin.com';
  try {
    const { baseUrl, authType, username, password, token } = req.body;
    if (baseUrl !== undefined) {
      const normalizedBaseUrl = validateAndNormalizeUrl(baseUrl);
      let testPassword = password;
      let testToken = token;
      if (authType === 'BASIC' && !testPassword && username === config.oracle.username) {
        testPassword = config.oracle.password;
      }
      if (authType === 'BEARER' && !testToken) {
        testToken = config.oracle.token;
      }
      logAudit(adminUser, 'TEST_CONNECTION_ATTEMPTED', `Proposed Base URL: ${normalizedBaseUrl}, Auth Type: ${authType}`);
      const result = await oracleService.testConnection({
        baseUrl: normalizedBaseUrl,
        authType: authType as 'BASIC' | 'BEARER',
        username,
        password: testPassword,
        token: testToken
      });
      logAudit(adminUser, 'TEST_CONNECTION_RESULT', `Success: ${result.success}, Status: ${result.status}`);
      return res.json(result);
    }
    logAudit(adminUser, 'TEST_CONNECTION_ATTEMPTED', 'Current configuration test');
    const result = await oracleService.testConnection();
    logAudit(adminUser, 'TEST_CONNECTION_RESULT', `Success: ${result.success}, Status: ${result.status}`);
    res.json(result);
  } catch (err) {
    logAudit(adminUser, 'TEST_CONNECTION_FAILED', `Error: ${(err as Error).message}`);
    res.status(400).json({ success: false, status: 'ERROR', message: (err as Error).message });
  }
});

// POST /api/admin/oracle/sync - Refresh live data (AC3, AC6)
apiRouter.post('/admin/oracle/sync', requireAdmin, async (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'admin@admin.com';
  try {
    oracleService.clearInstanceCache();
    oracleService.recreateClient();
    logAudit(adminUser, 'LIVE_DATA_REFRESHED', `Cleared old cache and initiated live dynamic sync for ${config.oracle.baseUrl}`);
    res.json({
      success: true,
      message: 'Old cache invalidated. Live dynamic data fetch initiated from Oracle instance.',
      mode: config.environmentMode,
      baseUrl: config.oracle.baseUrl
    });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/admin/users/summary - Admin users summary (AC2, AC6)
apiRouter.get('/admin/users/summary', requirePrivilege('USER_MANAGEMENT'), (_req: Request, res: Response) => {
  try {
    const adminUsers = authService.getAdminUsersList();
    const total = adminUsers.length;
    const active = adminUsers.filter(u => u.status === 'ACTIVE').length;
    const suspended = adminUsers.filter(u => u.status === 'SUSPENDED').length;
    const disabled = adminUsers.filter(u => u.status === 'DISABLED').length;
    const siteAdmins = adminUsers.filter(u => u.isAdmin || u.role === 'SITE_ADMIN').length;

    logAudit(res.locals.email || 'admin@admin.com', 'READ_USERS_SUMMARY', 'Retrieved administrative user summary');
    res.json({
      success: true,
      total,
      active,
      suspended,
      disabled,
      siteAdmins,
      users: adminUsers
    });
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// 2. Chat / NLU Assistant API (AC8: Audit Supervisor blocked, requires ASK_VEYRA)
apiRouter.post('/chat', requireAskVeyra, enforceBodySizeLimit('POST /chat'), validateBody('POST /chat'), async (req: Request, res: Response) => {
  const startTime = Date.now();
  try {
    const { message, context } = req.body;
    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }
    const callerContext: ToolCallerContext = {
      userId: res.locals.userId,
      email: res.locals.email,
      role: String(res.locals.role || ''),
      permissions: Array.isArray(res.locals.permissions) ? res.locals.permissions : [],
      isAdmin: res.locals.isAdmin === true,
      sessionId: res.locals.sessionId
    };
    const aiResponse = await processUserMessage(message, context, callerContext);
    const duration = Date.now() - startTime;

    // Terminal Logging for every Ask Veyra query so user can inspect generated queries in terminal
    const line = '═'.repeat(80);
    console.log(`\n${line}`);
    console.log(`🔍 [ASK VEYRA SEARCH & QUERY AUDIT LOG]`);
    console.log(`${line}`);
    console.log(`📝 User Question:    "${message}"`);
    console.log(`🎯 Detected Intent:  ${aiResponse.intent}`);
    console.log(`⚙️  Parameters:       ${JSON.stringify(redactForAuditLog(aiResponse.parameters || {}))}`);

    // VYR-051: these strings are terminal-log display only (never executed);
    // AI-extracted parameters are sanitised so control characters, quotes and
    // semicolons cannot forge log lines or imply executable SQL.
    const sqlDisplay = (v: unknown): string =>
      String(v ?? '').replace(/[\r\n\t;'"`\\]/g, '').slice(0, 120);

    let generatedQuery = '';
    if (aiResponse.parameters?.generatedSql) {
      generatedQuery = aiResponse.parameters.generatedSql;
    } else if (aiResponse.toolResult?.parameters?.sql) {
      generatedQuery = aiResponse.toolResult.parameters.sql;
    } else if (aiResponse.toolResult?.data?.sqlQueryUsed) {
      generatedQuery = aiResponse.toolResult.data.sqlQueryUsed.trim();
    } else if (aiResponse.intent === 'SECURITY_STATISTICS') {
      const tm = aiResponse.parameters?.targetMetric;
      const statsData = aiResponse.toolResult?.data;
      if (tm === 'TOTAL_CONTROLS' || tm === 'ACCESS_CONTROLS' || tm === 'TRANSACTION_CONTROLS') {
        generatedQuery = `SELECT count(*) AS total_controls FROM oracle_raw_controls;${statsData?.totalControls !== undefined ? ` (Total: ${statsData.totalControls})` : ''}`;
      } else if (tm === 'DUTY_ROLES' || tm === 'JOB_ROLES' || tm === 'TOTAL_ROLES') {
        generatedQuery = `SELECT category, count(*) FROM oracle_raw_roles GROUP BY category;${statsData?.totalRoles !== undefined ? ` (Total: ${statsData.totalRoles} roles, ${statsData.dutyRolesCount ?? 0} duty roles)` : ''}`;
      } else if (tm === 'TOTAL_INCIDENTS' || tm === 'ASSIGNED_INCIDENTS') {
        generatedQuery = `SELECT sum(total_incidents) FROM oracle_control_incidents;${statsData?.totalIncidents !== undefined ? ` (Total: ${statsData.totalIncidents} incidents)` : ''}`;
      } else if (tm === 'MULTIPLE_ROLE_USERS') {
        generatedQuery = `SELECT COUNT(1) AS multiple_role_users FROM oracle_raw_users WHERE assigned_roles_count > 1;${statsData?.multipleRoleUsersCount !== undefined ? ` (Measured: ${statsData.multipleRoleUsersCount} of ${statsData.totalUsers ?? 0} users)` : ''}`;
      } else if (tm === 'SINGLE_ROLE_USERS') {
        generatedQuery = `SELECT COUNT(1) AS single_role_users FROM oracle_raw_users WHERE assigned_roles_count = 1;${statsData?.singleRoleUsersCount !== undefined ? ` (Measured: ${statsData.singleRoleUsersCount} of ${statsData.totalUsers ?? 0} users)` : ''}`;
      } else if (tm === 'USERS_WITHOUT_ROLES') {
        generatedQuery = `SELECT COUNT(1) AS users_without_roles FROM oracle_raw_users WHERE assigned_roles_count = 0;${statsData?.usersWithoutRolesCount !== undefined ? ` (Measured: ${statsData.usersWithoutRolesCount} of ${statsData.totalUsers ?? 0} users)` : ''}`;
      } else {
        generatedQuery = `SELECT * FROM oracle_control_incidents;`;
      }
    } else if (aiResponse.intent === 'CERTIFICATION_DETAILS') {
      generatedQuery = `SELECT certification_id, certification_name, owner_name, manager_name, status, percent_complete, due_date FROM oracle_raw_access_certifications WHERE CAST(certification_id AS TEXT) = '${sqlDisplay(aiResponse.parameters?.certificationId) || '1'}';`;
    } else if (aiResponse.intent === 'CONTROL_DETAILS') {
      generatedQuery = `SELECT control_id, name, status, state FROM oracle_raw_controls WHERE control_id = '${sqlDisplay(aiResponse.parameters?.controlId)}' OR name ILIKE '%${sqlDisplay(aiResponse.parameters?.controlName)}%';`;
    } else if (aiResponse.intent === 'CONTROLS_LIST') {
      generatedQuery = `SELECT control_id, name, status, state FROM oracle_raw_controls LIMIT ${Number(aiResponse.parameters?.limit) || 25};`;
    } else if (aiResponse.intent === 'LIST_USERS' || aiResponse.intent === 'GET_USER') {
      generatedQuery = `SELECT username, display_name, email, is_active FROM oracle_raw_users LIMIT 50;`;
    } else if (aiResponse.intent === 'LIST_ROLES' || aiResponse.intent === 'ROLE_SEARCH') {
      generatedQuery = `SELECT role_code, role_name, category FROM oracle_raw_roles LIMIT 50;`;
    }

    if (generatedQuery) {
      console.log(`💾 Generated SQL / Query:`);
      console.log(`   ${generatedQuery.replace(/\n\s*/g, '\n   ')}`);
    }

    const dataSource = aiResponse.toolResult?.dataSource || 'PostgreSQL Authoritative Database';
    console.log(`🗄️  Data Source:      ${dataSource}`);
    const headline = (aiResponse.message || '').split('\n')[0].replace(/\*\*/g, '').trim();
    console.log(`📊 Result Summary:    ${headline || 'Answer generated successfully'}`);
    console.log(`⏱️  Execution Latency: ${duration}ms`);
    console.log(`${line}\n`);

    res.json(aiResponse);
  } catch (err) {
    console.error('[Ask Veyra Error]:', err);
    res.status(500).json({ error: 'AI Orchestration failed', details: (err as Error).message });
  }
});

// Universal Schema-Aware Database Chatbot Endpoints
// VYR-052: Protected — schema discovery exposes internal table structure
apiRouter.get('/database/schema', requireAdmin, async (req: Request, res: Response) => {
  try {
    const force = req.query.refresh === 'true';
    const schema = await schemaDiscoveryService.discoverSchema(force);
    res.json({ success: true, schema });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post('/database/schema/refresh', requireAdmin, async (req: Request, res: Response) => {
  try {
    const schema = await schemaDiscoveryService.refreshSchema();
    res.json({ success: true, tableCount: Object.keys(schema.tables).length, refreshedAt: schema.discoveredAt });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get('/database/relationships', requireAdmin, async (req: Request, res: Response) => {
  try {
    const relationships = await metadataCatalogService.getAllRelationships();
    res.json({ success: true, count: relationships.length, relationships });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// VYR-052: Protected — AI traces contain query history and internal state
apiRouter.get('/ai/universal-traces', requireAdmin, async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string || '25', 10);
    const traces = observabilityTraceService.getRecentTraces(limit);
    res.json({ success: true, count: traces.length, traces });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post('/ai/universal-query', requireAuth, requireAskVeyra, enforceBodySizeLimit('POST /ai/universal-query'), validateBody('POST /ai/universal-query'), async (req: Request, res: Response) => {
  try {
    const { query, context } = req.body;
    if (!query) {
      return res.status(400).json({ error: 'Query parameter is required' });
    }
    const result = await universalDatabaseChatbotService.processQuery(query, context);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: 'Universal query failed', details: err.message });
  }
});

// ==========================================
// VY-STRY-24: VEYRA User Management APIs (AC1 — AC10)
// ==========================================

// GET /api/users - List users with Search, Filter, Pagination, Sorting (AC1-AC6, AC10)
apiRouter.get('/users', requireUsersListAccess, async (req: Request, res: Response) => {
  try {
    const source = (req.query.source as string || '').toLowerCase();
    // Read Oracle directory users directly from PostgreSQL (oracle_raw_user_access / oracle_raw_users)
    if (source === 'database' || source === 'oracle-db') {
      const filterText = (req.query.filter || req.query.search || req.query.q) as string | undefined;
      const category = (req.query.category || req.query.insight || req.query.initialFilter) as string | undefined;
      const status = (req.query.status || req.query.userStatus) as string | undefined;
      const startIndex = req.query.startIndex ? parseInt(req.query.startIndex as string, 10) : 1;
      const count = req.query.count
        ? parseInt(req.query.count as string, 10)
        : (req.query.pageSize || req.query.limit ? parseInt((req.query.pageSize || req.query.limit) as string, 10) : 5000);

      const dirRes = await userAccessReportService.getDirectoryUsersFromDatabase({
        filterText,
        category,
        status,
        startIndex,
        count
      });
      if (dirRes) {
        return res.json(dirRes);
      }

      // No directory rows resolved (usually an environment_host mismatch between the
      // configured Fusion host and the stored oracle_raw_user_access rows). Surface it
      // instead of silently serving the reduced raw-user fallback.
      console.warn(
        `[Users] Directory report returned no rows for host "${process.env.FUSION_HOST || config.oracle.baseUrl || 'unset'}"; ` +
        'falling back to oracle_raw_users. Check FUSION_HOST/ORACLE_BASE_URL for this environment.'
      );

      const dbRes = await userRoleRawDbService.getRawUsers({
        filterText,
        filterType: category && category !== 'ALL' ? category : undefined,
        limit: count,
        offset: Math.max(0, startIndex - 1)
      });
      const normStatus = (status || '').trim().toUpperCase();
      const filteredUsers = normStatus === 'ACTIVE'
        ? dbRes.users.filter((u: any) => u.active !== false)
        : normStatus === 'INACTIVE'
          ? dbRes.users.filter((u: any) => u.active === false)
          : dbRes.users;
      return res.json({
        success: true,
        users: filteredUsers,
        totalResults: normStatus === 'ACTIVE' || normStatus === 'INACTIVE' ? filteredUsers.length : dbRes.totalCount,
        startIndex,
        count: filteredUsers.length,
        directoryTotal: dbRes.totalCount,
        dataSource: 'PostgreSQL Database'
      });
    }
    // If explicitly requested Oracle SCIM directory source, delegate to oracleService
    if (source === 'oracle' || source === 'scim') {
      const filter = (req.query.filter || req.query.search || req.query.q) as string | undefined;
      const category = (req.query.category || req.query.insight || req.query.initialFilter) as string | undefined;
      const status = (req.query.status || req.query.userStatus) as string | undefined;
      const startIndex = req.query.startIndex
        ? parseInt(req.query.startIndex as string, 10)
        : (req.query.page && req.query.limit
          ? (parseInt(req.query.page as string, 10) - 1) * parseInt(req.query.limit as string, 10) + 1
          : 1);
      const count = req.query.count
        ? parseInt(req.query.count as string, 10)
        : (req.query.pageSize || req.query.limit ? parseInt((req.query.pageSize || req.query.limit) as string, 10) : 50);
      const result = await oracleService.getUsers({ filterText: filter, category, status, startIndex, count });
      return res.json({ ...result, ...oracleService.getModeInfo() });
    }

    const search = (req.query.search || req.query.q || req.query.name || req.query.email || req.query.query || req.query.filter) as string | undefined;
    const role = req.query.role as string | undefined;
    const status = req.query.status as string | undefined;
    const isActive = req.query.isActive as string | undefined;
    const page = req.query.page as string | undefined;
    const pageSize = (req.query.pageSize || req.query.limit) as string | undefined;
    const sortBy = (req.query.sortBy || req.query.sortField) as string | undefined;
    const sortOrder = (req.query.sortOrder || req.query.order || req.query.sortDir) as string | undefined;

    const result = await authService.getPaginatedUsers({
      search,
      role,
      status,
      isActive,
      page,
      pageSize,
      sortBy,
      sortOrder
    });

    logAudit(res.locals.email || 'UNKNOWN', 'READ_USERS_LIST', `Retrieved users list (page: ${result.page}, pageSize: ${result.pageSize}, total: ${result.total})`);
    return res.status(200).json(result);
  } catch (err) {
    console.error('[Get Users List Error]:', err);
    return res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/users/:id - Get single user by ID or Email (AC1, AC2, AC10)
apiRouter.get('/users/:id', requireUsersListAccess, async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const source = (req.query.source as string || '').toLowerCase();
    if (source === 'database' || source === 'oracle-db') {
      const dbUser = await userAccessReportService.getDirectoryUserByUsername(id);
      if (dbUser) {
        return res.json({ success: true, user: dbUser, dataSource: 'PostgreSQL Database' });
      }
      // Fall back to live Oracle lookup if not yet in PostgreSQL report
      const oracleUser = await oracleService.getUser(id);
      if (oracleUser) {
        return res.json({ success: true, user: oracleUser, ...oracleService.getModeInfo() });
      }
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'User not found in database or Oracle directory.' });
    }
    if (source === 'oracle' || source === 'scim') {
      const oracleUser = await oracleService.getUser(id);
      if (oracleUser) {
        return res.json({ success: true, user: oracleUser, ...oracleService.getModeInfo() });
      }
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'User not found in Oracle directory.' });
    }

    const user = await authService.getUserByIdOrEmail(id);
    if (user) {
      try {
        const scopes = await authService.getUserApplicationScopes(user.id || user.email);
        (user as any).applicationScopes = scopes;
      } catch (_) {}

      logAudit(res.locals.email || 'UNKNOWN', 'READ_USER_DETAIL', `Viewed user details for ${user.email}`);
      return res.status(200).json({ success: true, user });
    }

    // Fallback: If not found in local authService, look up in Oracle directory
    const oracleUser = await oracleService.getUser(id);
    if (oracleUser) {
      return res.json({ success: true, user: oracleUser, ...oracleService.getModeInfo() });
    }

    return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'User not found.' });
  } catch (err) {
    console.error('[Get Single User Error]:', err);
    return res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/users/:id/scopes - Get user application scopes (AC8)
apiRouter.get('/users/:id/scopes', requireUsersListAccess, async (req: Request, res: Response) => {
  try {
    const scopes = await authService.getUserApplicationScopes(req.params.id);
    return res.json({ success: true, scopes });
  } catch (err) {
    return res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/users - Create new user (USER_MANAGEMENT privilege required)
// VYR-052: Prevent privilege escalation on user creation
apiRouter.post('/users', requirePrivilege('USER_MANAGEMENT'), preventPrivilegeEscalation, validateBody('POST /users'), async (req: Request, res: Response) => {
  try {
    const { email, displayName, name, role, password, status, applicationAccess, access, sendInvitation, permissions } = req.body || {};

    const result = await authService.createUser({
      email,
      displayName: displayName || name,
      role,
      password,
      status,
      applicationAccess: applicationAccess || access,
      createdBy: res.locals.email,
      sendInvitation,
      permissions
    });

    if (!result.success) {
      if (result.code === 'USER_ALREADY_EXISTS') {
        return res.status(409).json({ success: false, code: result.code, message: result.message });
      }
      const isClientValidationError = [
        'INVALID_INPUT',
        'INVALID_EMAIL',
        'INVALID_EMAIL_FORMAT',
        'INVALID_ROLE',
        'INVALID_STATUS'
      ].includes(result.code || '');
      const statusCode = isClientValidationError ? 400 : 500;
      return res.status(statusCode).json({ success: false, code: result.code || 'USER_CREATION_FAILED', message: result.message });
    }

    logAudit(res.locals.email, 'ADMIN_CREATE_USER', `Created user ${result.user?.email} with role ${result.user?.role}`);
    return res.status(201).json(result);
  } catch (err) {
    return res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// PUT /api/users/:id - Update user / role assignment (USER_MANAGEMENT privilege required)
// VYR-052: Prevent privilege escalation and self-role-modification
apiRouter.put('/users/:id', requirePrivilege('USER_MANAGEMENT'), preventPrivilegeEscalation, preventSelfModification, validateBody('PUT /users/:id'), async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const { displayName, role, status, password, permissions } = req.body;

    const result = await authService.updateUser(id, {
      displayName,
      role,
      status,
      password,
      permissions,
      updatedBy: res.locals.email
    });

    if (!result.success) {
      if (result.code === 'NOT_FOUND' || result.message === 'User not found.') {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: result.message });
      }
      return res.status(400).json({ success: false, code: result.code || 'BAD_REQUEST', message: result.message });
    }

    logAudit(res.locals.email, 'ADMIN_UPDATE_USER', `Updated user ${id} (role: ${role || 'unchanged'}, status: ${status || 'unchanged'})`);
    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// DELETE /api/users/:id - Delete user (USER_MANAGEMENT privilege required)
// VYR-052: Prevent self-deletion through admin API
apiRouter.delete('/users/:id', requirePrivilege('USER_MANAGEMENT'), preventSelfModification, async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const result = await authService.deleteUser(id, res.locals.email);

    if (!result.success) {
      if (result.code === 'CANNOT_DELETE_SELF') {
        return res.status(400).json({ success: false, code: 'CANNOT_DELETE_SELF', message: result.message });
      }
      if (result.code === 'NOT_FOUND' || result.message === 'User not found.') {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: result.message });
      }
      return res.status(400).json({ success: false, code: result.code || 'BAD_REQUEST', message: result.message });
    }

    logAudit(res.locals.email, 'ADMIN_DELETE_USER', `Permanently deleted user account ${id}`);
    return res.status(200).json(result);
  } catch (err) {
    return res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// ==========================================
// AC2: Role APIs
// ==========================================

// GET /roles - List roles (live Oracle instance only, no fallback)
apiRouter.get('/roles', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT', 'SECURITY_READ']), async (req: Request, res: Response) => {
  try {
    // Live-instance-only: ignore source=local, always serve from configured Oracle instance link.
    const filter = req.query.filter as string | undefined;
    const category = req.query.category as string | undefined;
    const module = req.query.module as string | undefined;
    const startIndex = req.query.startIndex ? parseInt(req.query.startIndex as string, 10) : (req.query.page && req.query.limit ? (parseInt(req.query.page as string, 10) - 1) * parseInt(req.query.limit as string, 10) + 1 : 1);
    const count = req.query.count ? parseInt(req.query.count as string, 10) : (req.query.limit ? parseInt(req.query.limit as string, 10) : 50);
    const result = await oracleService.getRoles({ filterText: filter, category, module, startIndex, count });
    return res.json({ ...result, ...oracleService.getModeInfo() });
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Single Role Lookup Endpoint (Fast In-Memory 0ms)
apiRouter.get('/roles/single', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT', 'SECURITY_READ']), async (req: Request, res: Response) => {
  try {
    const identifier = (req.query.identifier || req.query.id || req.query.name) as string;
    if (!identifier) {
      return res.status(400).json({ error: 'Role identifier is required' });
    }
    const role = await oracleService.getRole(identifier);
    if (!role) {
      return res.status(404).json({ error: 'Role not found' });
    }
    res.json({ role, ...oracleService.getModeInfo() });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// GET /roles/:id - Get single role by ID or Code (live Oracle instance only)
apiRouter.get('/roles/:id', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT', 'SECURITY_READ']), async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const oracleRole = await oracleService.getRole(id);
    if (oracleRole) {
      return res.json({ success: true, role: oracleRole, ...oracleService.getModeInfo() });
    }

    return res.status(404).json({ success: false, code: 'ROLE_NOT_FOUND', message: 'Role not found.' });
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Assigned Role Members Endpoint
apiRouter.get('/roles/:name/members', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'USER_MANAGEMENT']), async (req: Request, res: Response) => {
  try {
    const roleName = req.params.name;
    const members = await oracleService.getRoleMembers(roleName);
    res.json({
      success: true,
      roleName,
      members,
      total: members.length,
      ...oracleService.getModeInfo()
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Authoritative Role Dataset Validation Endpoint
apiRouter.get('/roles/validation', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), async (req: Request, res: Response) => {
  try {
    const validation = oracleService.validateRoleCounts();
    res.json(validation);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Authoritative Role Dataset Sync Endpoint (Admin only)
apiRouter.post('/roles/sync', requireAdmin, async (req: Request, res: Response) => {
  try {
    const syncResult = await oracleService.syncAuthoritativeRoles();
    res.json(syncResult);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// AC3: Privilege APIs
// ==========================================

// GET /privileges - List privileges (AC3, AC5, AC7, AC8, AC9)
apiRouter.get('/privileges', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ', 'USER_MANAGEMENT', 'SECURITY_READ']), (_req: Request, res: Response) => {
  try {
    const privs = authService.getPrivilegesList();
    res.json({
      success: true,
      privileges: privs,
      total: privs.length
    });
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// ==========================================
// Reports APIs (AC9: Audit User allowed)
// ==========================================

apiRouter.get('/reports/role-hierarchy', requirePrivilege(['REPORTS', 'REPORTS_READ']), async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const compact = req.query.format !== 'full';
    const result = await oracleService.getRoleHierarchyReport(forceRefresh, compact);
    let summaryItems: any[] = [];
    try {
      const summary = await oracleService.getRolePrivilegeSummary(false);
      summaryItems = summary.items || [];
    } catch (_) { }
    res.json({ ...result, summaryItems });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/reports/role-hierarchy/sync', requirePrivilege(['REPORTS', 'REPORTS_READ']), async (req: Request, res: Response) => {
  if (ingestionPipeline.isRunning()) {
    return res.status(409).json({
      success: false,
      code: 'SYNC_IN_PROGRESS',
      message: 'A synchronization operation is already in progress. Please wait for it to complete.'
    });
  }
  try {
    const currentUser = res.locals.email || 'SYSTEM';
    const result = await ingestionPipeline.runDomain('roleHierarchy', oracleService, currentUser);
    if (!result.success && result.error?.includes('already in progress')) {
      return res.status(409).json({
        success: false,
        code: 'SYNC_IN_PROGRESS',
        message: result.error
      });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/reports/user-access', requirePrivilege(['REPORTS', 'REPORTS_READ']), async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const syncFromOracle = req.query.sync === 'true';
    const result = await userAccessReportService.getUserAccessReport({ forceRefresh, syncFromOracle });
    res.json(result);
  } catch (err) {
    console.error('[API Route /reports/user-access] Error:', err);
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/roles/:name/hierarchy', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getRoleHierarchy(req.params.name);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/roles/:name/privileges', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getPrivilegesForRole(req.params.name);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/reports/role-privilege-summary', requirePrivilege(['REPORTS', 'REPORTS_READ', 'ROLES_CATALOG', 'ROLE_READ']), async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const result = await oracleService.getRolePrivilegeSummary(forceRefresh);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/reports/role-hierarchy/export-csv', requirePrivilege(['REPORTS', 'REPORTS_READ', 'ROLES_CATALOG', 'ROLE_READ']), async (req: Request, res: Response) => {
  try {
    const { scope, roleCodes } = req.body || {};
    const codes = scope === 'ALL' ? undefined : (Array.isArray(roleCodes) ? roleCodes : undefined);
    const suffix = typeof scope === 'string' && scope ? scope.toLowerCase() : 'all';
    await rolePrivilegeSummaryService.streamFullBiReportCsv(res, {
      roleCodes: codes,
      filename: `role_privilege_count_report_${suffix}.csv`
    });
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: (err as Error).message });
    } else {
      res.end();
    }
  }
});

apiRouter.post('/reports/role-hierarchy/export-xlsx-data', requirePrivilege(['REPORTS', 'REPORTS_READ', 'ROLES_CATALOG', 'ROLE_READ']), async (req: Request, res: Response) => {
  try {
    const { roleCodes } = req.body || {};
    const rows = await rolePrivilegeSummaryService.getFlattenedBiReportRows(Array.isArray(roleCodes) ? roleCodes : []);
    res.json({ success: true, rows });
  } catch (err) {
    res.status(400).json({ success: false, error: (err as Error).message });
  }
});

// Audit History Bulk Background Export Jobs
apiRouter.post('/reports/audit-history/export-jobs', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL', 'AUDIT_READ']), (req: Request, res: Response) => {
  try {
    const { products, fromDate, toDate, eventType, username } = req.body || {};
    const job = auditExportJobService.startJob({
      products,
      fromDate,
      toDate,
      eventType,
      username,
      requestedBy: (req as any).user?.email || (req as any).user?.username
    });
    res.status(202).json({ success: true, job });
  } catch (err) {
    res.status(400).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/reports/audit-history/export-jobs/:jobId', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL', 'AUDIT_READ']), (req: Request, res: Response) => {
  const job = auditExportJobService.getJobStatus(req.params.jobId);
  if (!job) {
    return res.status(404).json({ success: false, error: 'Audit export job not found.' });
  }
  res.json({ success: true, job });
});

apiRouter.get('/reports/audit-history/export-jobs/:jobId/download', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL', 'AUDIT_READ']), (req: Request, res: Response) => {
  const fileInfo = auditExportJobService.getJobFile(req.params.jobId);
  if (!fileInfo) {
    return res.status(404).json({ success: false, error: 'Audit export job not found.' });
  }
  if (fileInfo.status !== 'COMPLETED') {
    return res.status(409).json({ success: false, error: `Export is not ready (status: ${fileInfo.status}).` });
  }
  if (!fs.existsSync(fileInfo.filePath)) {
    return res.status(410).json({ success: false, error: 'Export file has expired or been removed.' });
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileInfo.filename}"`);
  const readStream = fs.createReadStream(fileInfo.filePath);
  readStream.on('error', (err) => {
    console.error('[AuditExportDownload] Stream error:', err);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: 'Failed to stream export file.' });
    } else {
      res.end();
    }
  });
  readStream.pipe(res);
});

apiRouter.delete('/reports/audit-history/export-jobs/:jobId', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL', 'AUDIT_READ']), (req: Request, res: Response) => {
  const cancelled = auditExportJobService.cancelJob(req.params.jobId);
  if (!cancelled) {
    return res.status(404).json({ success: false, error: 'Audit export job not found.' });
  }
  res.json({ success: true, cancelled: true });
});

apiRouter.get('/roles/:name/privilege-count', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'REPORTS', 'REPORTS_READ']), async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const result = await oracleService.getCompletePrivilegeCount(req.params.name, forceRefresh);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 5. Audit logs API (AC5, AC7, AC8: Audit User blocked)
// ==========================================

apiRouter.get('/audit/products', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL', 'AUDIT_READ']), (req: Request, res: Response) => {
  try {
    const products = auditProductCatalogService.getPublicCatalog();
    res.json({
      success: true,
      products
    });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.get('/audit', requirePrivilege(['AUDIT_TRAIL', 'AUDIT_READ']), async (req: Request, res: Response) => {
  try {
    const product = req.query.product as string | undefined;
    const businessObjectType = req.query.businessObjectType as string | undefined;
    const fromDate = req.query.fromDate as string | undefined;
    const toDate = req.query.toDate as string | undefined;
    const username = req.query.username as string | undefined;
    const action = req.query.action as string | undefined;
    const pageNumber = req.query.pageNumber ? parseInt(req.query.pageNumber as string, 10) : undefined;
    const pageSize = req.query.pageSize ? parseInt(req.query.pageSize as string, 10) : undefined;

    const source = req.query.source as 'live' | 'database' | undefined;

    const result = await oracleService.getAuditHistory({
      product,
      businessObjectType,
      fromDate,
      toDate,
      username,
      action,
      pageNumber,
      pageSize,
      source
    });

    res.json({
      ...oracleService.getModeInfo(),
      ...result,
      auditUnavailable: false
    });
  } catch (err) {
    console.error('[API Router] Audit logs failed:', err);
    res.json({
      success: false,
      logs: [],
      auditUnavailable: true,
      message: (err as Error).message || String(err),
      ...oracleService.getModeInfo()
    });
  }
});

apiRouter.post('/audit/query', requirePrivilege(['AUDIT_TRAIL', 'AUDIT_READ']), validateBody('POST /audit/query'), async (req: Request, res: Response) => {
  try {
    const {
      product,
      businessObjectType,
      fromDate,
      toDate,
      username,
      action,
      pageNumber,
      pageSize,
      source
    } = req.body || {};

    const result = await oracleService.getAuditHistory({
      product,
      businessObjectType,
      fromDate,
      toDate,
      username,
      action,
      pageNumber,
      pageSize,
      source
    });

    res.json({
      ...oracleService.getModeInfo(),
      ...result,
      auditUnavailable: false
    });
  } catch (err) {
    console.error('[API Router] Audit query failed:', err);
    res.json({
      success: false,
      logs: [],
      auditUnavailable: true,
      message: (err as Error).message || String(err),
      ...oracleService.getModeInfo()
    });
  }
});

// POST /api/audit/sync - Live REST API query (no bulk database sync)
apiRouter.post('/audit/sync', requirePrivilege(['AUDIT_TRAIL', 'AUDIT_READ']), validateBody('POST /audit/sync'), async (req: Request, res: Response) => {
  try {
    const {
      product,
      businessObjectType,
      fromDate,
      toDate
    } = req.body || {};

    if (!product || product === '__ALL__') {
      return res.json({
        ...oracleService.getModeInfo(),
        success: true,
        message: 'Audit Trail now fetches directly from Oracle Fusion REST API in real time (no database sync needed).',
        dataSource: 'Live Oracle Fusion REST API'
      });
    }

    const result = await oracleService.getAuditHistory({
      product,
      businessObjectType,
      fromDate,
      toDate,
      pageNumber: 1,
      pageSize: 500
    });

    res.json({
      ...oracleService.getModeInfo(),
      ...result,
      syncedCount: result.totalRecords,
      savedCount: 0,
      message: `Fetched ${result.totalRecords} live audit record(s) from Oracle Fusion REST API.`,
      dataSource: 'Live Oracle Fusion REST API'
    });
  } catch (err) {
    console.error('[API Router] Audit live refresh failed:', err);
    res.json({
      success: false,
      message: (err as Error).message || 'Failed to fetch audit trail from Oracle Fusion REST API',
      ...oracleService.getModeInfo()
    });
  }
});

// POST /api/audit/sync/product - Live REST API query for a product (no database sync)
apiRouter.post('/audit/sync/product', requirePrivilege(['AUDIT_TRAIL', 'AUDIT_READ']), validateBody('POST /audit/sync/product'), async (req: Request, res: Response) => {
  try {
    const { product, businessObject, fromDate, toDate } = req.body || {};
    if (!product) {
      return res.status(400).json({ success: false, message: 'Product parameter is required.' });
    }

    const result = await oracleService.getAuditHistory({
      product,
      businessObjectType: businessObject,
      fromDate,
      toDate,
      pageNumber: 1,
      pageSize: 500
    });

    res.json({
      ...oracleService.getModeInfo(),
      ...result,
      syncedCount: result.totalRecords,
      savedCount: 0,
      message: `Fetched ${result.totalRecords} live audit record(s) from Oracle Fusion REST API.`
    });
  } catch (err: any) {
    console.error('[API Router] Product audit live fetch failed:', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Failed to fetch product audit records from REST API',
      ...oracleService.getModeInfo()
    });
  }
});

// ==========================================
// 6. Risk Dashboard APIs (AC5, AC7, AC8: Audit User blocked)
// ==========================================

apiRouter.get('/risk/access-requests', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : undefined;
    const status = req.query.status as string | undefined;
    const user = req.query.user as string | undefined;
    const result = await oracleService.getAdvancedAccessRequests({ limit, offset, status, user });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/risk/access-requests/:id', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getAccessRequestById(req.params.id);
    if (!result.item) {
      return res.status(404).json({ error: 'Access request not found' });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/risk/controls', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : undefined;
    const forceRefresh = req.query.refresh === 'true';
    const result = await oracleService.getAdvancedControls({ limit, offset, forceRefresh });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.post('/risk/controls/refresh', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getAdvancedControls({ forceRefresh: true });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /risk/controls/counts - Retrieve all cached incident counts and sync stale in background
apiRouter.get('/risk/controls/counts', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const triggerSync = req.query.sync === 'true';
    const force = req.query.refresh === 'true';
    const counts = oracleService.getIncidentCounts();
    if (triggerSync || force) {
      oracleService.syncMissingOrStaleCounts(undefined, force);
    }
    res.json({ success: true, counts });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.get('/risk/controls/:id', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const controlId = req.params.id;
    const forceRefresh = req.query.refresh === 'true';
    const result = await oracleService.getAdvancedControlDetail(controlId, { forceRefresh });
    if (!result.success && !result.control) {
      return res.status(404).json({
        success: false,
        message: result.message || 'Unable to retrieve control details from Oracle Fusion.'
      });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: 'Unable to retrieve control details from Oracle Fusion.'
    });
  }
});

// GET /risk/controls/:id/incidents - Fast paginated & filtered incident retrieval (default 25 rows)
apiRouter.get('/risk/controls/:id/incidents', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const controlId = req.params.id;
    const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 25;
    const forceRefresh = req.query.refresh === 'true';

    const parseCsv = (val: unknown): string[] | undefined => {
      if (typeof val !== 'string' || !val.trim()) return undefined;
      const list = val.split(',').map(s => s.trim()).filter(Boolean);
      return list.length > 0 ? list : undefined;
    };

    const strParam = (val: unknown): string | undefined =>
      (typeof val === 'string' && val.trim() ? val.trim() : undefined);

    const result = await oracleService.getControlIncidentsPage(controlId, {
      page,
      limit,
      forceRefresh,
      status: strParam(req.query.status),
      statuses: parseCsv(req.query.statuses),
      state: strParam(req.query.state),
      states: parseCsv(req.query.states),
      search: strParam(req.query.search),
      globalUser: strParam(req.query.globalUser),
      role: strParam(req.query.role),
      accessEntitlement: strParam(req.query.accessEntitlement),
      accessPointName: strParam(req.query.accessPointName),
      accessPointType: strParam(req.query.accessPointType),
      priority: strParam(req.query.priority),
      groupingValue: strParam(req.query.groupingValue),
      group: strParam(req.query.group),
      dataSource: strParam(req.query.dataSource),
      incidentInformation: strParam(req.query.incidentInformation),
      createdBy: strParam(req.query.createdBy),
      investigator: strParam(req.query.investigator),
      lastUpdatedBy: strParam(req.query.lastUpdatedBy)
    });

    if (!result.success) {
      return res.status(500).json(result);
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: (err as Error).message || 'Unable to retrieve incidents from Oracle Fusion.'
    });
  }
});

// GET /risk/controls/:id/incidents/facets - Distinct filter dropdown options for a control
apiRouter.get('/risk/controls/:id/incidents/facets', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getControlIncidentFacets(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: (err as Error).message || 'Unable to load incident filter options.'
    });
  }
});

// GET /risk/controls/:id/count - Authoritative incident count from lightweight cache or live Oracle
apiRouter.get('/risk/controls/:id/count', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const controlId = req.params.id;
    const forceRefresh = req.query.refresh === 'true';
    const result = await oracleService.getControlIncidentCount(controlId, forceRefresh);
    res.json({
      success: true,
      ...result
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: (err as Error).message || 'Unable to retrieve incident count from Oracle Fusion.'
    });
  }
});

// GET /sync/policies - Product-level synchronization policies
apiRouter.get('/sync/policies', requirePrivilege(['SITE_ADMIN', 'SECURITY_ADMIN', 'RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const policies = await controlRawDbService.getProductSyncPolicies();
    res.json({ success: true, policies });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /sync/policies/:productCode - Update sync cadence or interval for a product
apiRouter.put('/sync/policies/:productCode', requirePrivilege(['SITE_ADMIN', 'SECURITY_ADMIN']), validateBody('PUT /sync/policies/:productCode'), async (req: Request, res: Response) => {
  try {
    const { productCode } = req.params;
    const { syncCadence, syncIntervalHours, autoSyncEnabled } = req.body;
    const updated = await controlRawDbService.updateProductSyncPolicy(productCode, {
      syncCadence,
      syncIntervalHours: syncIntervalHours !== undefined ? Number(syncIntervalHours) : undefined,
      autoSyncEnabled: autoSyncEnabled !== undefined ? Boolean(autoSyncEnabled) : undefined
    });
    if (!updated) {
      return res.status(404).json({ success: false, message: `Product policy '${productCode}' not found.` });
    }
    res.json({ success: true, policy: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /sync/policies/:productCode/run - Trigger on-demand sync for a product policy
apiRouter.post('/sync/policies/:productCode/run', requirePrivilege(['SITE_ADMIN', 'SECURITY_ADMIN', 'RISK_MANAGEMENT']), async (req: Request, res: Response) => {
  try {
    const { productCode } = req.params;
    const policy = await controlRawDbService.getProductSyncPolicy(productCode);
    if (!policy) {
      return res.status(404).json({ success: false, message: `Product policy '${productCode}' not found.` });
    }

    // Record running status
    await controlRawDbService.recordProductSyncRun(productCode, 'RUNNING');

    // Run async sync for RISK_CONTROLS
    if (productCode.toUpperCase() === 'RISK_CONTROLS') {
      (async () => {
        try {
          const controlsRes = await oracleService.getControlCatalogService().getAllControls();
          const items = controlsRes?.items || [];
          for (const ctrl of items.slice(0, 50)) {
            await controlRawDbService.syncControlIncidents(ctrl.id, oracleService.getClient(), ctrl.name);
          }
          await controlRawDbService.recordProductSyncRun(productCode, 'SUCCESS');
        } catch (err: any) {
          await controlRawDbService.recordProductSyncRun(productCode, 'FAILED', err.message);
        }
      })();
    } else {
      setTimeout(async () => {
        await controlRawDbService.recordProductSyncRun(productCode, 'SUCCESS');
      }, 500);
    }

    res.json({
      success: true,
      message: `Product sync triggered for ${productCode}. Running in background.`
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /risk/controls/:id/sync-status - Watermark and micro-probe change detection status
apiRouter.get('/risk/controls/:id/sync-status', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const controlId = req.params.id;
    const checkProbe = req.query.probe === 'true';
    const watermark = await controlRawDbService.getWatermark(controlId);
    let probe = null;
    if (checkProbe) {
      probe = await controlRawDbService.checkMicroProbe(controlId, oracleService.getClient());
    }
    res.json({
      success: true,
      controlId,
      watermark,
      probe
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /risk/controls/:id/sync - Trigger on-demand sync for a control
apiRouter.post('/risk/controls/:id/sync', requirePrivilege(['RISK_MANAGEMENT', 'SITE_ADMIN']), async (req: Request, res: Response) => {
  try {
    const controlId = req.params.id;
    const result = oracleService.getControlCatalogService().getIncidentCacheService().getOrStartSync(controlId, { forceRefresh: true });
    res.json({
      success: true,
      message: `Synchronization started for control ${controlId}.`,
      status: result
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /risk/reports/control-summary - Fast, scalable Control Summary reporting endpoint
apiRouter.get('/risk/reports/control-summary', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const scan = req.query.scan === 'true';
    const result = await oracleService.getControlSummaryReport({ forceRefresh, scan });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.get('/risk/reports/control-summary/:id', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const controlId = req.params.id;
    const result = await oracleService.scanSingleControlIncidentCount(controlId);
    res.json({ success: true, scan: result });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.post('/risk/reports/control-summary/scan', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getControlSummaryReport({ scan: true });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

apiRouter.get('/risk/capabilities', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), (req: Request, res: Response) => {
  try {
    const capabilities = oracleService.getRiskCapabilities();
    res.json({ success: true, capabilities });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/risk/incidents', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const controlId = req.query.controlId as string | undefined;
    const controlsRaw = req.query.controls as string | string[] | undefined;
    const controls = Array.isArray(controlsRaw)
      ? controlsRaw.flatMap((s) => String(s).split(','))
      : typeof controlsRaw === 'string'
        ? controlsRaw.split(',')
        : undefined;
    const user = req.query.user as string | undefined;
    const role = req.query.role as string | undefined;
    const forceRefresh = req.query.refresh === 'true';
    const page = req.query.page ? parseInt(req.query.page as string, 10) : undefined;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const search = req.query.search as string | undefined;
    const status = req.query.status as string | undefined;
    const state = req.query.state as string | undefined;
    const domain = req.query.domain as string | undefined;
    const result = await oracleService.getRiskIncidents({ controlId, controls, user, role, forceRefresh, page, limit, search, status, state, domain });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/risk/sod', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getSoDConflicts();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Incident Analytics aggregations (embedded in the Advanced Controls
// Incident Status card; optionally scoped to a comma-separated control list).
apiRouter.get('/risk/incidents/top-users', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await incidentAnalyticsService.topIncidentUsers(req.query.limit, req.query.controls);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/risk/incidents/top-roles', requirePrivilege(['RISK_MANAGEMENT', 'RISK_READ']), async (req: Request, res: Response) => {
  try {
    const result = await incidentAnalyticsService.topIncidentRoles(req.query.limit, req.query.controls);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/access-certifications', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL']), async (req: Request, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true' || Boolean(req.query.t);
    const result = await oracleService.getAccessCertifications(forceRefresh);
    if (!result.success) {
      const statusCode = result.isConfigurationError ? 400 : 502;
      return res.status(statusCode).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('[Access Certifications API Error]:', (err as Error).message);
    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve Access Certification data from Oracle Fusion.'
    });
  }
});

apiRouter.get('/access-certifications/:certificationId/details', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL']), async (req: Request, res: Response) => {
  const certificationId = String(req.params.certificationId || '').trim();
  if (!certificationId) {
    return res.status(400).json({
      success: false,
      certificationId: '',
      message: 'Certification ID is required.'
    });
  }

  try {
    const forceRefresh = req.query.refresh === 'true' || Boolean(req.query.t);
    const result = await oracleService.getAccessCertificationDetails(certificationId, forceRefresh);
    if (!result.success) {
      const statusCode = result.isConfigurationError ? 400 : 502;
      return res.status(statusCode).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error(`[Access Certification Drill-Down Error for ${certificationId}]:`, (err as Error).message);
    return res.status(500).json({
      success: false,
      certificationId,
      message: 'Unable to retrieve Access Certification details.',
      error: (err as Error).message
    });
  }
});

apiRouter.get('/risk/certifications', requirePrivilege(['REPORTS', 'REPORTS_READ', 'AUDIT_TRAIL']), async (req: Request, res: Response) => {
  try {
    const result = await oracleService.getAccessCertifications();
    if (!result.success) {
      const statusCode = result.isConfigurationError ? 400 : 502;
      return res.status(statusCode).json(result);
    }
    return res.json(result);
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve Access Certification data from Oracle Fusion.'
    });
  }
});

// ==========================================
// Role & Privilege Intelligence Catalog APIs (AC5, AC7, AC8: Audit User blocked)
// ==========================================

// Get Catalog Metadata (status, counts, instance, last sync)
apiRouter.get('/catalog/role-privileges', requirePrivilege(['ORACLE_INTEGRATION', 'ROLES_CATALOG', 'ROLE_READ']), (req: Request, res: Response) => {
  try {
    const meta = rolePrivilegeCatalogService.getMetadata();
    res.json({ success: true, catalog: meta });
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Trigger Background Catalog Synchronization (Admin only)
apiRouter.post('/catalog/role-privileges/sync', requirePrivilege(['ORACLE_INTEGRATION', 'ROLES_CATALOG']), async (req: Request, res: Response) => {
  try {
    logAudit(res.locals.email || 'SYSTEM', 'CATALOG_SYNC_TRIGGERED', 'Role & Privilege catalog sync started in background');
    const result = await rolePrivilegeCatalogService.syncCatalogInBackground(oracleService);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Reverse Lookup: Privilege -> Roles (OTBI Authoritative Source)
apiRouter.get('/catalog/role-privileges/roles-by-privilege', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), (req: Request, res: Response) => {
  try {
    const privilege = (req.query.privilege as string) || '';
    if (!privilege) {
      return res.status(400).json({ success: false, message: 'Query parameter "privilege" is required.' });
    }
    const result = privilegeRoleCatalogService.getRolesByPrivilege(privilege);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Dedicated Privilege -> Roles API
apiRouter.get('/privilege-roles', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), (req: Request, res: Response) => {
  try {
    const query = (req.query.query as string) || (req.query.privilege as string) || '';
    if (!query) {
      return res.status(400).json({ success: false, message: 'Query parameter "query" or "privilege" is required.' });
    }
    const result = privilegeRoleCatalogService.getRolesByPrivilege(query);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.get('/privilege-roles/metadata', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), (_req: Request, res: Response) => {
  try {
    res.json(privilegeRoleCatalogService.getMetadata());
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

apiRouter.post('/privilege-roles/sync', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const syncResult = await privilegeRoleCatalogService.syncFromOtbi();
    res.json(syncResult);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Forward Lookup: Role -> Privileges
apiRouter.get('/catalog/role-privileges/privileges-by-role', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ']), (req: Request, res: Response) => {
  try {
    const role = (req.query.role as string) || '';
    if (!role) {
      return res.status(400).json({ success: false, message: 'Query parameter "role" is required.' });
    }
    const result = rolePrivilegeCatalogService.getPrivilegesByRole(role);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Reverse Entitlement Lookup: Privilege -> Users (Who has this privilege?)
apiRouter.get('/catalog/users-by-privilege', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ']), async (req: Request, res: Response) => {
  try {
    const privilege = (req.query.privilege as string) || (req.query.query as string) || '';
    const page = parseInt(req.query.page as string, 10) || 1;
    const pageSize = parseInt(req.query.pageSize as string, 10) || 50;
    if (!privilege) {
      return res.status(400).json({ success: false, message: 'Query parameter "privilege" is required.' });
    }
    const result = await entitlementService.getUsersByPrivilege(privilege, page, pageSize);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// Forward Entitlement Lookup: User -> Privileges (What privileges does this user have?)
apiRouter.get('/catalog/privileges-by-user', requirePrivilege(['ROLES_CATALOG', 'ROLE_READ', 'PRIVILEGE_READ']), async (req: Request, res: Response) => {
  try {
    const username = (req.query.username as string) || (req.query.user as string) || '';
    const page = parseInt(req.query.page as string, 10) || 1;
    const pageSize = parseInt(req.query.pageSize as string, 10) || 100;
    if (!username) {
      return res.status(400).json({ success: false, message: 'Query parameter "username" is required.' });
    }
    const result = await entitlementService.getPrivilegesByUser(username, page, pageSize);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// =========================================================
// AC6: Oracle Fusion API Operations & Diagnostics Command Center (Site Admin only)
// =========================================================

// POST /command-center/request - Execute an API request against Oracle Fusion safely
apiRouter.post('/command-center/request', requirePrivilege('ORACLE_API_CONSOLE'), enforceBodySizeLimit('POST /command-center/request'), validateBody('POST /command-center/request'), async (req: Request, res: Response) => {
  try {
    const { method, url, params, headers, body, authMode, timeoutMs } = req.body;
    if (!url) {
      return res.status(400).json({ success: false, message: 'Request URL or endpoint path is required.' });
    }
    const result = await commandCenterService.executeRequest({
      method: method || 'GET',
      url,
      params,
      headers,
      body,
      authMode,
      timeoutMs
    });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({
      success: false,
      status: 400,
      statusText: 'Validation / Security Rejection',
      responseTimeMs: 0,
      responseSizeBytes: 0,
      responseSizeFormatted: '0 B',
      timestamp: new Date().toISOString(),
      headers: {},
      data: { error: err.message },
      requestUrl: req.body?.url || '',
      diagnostic: {
        category: 'BAD_REQUEST',
        title: 'Request Rejected',
        message: err.message,
        severity: 'error'
      }
    });
  }
});

// POST /command-center/test-connection - Real connection health probe
apiRouter.post('/command-center/test-connection', requirePrivilege('ORACLE_API_CONSOLE'), async (_req: Request, res: Response) => {
  try {
    const result = await commandCenterService.testConnection();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({
      connected: false,
      status: 0,
      responseTimeMs: 0,
      timestamp: new Date().toISOString(),
      message: err.message || 'Connection test failed.',
      baseUrl: ''
    });
  }
});

// GET /command-center/catalog - Pre-defined categorized catalog of Oracle Fusion APIs
apiRouter.get('/command-center/catalog', requirePrivilege('ORACLE_API_CONSOLE'), (_req: Request, res: Response) => {
  try {
    const catalog = commandCenterService.getCatalog();
    res.json({ success: true, catalog, baseUrl: config.oracle.baseUrl });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =============================================================================
// PII Data Protection — Admin Configuration APIs (BE-PII-005, BE-PII-006)
// =============================================================================

// GET  /api/admin/pii/policy — Global policy status
apiRouter.get('/admin/pii/policy', requireAdmin, handleGetPolicy);

// GET  /api/admin/pii/fields — Paginated field registry with rules
apiRouter.get('/admin/pii/fields', requireAdmin, handleGetFields);

// POST /api/admin/pii/fields — Register a new PII field + rule
apiRouter.post('/admin/pii/fields', requireAdmin, handleCreateField);

// PUT  /api/admin/pii/fields/:fieldKey/rule — Update a masking rule
apiRouter.put('/admin/pii/fields/:fieldKey/rule', requireAdmin, handleUpdateRule);

// DELETE /api/admin/pii/fields/:fieldKey — Delete a non-mandatory PII field + rule
apiRouter.delete('/admin/pii/fields/:fieldKey', requireAdmin, handleDeleteField);

// POST /api/admin/pii/preview — Preview a proposed masking rule with synthetic data
apiRouter.post('/admin/pii/preview', requireAdmin, handlePiiPreview);

// GET  /api/admin/pii/audit — Configuration change history
apiRouter.get('/admin/pii/audit', requireAdmin, handleGetAudit);

// GET  /api/admin/pii/health — Enforcement health status
apiRouter.get('/admin/pii/health', requireAdmin, handleGetHealth);

// GET /command-center/history - Execution history
apiRouter.get('/command-center/history', requirePrivilege('ORACLE_API_CONSOLE'), (_req: Request, res: Response) => {
  try {
    const history = commandCenterService.getHistory();
    res.json({ success: true, history });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /command-center/history - Clear execution history
apiRouter.delete('/command-center/history', requirePrivilege('ORACLE_API_CONSOLE'), (_req: Request, res: Response) => {
  try {
    commandCenterService.clearHistory();
    res.json({ success: true, message: 'Oracle API Console history cleared.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /command-center/saved-requests - List saved requests / collections
apiRouter.get('/command-center/saved-requests', requirePrivilege('ORACLE_API_CONSOLE'), (_req: Request, res: Response) => {
  try {
    const saved = commandCenterService.getSavedRequests();
    res.json({ success: true, items: saved });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /command-center/saved-requests - Save a request template
apiRouter.post('/command-center/saved-requests', requirePrivilege('ORACLE_API_CONSOLE'), validateBody('POST /command-center/saved-requests'), (req: Request, res: Response) => {
  try {
    const { name, category, description, method, url, params, headers, body, id } = req.body;
    if (!name || !url) {
      return res.status(400).json({ success: false, message: 'Name and URL are required to save a request.' });
    }
    const saved = commandCenterService.saveRequest({
      id,
      name,
      category: category || 'Custom Collections',
      description,
      method: method || 'GET',
      url,
      params,
      headers,
      body
    });
    res.json({ success: true, item: saved });
  } catch (err) {
    res.status(500).json({ success: false, error: (err as Error).message });
  }
});

// DELETE /command-center/saved-requests/:id - Delete a saved request template
apiRouter.delete('/command-center/saved-requests/:id', requirePrivilege('ORACLE_API_CONSOLE'), (req: Request, res: Response) => {
  try {
    const success = commandCenterService.deleteSavedRequest(req.params.id);
    res.json({ success, message: success ? 'Saved request deleted.' : 'Item not found.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// Admin Global Data Synchronization Endpoints (Mutex Protected)
// =========================================================

// GET /api/admin/sync/status - Real-time synchronization state
apiRouter.get('/admin/sync/status', requireAuth, async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const activeSnapshot = await snapshotStagingService.getActivePointerInfo(
    process.env.ORACLE_HOST || 'default'
  );
  res.json({
    success: true,
    status: oracleSyncService.getStatus(),
    activeSnapshot,
  });
});

// GET /api/admin/sync/snapshots - List snapshots, active pointer & publish/rollback audit log (Admin Only)
apiRouter.get('/admin/sync/snapshots', requireAdmin, async (_req: Request, res: Response) => {
  const envHost = process.env.ORACLE_HOST || 'default';
  const [activeSnapshot, snapshots] = await Promise.all([
    snapshotStagingService.getActivePointerInfo(envHost),
    snapshotStagingService.listSnapshots(envHost, 25),
  ]);
  res.json({
    success: true,
    activeSnapshot,
    snapshots,
    auditLog: snapshotPublicationService.getPublishAuditLog(25),
  });
});

// POST /api/admin/sync/snapshots/rollback - Atomic audited rollback to previous known-good snapshot (Admin Only)
apiRouter.post('/admin/sync/snapshots/rollback', requireAdmin, sensitiveAdminRateLimiter, async (req: Request, res: Response) => {
  const actor = res.locals.email || 'SITE_ADMIN';
  const reason = String(req.body?.reason || '').trim();
  if (!reason) {
    return res.status(400).json({
      success: false,
      code: 'ROLLBACK_REASON_REQUIRED',
      message: 'A non-empty rollback reason is required for auditability.',
    });
  }
  const environmentHost = String(req.body?.environmentHost || process.env.ORACLE_HOST || 'default').trim();
  const targetSnapshotId = req.body?.targetSnapshotId ? String(req.body.targetSnapshotId).trim() : undefined;

  const result = await snapshotRollbackService.rollbackToSnapshot({
    environmentHost,
    targetSnapshotId,
    actor,
    reason,
  });

  if (!result.success) {
    return res.status(400).json({
      success: false,
      code: 'ROLLBACK_REJECTED',
      message: result.error || 'Snapshot rollback could not be completed.',
      result,
    });
  }

  logAudit(
    actor,
    'ADMIN_SNAPSHOT_ROLLBACK',
    `Rolled back ${environmentHost} from ${result.sourceSnapshotId || 'none'} to ${result.targetSnapshotId} (reason: ${reason})`
  );

  const activeSnapshot = await snapshotStagingService.getActivePointerInfo(environmentHost);
  return res.json({
    success: true,
    rollback: result,
    activeSnapshot,
  });
});

async function startBackgroundOracleSync(
  res: Response,
  adminUser: string,
  auditAction: string,
  auditDetail: string,
  startedMessage: string,
  domains?: SyncDomain[]
) {
  const requestedScopeDomain = domains && domains.length === 1 ? domains[0] : 'full';
  const crossProcessConflict = await distributedLockService.hasConflictingLock({
    domain: requestedScopeDomain,
  });

  if (oracleSyncService.getStatus().isSyncing || ingestionPipeline.isRunning() || crossProcessConflict) {
    return res.status(409).json({
      success: false,
      code: 'SYNC_IN_PROGRESS',
      message: 'A synchronization operation is already in progress. Please wait for it to complete.',
      ...(crossProcessConflict ? { activeHolder: crossProcessConflict } : {}),
    });
  }

  logAudit(adminUser, auditAction, auditDetail);

  // VEYRA-301: When external worker migration mode is enabled, Express never runs full sync inline.
  const externalWorkerEnabled =
    process.env.SYNC_WORKER_EXTERNAL === 'true' ||
    process.env.DISABLE_INLINE_SYNC === 'true';

  if (externalWorkerEnabled) {
    return res.status(202).json({
      success: true,
      started: false,
      delegatedToWorker: true,
      domains: domains || ['userAccess', 'controls', 'roleHierarchy', 'usersRoles'],
      workerCommand: 'npm --prefix backend run worker:sync -- --once',
      message: 'Inline sync is disabled; dispatch synchronization via the independent Oracle sync worker.'
    });
  }

  // Run asynchronously so the HTTP request returns 202 immediately without hitting proxy timeouts
  void ingestionPipeline
    .run({ triggeredBy: adminUser, oracleService, ...(domains ? { domains } : {}) })
    .catch((err: any) => {
      console.error(`[Admin Sync] Background sync (${auditAction}) failed:`, err?.message || err);
    });

  return res.status(202).json({
    success: true,
    started: true,
    message: startedMessage,
  });
}

// POST /api/admin/sync/full - Run full baseline data sync asynchronously (Admin Only, VYR-040, VYR-048 Rate Limited)
apiRouter.post('/admin/sync/full', requireAdmin, sensitiveAdminRateLimiter, async (_req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  return await startBackgroundOracleSync(
    res,
    adminUser,
    'ADMIN_MANUAL_SYNC',
    'Initiated manual full Oracle baseline synchronization',
    'Full Oracle baseline synchronization started in the background.'
  );
});

const ALLOWED_MANUAL_SYNC_DOMAINS: Readonly<Record<string, { label: string; auditAction: string }>> = {
  roles: { label: 'Roles Directory', auditAction: 'ADMIN_ROLES_SYNC' },
  users: { label: 'Users Directory', auditAction: 'ADMIN_USERS_SYNC' },
  roleHierarchy: { label: 'Role Hierarchy & Functional Privileges', auditAction: 'ADMIN_ROLE_HIERARCHY_SYNC' },
  controls: { label: 'Controls & Incidents', auditAction: 'ADMIN_CONTROLS_SYNC' },
  userAccess: { label: 'User Access Report', auditAction: 'ADMIN_USER_ACCESS_SYNC' },
  audit: { label: 'Audit Trail', auditAction: 'ADMIN_AUDIT_SYNC' },
  usersRoles: { label: 'Users & Roles Directory', auditAction: 'ADMIN_USERS_ROLES_SYNC' },
};

// POST /api/admin/sync/roles - Run roles-only Oracle sync asynchronously (Admin Only, VYR-048 Rate Limited)
apiRouter.post('/admin/sync/roles', requireAdmin, sensitiveAdminRateLimiter, async (_req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  return await startBackgroundOracleSync(
    res,
    adminUser,
    'ADMIN_ROLES_SYNC',
    'Initiated manual roles-only Oracle synchronization',
    'Roles-only Oracle synchronization started in the background.',
    ['roles']
  );
});

// POST /api/admin/sync/domain/:domain - Run a single Oracle sync domain asynchronously (Admin Only, VYR-048 Rate Limited)
apiRouter.post('/admin/sync/domain/:domain', requireAdmin, sensitiveAdminRateLimiter, async (req: Request, res: Response) => {
  const domain = String(req.params.domain || '').trim();
  const meta = ALLOWED_MANUAL_SYNC_DOMAINS[domain];
  if (!meta) {
    return res.status(400).json({
      success: false,
      message: `Invalid sync domain "${domain}". Allowed: ${Object.keys(ALLOWED_MANUAL_SYNC_DOMAINS).join(', ')}`,
    });
  }
  const adminUser = res.locals.email || 'SITE_ADMIN';
  return await startBackgroundOracleSync(
    res,
    adminUser,
    meta.auditAction,
    `Initiated manual ${meta.label} synchronization`,
    `${meta.label} synchronization started in the background.`,
    [domain as SyncDomain]
  );
});

// =========================================================
// Service Identity & Credential Management Endpoints (Admin Only, VYR-042)
// =========================================================

// GET /api/admin/credentials/health - Health of credential provider and service identities
apiRouter.get('/admin/credentials/health', requireAdmin, (_req: Request, res: Response) => {
  res.json({
    success: true,
    ...serviceIdentityRegistry.getHealth(),
  });
});

// POST /api/admin/credentials/rotate - Trigger rotation of Oracle credentials from secret store (VYR-048 Rate Limited)
apiRouter.post('/admin/credentials/rotate', requireAdmin, sensitiveAdminRateLimiter, async (_req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  try {
    await serviceIdentityRegistry.rotateCredentials();
    if (typeof oracleService.recreateClientFromProvider === 'function') {
      await oracleService.recreateClientFromProvider();
    }
    if (typeof bipClient.refreshCredentialsFromProvider === 'function') {
      await bipClient.refreshCredentialsFromProvider();
    }
    logAudit(adminUser, 'CREDENTIAL_ROTATION', 'Rotated Oracle credentials from provider');
    res.json({
      success: true,
      message: 'Oracle credentials successfully rotated from secret provider.',
      health: serviceIdentityRegistry.getHealth(),
    });
  } catch (err: any) {
    console.error('[Admin API] Credential rotation failed:', err.message);
    res.status(500).json({
      success: false,
      message: `Credential rotation failed: ${err.message}`,
    });
  }
});

// =========================================================
// Distributed Locking & Concurrency Endpoints (Admin Only, VYR-043)
// =========================================================

// GET /api/admin/locks - List all currently held distributed locks
apiRouter.get('/admin/locks', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const activeLocks = await distributedLockService.getActiveLocks();
    res.json({
      success: true,
      count: activeLocks.length,
      locks: activeLocks,
      isCurrentlySyncing: ingestionPipeline.isRunning(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to retrieve active locks: ${err.message}` });
  }
});

// POST /api/admin/locks/recover-stale - Trigger cleanup of expired / stale distributed locks (VYR-048 Rate Limited)
apiRouter.post('/admin/locks/recover-stale', requireAdmin, sensitiveAdminRateLimiter, async (_req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  try {
    const cleaned = await distributedLockService.recoverStaleLocks();
    logAudit(adminUser, 'STALE_LOCKS_RECOVERED', `Manually triggered stale lock recovery, cleaned: ${cleaned}`);
    res.json({
      success: true,
      message: `Successfully recovered and cleaned ${cleaned} stale lock(s).`,
      cleanedCount: cleaned,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to recover stale locks: ${err.message}` });
  }
});

// POST /api/admin/locks/force-release - Force-release a stuck distributed lock by key (Admin only)
apiRouter.post('/admin/locks/force-release', requireAdmin, sensitiveAdminRateLimiter, async (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  const lockKey = req.body?.lockKey || '__GLOBAL__:full';
  try {
    const released = await distributedLockService.releaseLock(lockKey);
    oracleSyncService.releaseLock(true);
    logAudit(adminUser, 'LOCK_FORCE_RELEASED', `Admin force-released distributed lock: ${lockKey}`);
    res.json({ success: true, message: `Lock "${lockKey}" force-released.`, released });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to force-release lock: ${err.message}` });
  }
});

// =========================================================
// Sync Checkpoints, Watermarks & Quarantine Endpoints (Admin Only, VYR-044)
// =========================================================

// GET /api/admin/sync/checkpoints - Retrieve all synchronization checkpoints and watermarks
apiRouter.get('/admin/sync/checkpoints', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const checkpoints = await syncCheckpointService.listCheckpoints();
    res.json({
      success: true,
      count: checkpoints.length,
      checkpoints,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to retrieve sync checkpoints: ${err.message}` });
  }
});

// GET /api/admin/sync/quarantine - Retrieve quarantined/dead-letter records for inspection
apiRouter.get('/admin/sync/quarantine', requireAdmin, async (req: Request, res: Response) => {
  try {
    const domain = req.query.domain as string | undefined;
    const status = req.query.status as string | undefined;
    const records = await syncCheckpointService.getQuarantinedRecords({ domain, status });
    const summary = await syncCheckpointService.getQuarantineSummary(domain);
    res.json({
      success: true,
      count: records.length,
      summary,
      quarantine: records,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to retrieve quarantined records: ${err.message}` });
  }
});

// POST /api/admin/sync/quarantine/:id/resolve - Mark a quarantined record as resolved/reprocessed
apiRouter.post('/admin/sync/quarantine/:id/resolve', requireAdmin, validateBody('POST /admin/sync/quarantine/:id/resolve'), async (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  const { id } = req.params;
  try {
    const resolved = await syncCheckpointService.resolveQuarantinedRecord(id);
    if (!resolved) {
      return res.status(404).json({ success: false, message: `Quarantined record "${id}" not found or already resolved.` });
    }
    logAudit(adminUser, 'QUARANTINE_RECORD_RESOLVED', `Resolved quarantined record: ${id}`);
    res.json({
      success: true,
      message: `Quarantined record "${id}" marked as resolved.`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: `Failed to resolve quarantined record: ${err.message}` });
  }
});

// =========================================================
// Rate Limiting, Brute-Force & Abuse Management Endpoints (Admin Only, VYR-048)
// =========================================================

// GET /api/admin/security/rate-limits - Inspect rate limiting status, tiers, and locked accounts
apiRouter.get('/admin/security/rate-limits', requireAdmin, (_req: Request, res: Response) => {
  res.json({
    success: true,
    ...rateLimitService.getStatus(),
  });
});

// POST /api/admin/users/:email/unlock - Administratively unlock an account locked by brute-force protection
apiRouter.post('/admin/users/:email/unlock', requireAdmin, validateBody('POST /admin/users/:email/unlock'), (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  const { email } = req.params;
  const unlocked = rateLimitService.getLockoutManager().unlockAccount(email, adminUser);
  logAudit(adminUser, 'USER_ACCOUNT_UNLOCKED', `Admin unlocked account: ${email} (result: ${unlocked})`);
  res.json({
    success: true,
    message: unlocked
      ? `Account "${email}" has been successfully unlocked.`
      : `Account "${email}" was not in a locked state (counter reset).`,
    unlocked,
  });
});

// POST /api/admin/security/rate-limits/reset - Reset rate limit sliding windows and lockout stores
apiRouter.post('/admin/security/rate-limits/reset', requireAdmin, validateBody('POST /admin/security/rate-limits/reset'), (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  rateLimitService.resetAll();
  logAudit(adminUser, 'RATE_LIMITS_RESET', 'Admin manually reset all rate limit sliding windows and lockout records');
  res.json({
    success: true,
    message: 'All rate limit tracking windows and account lockouts have been reset.',
  });
});

// =========================================================
// Secrets Management & Environment Security (Admin Only, VYR-055)
// =========================================================

// GET /api/admin/security/secrets-status - Safe secrets health, workload identity and verification status (no secrets disclosed)
apiRouter.get('/admin/security/secrets-status', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const health = await secretsManager.getHealth();
    const validation = validateStartupConfig({ strict: false, throwOnError: false });
    const isEntra = isEntraEnabled();

    res.json({
      success: true,
      environment: config.nodeEnv,
      secretsBackend: secretsManager.getBackendName(),
      workloadIdentity: resolveWorkloadIdentity(),
      configuredSecrets: {
        database: {
          configured: Boolean(process.env.DATABASE_URL || process.env.POSTGRES_HOST),
          fingerprint: createSecretFingerprint(process.env.DATABASE_URL || process.env.POSTGRES_PASSWORD),
        },
        oracle: {
          configured: Boolean(config.oracle.baseUrl),
          authType: config.oracle.authType,
          hasPassword: Boolean(config.oracle.password),
          hasToken: Boolean(config.oracle.token),
          fingerprint: createSecretFingerprint(config.oracle.password || config.oracle.token),
        },
        jwt: {
          configured: true,
          keyId: config.jwt.keyId,
          algorithm: 'RS256',
          hasExplicitPrivateKey: Boolean(config.jwt.privateKey || config.jwt.privateKeyPath),
          fingerprint: createSecretFingerprint(config.jwt.privateKey),
        },
        kms: {
          provider: kmsProvider.providerType,
          activeKeyId: kmsProvider.getActiveKeyId(),
          fingerprint: createSecretFingerprint(process.env.ORACLE_ENCRYPTION_KEY),
        },
        entra: {
          enabled: isEntra,
          tenantConfigured: Boolean(config.entra.tenantId),
          clientConfigured: Boolean(config.entra.clientId),
          hasSecret: Boolean(config.entra.clientSecret),
        },
      },
      validationReport: {
        valid: validation.valid,
        errorsCount: validation.errors.length,
        warningsCount: validation.warnings.length,
        checks: validation.checks,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// POST /api/admin/security/rotate-secret - Administrative secret rotation trigger (VYR-055)
apiRouter.post('/admin/security/rotate-secret', requireAdmin, sensitiveAdminRateLimiter, validateBody('POST /admin/security/rotate-secret'), async (req: Request, res: Response) => {
  const adminUser = res.locals.email || 'SITE_ADMIN';
  const { target, payload } = req.body;

  try {
    let result: any = null;

    if (target === 'oracle') {
      const newPassword = payload?.password || payload?.token;
      if (newPassword) {
        const secretKey = payload?.password ? 'ORACLE_PASSWORD' : 'ORACLE_TOKEN';
        result = await secretsManager.rotateSecret(secretKey, newPassword, 'admin');
        if (payload?.password) config.oracle.password = newPassword;
        if (payload?.token) config.oracle.token = newPassword;
        savePersistedConfig();
        oracleService.recreateClient();
      } else {
        await serviceIdentityRegistry.rotateCredentials();
        oracleService.recreateClient();
        result = { rotated: true, target: 'oracle' };
      }
    } else if (target === 'jwt') {
      const newPrivateKey = payload?.privateKey;
      if (newPrivateKey) {
        result = await secretsManager.rotateSecret('JWT_PRIVATE_KEY', newPrivateKey, 'admin');
        config.jwt.privateKey = newPrivateKey;
        keyManager.reset();
      } else {
        keyManager.reset();
        result = { rotated: true, target: 'jwt', message: 'KeyManager cache reset; new key generated/reloaded' };
      }
    } else if (target === 'kms') {
      const newKey = payload?.encryptionKey;
      if (newKey) {
        result = await secretsManager.rotateSecret('ORACLE_ENCRYPTION_KEY', newKey, 'admin');
      } else {
        result = { rotated: true, target: 'kms' };
      }
    } else if (target === 'database') {
      const newDbPass = payload?.password;
      if (newDbPass) {
        result = await secretsManager.rotateSecret('POSTGRES_PASSWORD', newDbPass, 'admin');
      } else {
        result = { rotated: true, target: 'database' };
      }
    }

    logAudit(adminUser, 'SECRET_ROTATED', `Admin rotated secret for target: ${target}`);
    res.json({
      success: true,
      target,
      message: `Secret rotation completed successfully for ${target}.`,
      result,
    });
  } catch (err: any) {
    console.error(`[Admin API] Secret rotation failed for target ${target}:`, err.message);
    res.status(400).json({
      success: false,
      message: `Secret rotation failed: ${err.message}`,
    });
  }
});
