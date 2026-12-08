/**
 * PII Module — Global API Response Enforcement Middleware
 * Story: BE-PII-004
 *
 * Intercepts res.json() on all business API routes and runs the
 * response body through the masking engine before serialization.
 *
 * Skipped paths: /auth/*, /health, /.well-known/*, /admin/pii/*
 * (auth flows don't carry business PII; PII admin endpoints return
 * configuration metadata, not business data).
 *
 * Fail-closed: if the PII policy isn't loaded, business APIs return
 * a 503 instead of unmasked data.
 */

import type { Request, Response, NextFunction } from 'express';
import { piiPolicyService } from './piiPolicyService.js';
import { maskObject } from './piiMaskingEngine.js';

const SKIP_PREFIXES = [
  '/auth/',
  '/health',
  '/.well-known/',
  '/admin/pii/',
];

function shouldSkip(path: string): boolean {
  for (const prefix of SKIP_PREFIXES) {
    if (path.startsWith(prefix)) return true;
  }
  return false;
}

// Consumers that mount apiRouter without the index.ts bootstrap (tests, embedded
// servers) would otherwise 503 forever, so the first business request loads the
// policy once. index.ts still warms it at startup.
let initialization: Promise<void> | null = null;

export async function piiEnforcementMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (shouldSkip(req.path)) {
    return next();
  }

  if (!piiPolicyService.isReady()) {
    initialization ??= piiPolicyService.initialize();
    await initialization;
  }

  if (!piiPolicyService.isReady()) {
    res.status(503).json({
      success: false,
      code: 'PII_POLICY_UNAVAILABLE',
      message: 'Service temporarily unavailable — data protection policy not loaded.',
    });
    return;
  }

  const originalJson = res.json.bind(res);

  res.json = function piiMaskedJson(body: any) {
    if (body === null || body === undefined || typeof body !== 'object') {
      return originalJson(body);
    }

    try {
      const masked = maskObject(body);
      return originalJson(masked);
    } catch (err) {
      console.error('[PII Enforcement] Masking failed — blocking response:', err);
      if (!res.headersSent) {
        res.status(500);
      }
      return originalJson({
        success: false,
        code: 'PII_MASKING_FAILURE',
        message: 'Response blocked — data protection processing failed.',
      });
    }
  };

  next();
}
