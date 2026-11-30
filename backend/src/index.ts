import express from 'express';
import zlib from 'zlib';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { config, validateConfig, loadPersistedConfig } from './config.js';
import { oracleService } from './services/oracleService.js';
import { rolePrivilegeCatalogService } from './services/rolePrivilegeCatalogService.js';
import { privilegeRoleCatalogService } from './services/privilegeRoleCatalogService.js';
import { controlRawDbService } from './services/controlRawDbService.js';
import { auditRawDbService } from './services/auditRawDbService.js';
import { auditProductCatalogService } from './services/auditProductCatalogService.js';
import { scheduledSyncService } from './services/scheduledSyncService.js';
import { roleHierarchyService } from './services/roleHierarchyService.js';
import { userAccessReportService } from './services/userAccessReportService.js';
import { apiRouter } from './routes/api.js';
import { initializeAuthProvider, keyManager } from './auth/index.js';
import { corsMiddleware, securityHeadersMiddleware } from './security/securityHeadersService.js';
import { maskSensitive } from './security/cryptoFailure.js';
import { piiPolicyService, piiClassificationService } from './pii/index.js';
import { distributedLockService } from './services/distributedLockService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');

// VYR-048: Configure trusted proxy support carefully to prevent IP spoofing
const trustProxySetting = (process.env.TRUST_PROXY || '').trim().toLowerCase();
if (trustProxySetting === 'true' || trustProxySetting === '1') {
  app.set('trust proxy', true);
} else if (trustProxySetting && trustProxySetting !== 'false' && trustProxySetting !== '0') {
  app.set('trust proxy', trustProxySetting);
} else {
  app.set('trust proxy', false);
}

// VYR-050: Security headers and strict CORS
app.use(securityHeadersMiddleware);
app.use(corsMiddleware);
// Compress large JSON payloads (>= 2KB) with gzip when client supports it
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip')) {
    return next();
  }
  const origJson = res.json.bind(res);
  res.json = (body: any) => {
    try {
      const jsonStr = JSON.stringify(body);
      if (Buffer.byteLength(jsonStr, 'utf8') < 2048) {
        return origJson(body);
      }
      zlib.gzip(jsonStr, (err, compressed) => {
        if (res.headersSent) return;
        if (err) {
          origJson(body);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(compressed.length));
        res.end(compressed);
      });
      return res;
    } catch {
      return origJson(body);
    }
  };
  next();
});
// VYR-049: Reduced global body size limit from 50mb to 2mb (per-route limits in requestValidationService)
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

// Logger middleware (VYR-063: mask all sensitive credential/reset/key fields)
app.use((req, res, next) => {
  const SENSITIVE_BODY_FIELDS = [
    'password', 'newPassword', 'currentPassword', 'resetCode', 'token',
    'accessToken', 'refreshToken', 'clientSecret', 'privateKey', 'secret',
    'encryptionKey', 'code', 'authorization'
  ];
  const bodyCopy = req.body && typeof req.body === 'object' ? { ...req.body } : {};
  for (const field of SENSITIVE_BODY_FIELDS) {
    if (bodyCopy[field] !== undefined) bodyCopy[field] = '******';
  }
  if (bodyCopy.payload && typeof bodyCopy.payload === 'object') {
    bodyCopy.payload = '[Investigation Payload Object]';
  }

  let bodyStr = '';
  if (req.method !== 'GET') {
    try {
      bodyStr = maskSensitive(JSON.stringify(bodyCopy), 300);
    } catch (_) {
      bodyStr = '[Unserializable body]';
    }
  }

  console.log(`[API Log] ${new Date().toISOString()} - ${req.method} ${req.path}`, bodyStr);
  next();
});

// Healthcheck endpoint for cloud platforms (Render, Railway, AWS)
app.get(['/health', '/api/health'], (_req, res) => {
  res.status(200).json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

// RFC 7517 JSON Web Key Set endpoint (VYR-020)
app.get(['/.well-known/jwks.json', '/api/.well-known/jwks.json'], async (_req, res) => {
  try {
    const jwks = await keyManager.getJwks();
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Content-Type', 'application/json');
    res.status(200).json(jwks);
  } catch (err: any) {
    console.error('[JWKS Error]:', err);
    res.status(500).json({ error: 'Failed to retrieve JWKS' });
  }
});

// VYR-050: Prevent browser caching of API responses containing sensitive data
app.use('/api', (req, res, next) => {
  if (!res.getHeader('Cache-Control')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
});

// API Routes
app.use('/api', apiRouter);

// Check if frontend build exists for unified Single Web Service deployment
const frontendDistPath = path.resolve(__dirname, '../../frontend/dist');
const hasFrontendBuild = fs.existsSync(frontendDistPath) && fs.existsSync(path.join(frontendDistPath, 'index.html'));

if (hasFrontendBuild) {
  console.log(`[Static Serving] Serving production frontend build from: ${frontendDistPath}`);
  app.use(express.static(frontendDistPath));
  // Single Page Application (SPA) catch-all fallback for client-side routing
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/health') || req.path.startsWith('/.well-known')) {
      return next();
    }
    res.sendFile(path.join(frontendDistPath, 'index.html'));
  });
} else {
  // Standalone API Mode: Root Service Status
  app.get('/', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'Oracle Fusion Security & Risk Intelligence Assistant API',
      version: '1.0.0',
      mode: config.environmentMode,
      endpoints: {
        health: '/health',
        apiDocs: '/api',
        authStatus: '/api/auth/status',
        users: '/api/users'
      }
    });
  });

  // 404 handler for unknown routes in API mode
  app.use((req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: `API endpoint ${req.method} ${req.path} does not exist.`
    });
  });
}

// VYR-063: Global Express error handler prevents HTML stack traces or internal error leaks
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (res.headersSent) return;
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in err)) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_JSON',
      message: 'Malformed JSON request body.'
    });
  }
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      success: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload exceeds maximum allowed size.'
    });
  }
  if (typeof err?.message === 'string' && err.message.includes('not allowed by CORS policy')) {
    return res.status(403).json({
      success: false,
      code: 'CORS_FORBIDDEN',
      message: 'Origin is not allowed by CORS policy.'
    });
  }
  console.error('[Global Error Handler]:', maskSensitive(String(err?.message || err || 'Unknown error'), 500));
  return res.status(500).json({
    success: false,
    code: 'INTERNAL_ERROR',
    message: 'An unexpected internal error occurred.'
  });
});

// Start Server
loadPersistedConfig();
oracleService.recreateClient();
validateConfig();
const authProvider = initializeAuthProvider();
rolePrivilegeCatalogService.initialize(oracleService);
privilegeRoleCatalogService.initialize();
app.listen(config.port, '0.0.0.0', () => {
  console.log(`===========================================================`);
  console.log(`  Oracle Fusion Security & Risk Intelligence Assistant`);
  console.log(`  Server is listening on port: http://localhost:${config.port}`);
  console.log(`  Environment Mode: ${config.environmentMode}`);
  console.log(`  Auth Provider:    ${authProvider.getMetadata().name} (${authProvider.getMetadata().type})`);
  console.log(`===========================================================`);
  // PII Policy: load masking policy from DB before business traffic
  piiPolicyService.initialize().then(() => {
    if (piiPolicyService.isReady()) {
      piiClassificationService.buildLookup();
      console.log(`  PII Masking:      ACTIVE (v${piiPolicyService.getPolicyVersion()})`);
    } else {
      console.error(`  PII Masking:      FAILED — ${piiPolicyService.getError()}`);
    }
  }).catch((err) => {
    console.error(`  PII Masking:      FAILED — ${maskSensitive(err, 200)}`);
  });

  // Scheduled Off-Peak Sync: Syncs full Oracle baseline data daily at 11:00 PM during non-working hours.
  // Sync is NEVER triggered on user login or by multiple concurrent users.
  scheduledSyncService.initialize(oracleService, 23);

  // Non-blocking background warm-up of heavy PostgreSQL report caches on boot
  setTimeout(() => {
    controlRawDbService.ensureIncidentRowsInitialized().catch(() => {});
    userAccessReportService.getUserAccessReport().catch(() => {});
    roleHierarchyService.getHierarchyReport({ compact: true }).catch(() => {});
    oracleService.loadAuthoritativeRolesFromDb().catch(() => {});
  }, 500);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    distributedLockService.releaseAllHeldLocks().finally(() => process.exit(0));
  });
}
