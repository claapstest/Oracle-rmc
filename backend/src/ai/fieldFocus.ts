/**
 * Shared cross-module response focuser for all single-record detail intents:
 *   INCIDENT_DETAILS, CONTROL_DETAILS, CERTIFICATION_DETAILS, GET_USER, ROLE_DETAILS
 *
 * Implements 3 clean rules:
 *   1. YES/NO verification  -> "is Joonas.Haatainen the user of incident 106263:1008"
 *                              Replies clearly with Yes / No + actual value (no 23-row table).
 *   2. Single / few fields  -> "give me user of 106263:1000 incident"
 *                              Replies with just the requested value(s) (hides heavy table
 *                              for 1 field, filters table to just those rows for 2+ fields).
 *   3. Full details         -> "show details of 106263:1000 incident"
 *                              Leaves the full summary and attribute table untouched.
 */

const DETAIL_INTENTS = new Set([
  'INCIDENT_DETAILS',
  'CONTROL_DETAILS',
  'CERTIFICATION_DETAILS',
  'GET_USER',
  'ROLE_DETAILS'
]);

interface FieldAliasRule {
  key: string;
  label: string;
  queryPattern: RegExp;
  attributePattern: RegExp;
}

const FIELD_RULES: FieldAliasRule[] = [
  {
    key: 'user_id',
    label: 'User ID',
    queryPattern: /\buser\s+id\b/i,
    attributePattern: /^user id$/i
  },
  {
    key: 'user',
    label: 'User',
    queryPattern: /\b(?:users?(?!\s+id)|username|global\s+user|person)\b/i,
    attributePattern: /^(?:user|username|global user|display name)$/i
  },
  {
    key: 'conflicting_roles',
    label: 'Conflicting Roles',
    queryPattern: /\bconflicting\s+roles?\b/i,
    attributePattern: /^conflicting roles$/i
  },
  {
    key: 'role',
    label: 'Role',
    queryPattern: /\b(?:roles?|role\s+name|role\s+code)\b/i,
    attributePattern: /^(?:role|role name|role code)$/i
  },
  {
    key: 'control_name',
    label: 'Control Name',
    queryPattern: /\bcontrol\s+name\b/i,
    attributePattern: /^(?:control name|name)$/i
  },
  {
    key: 'control_id',
    label: 'Control ID',
    queryPattern: /\bcontrol\s+id\b/i,
    attributePattern: /^control id$/i
  },
  {
    key: 'access_point_type',
    label: 'Access Point Type',
    queryPattern: /\bac{1,2}e{1,2}s{1,2}\s+points?\s+types?\b/i,
    attributePattern: /^access point type$/i
  },
  {
    key: 'access_point',
    label: 'Access Point',
    queryPattern: /\bac{1,2}e{1,2}s{1,2}\s+points?(?!\s+types?)\b/i,
    attributePattern: /^access point$/i
  },
  {
    key: 'entitlement',
    label: 'Entitlement',
    queryPattern: /\b(?:access\s+)?entitlements?\b/i,
    attributePattern: /^(?:access )?entitlement$/i
  },
  {
    key: 'priority',
    label: 'Priority',
    queryPattern: /\bpriority\b/i,
    attributePattern: /^priority$/i
  },
  {
    key: 'status',
    label: 'Status',
    queryPattern: /\bstatus\b/i,
    attributePattern: /^status$/i
  },
  {
    key: 'state',
    label: 'State',
    queryPattern: /\b(?:lifecycle|state)\b/i,
    attributePattern: /^(?:state|lifecycle)$/i
  },
  {
    key: 'owner',
    label: 'Owner',
    queryPattern: /\bowner\b/i,
    attributePattern: /^owner(?: name)?$/i
  },
  {
    key: 'manager',
    label: 'Manager',
    queryPattern: /\b(?:direct\s+)?manager\b/i,
    attributePattern: /^(?:direct )?manager(?: name)?$/i
  },
  {
    key: 'investigator',
    label: 'Investigator',
    queryPattern: /\binvestigator\b/i,
    attributePattern: /^investigator$/i
  },
  {
    key: 'grouping_value',
    label: 'Grouping Value',
    queryPattern: /\bgrouping(?:\s+value)?\b/i,
    attributePattern: /^grouping value$/i
  },
  {
    key: 'group',
    label: 'Group',
    queryPattern: /\bgroup(?!ing)(?:\s+name)?\b/i,
    attributePattern: /^group(?: name)?$/i
  },
  {
    key: 'created_by',
    label: 'Created By',
    queryPattern: /\bcreated\s+by\b/i,
    attributePattern: /^created by$/i
  },
  {
    key: 'created_date',
    label: 'Created Date',
    queryPattern: /\b(?:created\s+date|created\s+on|when\s+was\s+.+\s+created)\b/i,
    attributePattern: /^created(?: date| at| on)?$/i
  },
  {
    key: 'updated_by',
    label: 'Last Updated By',
    queryPattern: /\b(?:last\s+)?updated\s+by\b/i,
    attributePattern: /^(?:last )?updated by$/i
  },
  {
    key: 'updated_date',
    label: 'Last Updated',
    queryPattern: /\b(?:last\s+updated|updated\s+date|last\s+modified)\b/i,
    attributePattern: /^(?:last updated|updated date|last modified)$/i
  },
  {
    key: 'last_run',
    label: 'Last Run',
    queryPattern: /\blast\s+run\b/i,
    attributePattern: /^last run(?: date)?$/i
  },
  {
    key: 'closed_by',
    label: 'Closed By',
    queryPattern: /\bclosed\s+by\b/i,
    attributePattern: /^closed by$/i
  },
  {
    key: 'closed_date',
    label: 'Closed Date',
    queryPattern: /\bclosed\s+(?:date|on|at)\b/i,
    attributePattern: /^closed(?: date| at)?$/i
  },
  {
    key: 'due_date',
    label: 'Due Date',
    queryPattern: /\bdue\s+date\b/i,
    attributePattern: /^due date$/i
  },
  {
    key: 'email',
    label: 'Email',
    queryPattern: /\b(?:email|mail\s+id)\b/i,
    attributePattern: /^email$/i
  },
  {
    key: 'department',
    label: 'Department',
    queryPattern: /\bdepartment\b/i,
    attributePattern: /^department$/i
  },
  {
    key: 'location',
    label: 'Location',
    queryPattern: /\blocation\b/i,
    attributePattern: /^location$/i
  },
  {
    key: 'business_unit',
    label: 'Business Unit',
    queryPattern: /\b(?:business\s+unit|bu)\b/i,
    attributePattern: /^business unit$/i
  },
  {
    key: 'info_codes',
    label: 'Incident Information Codes',
    queryPattern: /\b(?:incident\s+info(?:rmation)?|info)\s+codes?\b/i,
    attributePattern: /^incident information codes$/i
  },
  {
    key: 'info',
    label: 'Incident Information',
    queryPattern: /\bincident\s+info(?:rmation)?(?!\s+codes?)\b/i,
    attributePattern: /^incident information$/i
  },
  {
    key: 'description',
    label: 'Description',
    queryPattern: /\bdescription\b/i,
    attributePattern: /^description$/i
  },
  {
    key: 'type',
    label: 'Type',
    queryPattern: /\b(?:control\s+type|type)\b/i,
    attributePattern: /^(?:control )?type$/i
  },
  {
    key: 'enforcement_type',
    label: 'Enforcement Type',
    queryPattern: /\benforcement(?:\s+type)?\b/i,
    attributePattern: /^enforcement(?: type)?$/i
  },
  {
    key: 'total_incidents',
    label: 'Total Incidents',
    queryPattern: /\b(?:total\s+incidents?|incident\s+count)\b/i,
    attributePattern: /^total incidents$/i
  },
  {
    key: 'category',
    label: 'Category',
    queryPattern: /\bcategory\b/i,
    attributePattern: /^category$/i
  },
  {
    key: 'member_count',
    label: 'Members',
    queryPattern: /\b(?:member\s+count|members?)\b/i,
    attributePattern: /^(?:member count|members)$/i
  },
  {
    key: 'percent_complete',
    label: 'Percent Complete',
    queryPattern: /\b(?:percent\s+complete|completion|progress)\b/i,
    attributePattern: /^(?:percent complete|completion)$/i
  }
];

interface YesNoQuestion {
  candidate: string;
  fieldRule: FieldAliasRule;
}

function normalizeVal(v: unknown): string {
  return String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function isFullDetailsRequest(message: string): boolean {
  return /\b(?:details?|full\s+record|everything|all\s+(?:details|fields|info|attributes)|overview|summary|tell\s+me\s+about|explain|describe)\b/i.test(message);
}

function detectYesNoQuestion(message: string): YesNoQuestion | null {
  const clean = message.trim().replace(/[?!.,]+$/, '').trim();

  // Pattern A: "is Joonas.Haatainen the user of incident 106263:1008"
  //            "is Line Manager the role for 106263:1008"
  const patA = clean.match(
    /^(?:is|was)\s+["']?([a-z0-9_.@\- ]{2,60}?)["']?\s+(?:the\s+|a\s+)?(user|username|role|owner|manager|direct manager|investigator|status|state|priority|access point|entitlement|created by|department|location|email)\s+(?:of|for|in|on)\b/i
  );
  if (patA && patA[1] && patA[2]) {
    const rule = FIELD_RULES.find(r => r.queryPattern.test(patA[2]));
    if (rule) {
      return { candidate: patA[1].trim(), fieldRule: rule };
    }
  }

  // Pattern B: "is the user of incident 106263:1008 Joonas.Haatainen"
  //            "is the status of 106263:1008 CLOSED"
  const patB = clean.match(
    /^(?:is|was)\s+(?:the\s+)?(user|username|role|owner|manager|direct manager|investigator|status|state|priority|access point|entitlement|created by|department|location|email)\s+(?:of|for|in|on)\s+(?:the\s+)?(?:incident|control|certification|certificate|user|role)?\s*["']?[a-z0-9_:.\-@]+["']?\s+(?:equal\s+to\s+)?["']?([a-z0-9_.@\- ]{2,60})["']?$/i
  );
  if (patB && patB[1] && patB[2]) {
    const rule = FIELD_RULES.find(r => r.queryPattern.test(patB[1]));
    if (rule) {
      return { candidate: patB[2].trim(), fieldRule: rule };
    }
  }

  return null;
}

function detectRequestedFields(
  message: string,
  rows: Array<{ attribute: string; value: any }> = []
): FieldAliasRule[] {
  if (isFullDetailsRequest(message)) return [];
  const matched: FieldAliasRule[] = [];
  for (const rule of FIELD_RULES) {
    if (rule.queryPattern.test(message)) {
      // Avoid double-matching 'user' when the message is only asking about a user ID/record like "who is user JSMITH"
      if (rule.key === 'user' && /\b(?:who\s+is|details|profile)\b/i.test(message)) continue;
      // Avoid matching generic parent rule when its more-specific sibling already matched
      if (rule.key === 'role' && matched.some(m => m.key === 'conflicting_roles')) continue;
      if (rule.key === 'type' && matched.some(m => m.key === 'access_point_type' || m.key === 'enforcement_type')) continue;
      matched.push(rule);
    }
  }
  if (matched.length > 0) return matched;

  // Dynamic fallback: match ANY attribute name directly from the record's own table
  // (e.g. "First Name", "Last Name", "User ID", "Data Source", "Closed By", etc.)
  const lowerMsg = message.toLowerCase();
  const seen = new Set<string>();
  const sortedAttrs = [...rows]
    .map(r => String(r.attribute || '').trim())
    .filter(a => a.length >= 3 && !/^(?:incident id|control id)$/i.test(a))
    .sort((a, b) => b.length - a.length);

  for (const attr of sortedAttrs) {
    const key = attr.toLowerCase();
    if (seen.has(key)) continue;
    const re = new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`, 'i');
    if (re.test(lowerMsg)) {
      seen.add(key);
      matched.push({
        key: `dyn_${key.replace(/\s+/g, '_')}`,
        label: attr,
        queryPattern: re,
        attributePattern: new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
      });
    }
  }
  return matched;
}

function getRecordLabel(intent: string, params: Record<string, any>, rows: Array<{ attribute: string; value: any }>): string {
  const findVal = (re: RegExp) => rows.find(r => re.test(r.attribute))?.value;
  if (intent === 'INCIDENT_DETAILS') {
    const id = params?.incidentId || findVal(/^incident id$/i);
    return id ? `incident **${id}**` : 'this incident';
  }
  if (intent === 'CONTROL_DETAILS') {
    const id = params?.controlId || findVal(/^control id$/i);
    return id ? `control **${id}**` : 'this control';
  }
  if (intent === 'CERTIFICATION_DETAILS') {
    const id = params?.certificationId || params?.certificationName || findVal(/^certification id$/i);
    return id ? `certification **${id}**` : 'this certification';
  }
  if (intent === 'GET_USER') {
    const u = params?.username || findVal(/^username$/i);
    return u ? `user **${u}**` : 'this user';
  }
  if (intent === 'ROLE_DETAILS') {
    const r = params?.roleName || findVal(/^role name$/i);
    return r ? `role **${r}**` : 'this role';
  }
  return 'this record';
}

export interface FocusedResponseResult {
  message: string;
  structuredData: any;
  applied: 'yes_no' | 'field_focus' | 'none';
}

/**
 * Applies the 3 response-focus rules to any *_DETAILS intent response.
 * Safe no-op for non-detail intents, notFound results, or full-detail requests.
 */
export function applyFieldFocus(
  message: string,
  intent: string,
  params: Record<string, any>,
  currentAnswer: string,
  structuredData: any
): FocusedResponseResult {
  if (!DETAIL_INTENTS.has(intent) || !structuredData) {
    return { message: currentAnswer, structuredData, applied: 'none' };
  }

  const table = structuredData.table;
  const rows: Array<{ id?: string; attribute: string; value: any }> = Array.isArray(table?.rows)
    ? table.rows
    : [];

  // Only applies to attribute/value detail tables
  if (!table || table.type !== 'general' || rows.length === 0 || typeof rows[0]?.attribute !== 'string') {
    return { message: currentAnswer, structuredData, applied: 'none' };
  }

  const recordLabel = getRecordLabel(intent, params || {}, rows);

  // RULE 1: Yes/No verification question
  const yesNo = detectYesNoQuestion(message);
  if (yesNo) {
    const matchingRows = rows.filter(r => yesNo.fieldRule.attributePattern.test(r.attribute));
    if (matchingRows.length > 0) {
      const candNorm = normalizeVal(yesNo.candidate);
      const valuesToCheck = matchingRows
        .map(r => String(r.value ?? '').trim())
        .filter(v => v && v !== '—' && v !== '-');

      // Also support matching "First Last" when checking 'user'
      if (yesNo.fieldRule.key === 'user') {
        const first = rows.find(r => /^first name$/i.test(r.attribute))?.value;
        const last = rows.find(r => /^last name$/i.test(r.attribute))?.value;
        const full = [first, last].filter(v => v && v !== '—').join(' ').trim();
        if (full) valuesToCheck.push(full);
      }

      const isMatch = valuesToCheck.some(v => normalizeVal(v) === candNorm);
      const primaryRow = matchingRows.find(r => r.attribute.toLowerCase() === yesNo.fieldRule.label.toLowerCase()) || matchingRows[0];
      const actualVal = String(primaryRow?.value ?? '').trim() || '—';

      const first = rows.find(r => /^first name$/i.test(r.attribute))?.value;
      const last = rows.find(r => /^last name$/i.test(r.attribute))?.value;
      const fullName = yesNo.fieldRule.key === 'user'
        ? [first, last].filter(v => v && v !== '—').join(' ').trim()
        : '';
      const displayActual = fullName && normalizeVal(fullName) !== normalizeVal(actualVal)
        ? `**${actualVal}** (${fullName})`
        : `**${actualVal}**`;

      const answer = isMatch
        ? `**Yes** — **${yesNo.candidate}** is the ${yesNo.fieldRule.label.toLowerCase()} for ${recordLabel}${fullName && normalizeVal(fullName) !== normalizeVal(yesNo.candidate) ? ` (${fullName})` : ''}.`
        : `**No** — the ${yesNo.fieldRule.label.toLowerCase()} for ${recordLabel} is ${displayActual}, not **${yesNo.candidate}**.`;

      return {
        message: answer,
        structuredData: {
          ...structuredData,
          summary: answer,
          keyFindings: [],
          table: undefined,
          totalCount: 0,
          matchingCount: 0
        },
        applied: 'yes_no'
      };
    }
  }

  // RULE 2: Specific single / few field question
  const requested = detectRequestedFields(message, rows);
  if (requested.length >= 1 && requested.length <= 3) {
    const filteredRows = rows.filter(r => requested.some(rule => rule.attributePattern.test(r.attribute)));
    if (filteredRows.length > 0 && filteredRows.length < rows.length) {
      const parts: string[] = [];
      for (const rule of requested) {
        const primary = filteredRows.find(r => r.attribute.toLowerCase() === rule.label.toLowerCase())
          || filteredRows.find(r => rule.attributePattern.test(r.attribute));
        if (!primary) continue;
        const val = String(primary.value ?? '').trim() || '—';
        if (rule.key === 'user') {
          const first = rows.find(r => /^first name$/i.test(r.attribute))?.value;
          const last = rows.find(r => /^last name$/i.test(r.attribute))?.value;
          const fullName = [first, last].filter(v => v && v !== '—').join(' ').trim();
          parts.push(`**${rule.label}**: **${val}**${fullName && normalizeVal(fullName) !== normalizeVal(val) ? ` (${fullName})` : ''}`);
        } else {
          parts.push(`**${rule.label}**: **${val}**`);
        }
      }

      const answer = parts.length === 1
        ? `For ${recordLabel}, ${parts[0]}.`
        : `For ${recordLabel}: ${parts.join(' · ')}.`;

      // Hide the heavy paginated table for a single crisp field; keep compact filtered table for 2-3 fields
      const showCompactTable = requested.length > 1;
      return {
        message: answer,
        structuredData: {
          ...structuredData,
          summary: answer,
          keyFindings: [],
          table: showCompactTable
            ? { ...table, rows: filteredRows }
            : undefined,
          totalCount: showCompactTable ? filteredRows.length : 0,
          matchingCount: showCompactTable ? filteredRows.length : 0
        },
        applied: 'field_focus'
      };
    }
  }

  // RULE 3: Full details question — leave completely untouched
  return { message: currentAnswer, structuredData, applied: 'none' };
}
