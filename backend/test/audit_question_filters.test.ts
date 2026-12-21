import assert from 'node:assert/strict';
import { fallbackNLU } from '../src/ai/orchestrator.js';

const result = fallbackNLU('Give me the list of audit records where the user Usha Elangovan involved of product AI of business object AI Agents V2 from 18-11-26 to 18-12-26?');
assert.equal(result.intent, 'AUDIT_HISTORY');
assert.equal(result.parameters.username, 'usha elangovan');
assert.equal(result.parameters.product, 'AI');
assert.equal(result.parameters.businessObjectType, 'AI Agents V2');
assert.equal(result.parameters.fromDate, '2026-11-18');
assert.equal(result.parameters.toDate, '2026-12-18');
console.log('Audit question filters passed');

for (const phrase of ['is involved', 'was involved', 'involved']) {
  const question = `Give me the list of audit records where the user Usha Elangovan ${phrase}, for product AI and business object AI Agents V2, for the last 30 days`;
  const parsed = fallbackNLU(question);
  assert.equal(parsed.intent, 'AUDIT_HISTORY');
  assert.equal(parsed.parameters.username, 'usha elangovan');
  assert.equal(parsed.parameters.product, 'AI');
  assert.equal(parsed.parameters.businessObjectType, 'AI Agents V2');
}
