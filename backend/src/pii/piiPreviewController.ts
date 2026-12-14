/**
 * PII Module — Masking Preview API
 * Story: BE-PII-005
 *
 * POST /api/admin/pii/preview
 *
 * Lets admins preview what a proposed masking rule would do
 * using synthetic sample data. Uses the same masking engine
 * as production. No persistence, no audit, no logging of the sample.
 */

import type { Request, Response } from 'express';
import { maskValue } from './piiMaskingEngine.js';
import { piiPolicyService } from './piiPolicyService.js';
import type { PiiResolvedRule, MaskingType } from './piiTypes.js';

const VALID_MASKING_TYPES: MaskingType[] = ['FULL', 'PARTIAL', 'EMAIL'];
const MAX_SAMPLE_LENGTH = 500;

export async function handlePiiPreview(req: Request, res: Response): Promise<void> {
  const { fieldKey, sampleValue, maskingType, maskCharacter, visiblePrefix, visibleSuffix } = req.body || {};

  if (!fieldKey || typeof fieldKey !== 'string') {
    res.status(400).json({ success: false, code: 'INVALID_FIELD_KEY', message: 'fieldKey is required.' });
    return;
  }

  if (!sampleValue || typeof sampleValue !== 'string') {
    res.status(400).json({ success: false, code: 'INVALID_SAMPLE', message: 'sampleValue is required.' });
    return;
  }

  if (sampleValue.length > MAX_SAMPLE_LENGTH) {
    res.status(400).json({ success: false, code: 'SAMPLE_TOO_LONG', message: `sampleValue must be ${MAX_SAMPLE_LENGTH} characters or fewer.` });
    return;
  }

  if (!maskingType || !VALID_MASKING_TYPES.includes(maskingType)) {
    res.status(400).json({ success: false, code: 'INVALID_MASKING_TYPE', message: `maskingType must be one of: ${VALID_MASKING_TYPES.join(', ')}` });
    return;
  }

  const snapshot = piiPolicyService.getSnapshot();
  const registeredField = snapshot.fields.find((f) => f.fieldKey === fieldKey);
  if (!registeredField) {
    res.status(404).json({ success: false, code: 'FIELD_NOT_FOUND', message: `Field '${fieldKey}' is not registered in the PII field registry.` });
    return;
  }

  const proposedRule: PiiResolvedRule = {
    id: '',
    registryId: registeredField.id,
    fieldKey: registeredField.fieldKey,
    aliases: registeredField.aliases,
    category: registeredField.category,
    dataType: registeredField.dataType,
    mandatory: registeredField.mandatory,
    maskingType: maskingType as MaskingType,
    maskCharacter: (typeof maskCharacter === 'string' && maskCharacter.length === 1) ? maskCharacter : '*',
    visiblePrefix: (typeof visiblePrefix === 'number' && visiblePrefix >= 0) ? visiblePrefix : 0,
    visibleSuffix: (typeof visibleSuffix === 'number' && visibleSuffix >= 0) ? visibleSuffix : 0,
  };

  const maskedValue = maskValue(sampleValue, proposedRule);

  // Return only the masked output — never echo the original sample
  res.status(200).json({
    success: true,
    fieldKey,
    maskedValue,
  });
}
