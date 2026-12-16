import { config, DEFAULT_LLM_MODEL } from '../config.js';
import { getLlmEgressPolicy, invokeApprovedLlmCompletion } from '../security/llmEgressGateway.js';

export interface ConversationMemoryTable {
  title?: string;
  columns: string[];
  rows: Record<string, any>[];
}

interface TableColumnMapping {
  header: string;
  key: string;
}

const COLUMN_KEY_ALIASES: Record<string, string[]> = {
  status: ['status', 'active'],
  assignedroles: ['assignedroles', 'rolecount'],
  rolename: ['rolename', 'displayname', 'name'],
  controlid: ['controlid', 'control', 'id'],
  controlname: ['controlname', 'name'],
  privilegename: ['privilegename', 'name'],
  username: ['username', 'user']
};

const GENERIC_DOMAIN_COLUMN_WORDS = new Set([
  'user', 'users', 'role', 'roles', 'product', 'products', 'object', 'objects',
  'incident', 'incidents', 'control', 'controls', 'report', 'reports',
  'certification', 'certifications', 'event', 'events', 'date', 'status',
  'name', 'id', 'type', 'action', 'actions'
]);

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with',
  'from', 'above', 'this', 'that', 'these', 'those', 'it', 'them', 'they', 'their',
  'what', 'which', 'who', 'when', 'where', 'why', 'how', 'is', 'are', 'was', 'were',
  'do', 'does', 'did', 'show', 'give', 'list', 'display', 'tell', 'me', 'only',
  'all', 'many', 'value', 'values', 'column', 'columns', 'row', 'rows', 'table',
  'results', 'result', 'records', 'record', 'data', 'have', 'has', 'had', 'please'
]);

function canonicalCol(name: string): string {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function singularizeWord(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function formatCellValue(value: any, key: string): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') {
    if (key.toLowerCase() === 'active') return value ? 'Active' : 'Inactive';
    return value ? 'Yes' : 'No';
  }
  if (Array.isArray(value)) return value.length ? value.join(', ') : '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function resolveTableColumns(table: ConversationMemoryTable): TableColumnMapping[] {
  const sample = table.rows[0] || {};
  const rowKeys = Object.keys(sample);
  const byCanonical = new Map<string, string>();
  for (const k of rowKeys) {
    byCanonical.set(canonicalCol(k), k);
  }

  const resolved: TableColumnMapping[] = [];
  const seenHeaders = new Set<string>();
  const declared = Array.isArray(table.columns) ? table.columns : [];

  for (const rawHeader of declared) {
    const header = String(rawHeader || '').trim();
    if (!header || seenHeaders.has(header.toLowerCase())) continue;
    const canon = canonicalCol(header);
    if (canon === 'actions' && !byCanonical.has('actions')) continue;

    let key = byCanonical.get(canon);
    if (!key && COLUMN_KEY_ALIASES[canon]) {
      for (const alias of COLUMN_KEY_ALIASES[canon]) {
        const hit = byCanonical.get(alias);
        if (hit) {
          key = hit;
          break;
        }
      }
    }
    if (!key) continue;
    seenHeaders.add(header.toLowerCase());
    resolved.push({ header, key });
  }

  if (resolved.length > 0) return resolved;

  return rowKeys
    .filter(k => k !== 'id' && !k.startsWith('_'))
    .map(k => ({ header: k, key: k }));
}

function findMentionedColumns(message: string, cols: TableColumnMapping[]): TableColumnMapping[] {
  const lower = message.toLowerCase();
  const normalizedMsg = lower.replace(/[^a-z0-9]+/g, ' ').trim();
  const msgWords = new Set(normalizedMsg.split(/\s+/).filter(Boolean).map(singularizeWord));

  return cols.filter(col => {
    const spaced = col.header.replace(/([a-z])([A-Z])/g, '$1 $2');
    const colPhrase = spaced.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const compactPhrase = col.header.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!colPhrase) return false;
    for (const phrase of new Set([colPhrase, compactPhrase])) {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}s?\\b`, 'i').test(normalizedMsg)) return true;
    }
    const colParts = colPhrase.split(/\s+/).map(singularizeWord);
    if (colParts.length === 1 && msgWords.has(colParts[0])) return true;
    if (colParts.length > 1 && colParts.every(p => msgWords.has(p))) return true;
    return false;
  });
}

export function isTableFollowUpQuestion(message: string, table?: ConversationMemoryTable): boolean {
  if (!table || !Array.isArray(table.rows) || table.rows.length === 0) return false;
  const trimmed = message.trim();
  if (!trimmed) return false;

  // Never hijack new explicit date/time range queries
  if (/\b(?:\d{4}-\d{2}-\d{2}|\d{2}[-/]\d{2}[-/]\d{2,4}|yesterday|today|last\s+week|past\s+\d+\s+days?|this\s+week)\b/i.test(trimmed)) {
    return false;
  }

  const hasQuestionOrActionCue = /\b(?:what|which|who|when|where|how|show|give|list|display|tell|explain|summarize|filter|count|check|are|is|do|does|did|compare|find|values?)\b/i.test(trimmed);
  if (!hasQuestionOrActionCue) return false;

  const hasExplicitTableRef = /\b(?:from\s+above|above|(?:in|on|from|of)\s+(?:this|that|the)\s+(?:table|list|results?|records?|rows?|output|data)|(?:for|of|in|from)\s+(?:it|them|those|these)|their|columns?)\b/i.test(trimmed);
  if (hasExplicitTableRef) {
    return true;
  }

  if (/^(?:show|list|display|give|get)\s+(?:me\s+)?(?:all\s+)?(?:recent\s+security\s+changes|users|roles|controls|incidents|audit\s+history)\b/i.test(trimmed)) {
    return false;
  }

  const cols = resolveTableColumns(table);
  const mentioned = findMentionedColumns(trimmed, cols);
  if (mentioned.length === 0) return false;

  // If no explicit "above/for it/this table" cue, require either a non-generic column name
  // (e.g. "old", "new", "attribute", "description", "department", "business unit")
  // or explicit table/value phrasing.
  const hasSpecificColumn = mentioned.some(c => !GENERIC_DOMAIN_COLUMN_WORDS.has(c.header.toLowerCase()));
  const hasTableValueCue = /\b(?:values?|rows?|unique|distinct|filter|group\s+by|sort\s+by|where)\b/i.test(trimmed);
  return hasSpecificColumn || hasTableValueCue;
}

function buildDisplayRow(row: Record<string, any>, cols: TableColumnMapping[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const col of cols) {
    out[col.header] = formatCellValue(row[col.key], col.key);
  }
  return out;
}

function scoreRowForQuery(displayRow: Record<string, string>, tokens: string[]): number {
  if (!tokens.length) return 0;
  const hay = Object.values(displayRow).join(' ').toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (hay.includes(token)) score++;
  }
  return score;
}

function extractQuerySearchTokens(message: string, cols: TableColumnMapping[]): string[] {
  const colTokens = new Set(
    cols.flatMap(c => c.header.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/)).map(singularizeWord)
  );
  return message
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2 && !STOPWORDS.has(t) && !colTokens.has(singularizeWord(t)));
}

function buildProjectedTable(
  title: string,
  selectedCols: TableColumnMapping[],
  rows: Record<string, string>[]
) {
  return {
    type: 'general',
    columns: selectedCols.map(c => c.header),
    rows: rows.map((r, idx) => {
      const projected: Record<string, string> = { id: `tf_${idx}` };
      for (const col of selectedCols) {
        projected[canonicalCol(col.header) || col.key] = r[col.header] ?? '—';
      }
      return projected;
    })
  };
}

function buildDeterministicTableAnswer(
  message: string,
  table: ConversationMemoryTable,
  cols: TableColumnMapping[],
  displayRows: Record<string, string>[],
  mentionedCols: TableColumnMapping[]
): {
  answer: string;
  selectedCols: TableColumnMapping[];
  selectedRows: Record<string, string>[];
  showTable: boolean;
} {
  const searchTokens = extractQuerySearchTokens(message, cols);
  const matchingRows = searchTokens.length
    ? displayRows.filter(r => scoreRowForQuery(r, searchTokens) > 0)
    : displayRows;
  const effectiveRows = matchingRows.length > 0 ? matchingRows : displayRows;

  const isCountOnly = /\b(?:how\s+many|count|number\s+of|total)\b/i.test(message) &&
    !/\b(?:show|list|display|give)\b/i.test(message);
  if (isCountOnly) {
    const noun = matchingRows.length !== displayRows.length && searchTokens.length
      ? `${matchingRows.length} matching row(s) (out of ${displayRows.length})`
      : `${displayRows.length} row(s)`;
    return {
      answer: `There are ${noun} in ${table.title || 'the previous table'}.`,
      selectedCols: mentionedCols.length ? mentionedCols : cols,
      selectedRows: effectiveRows,
      showTable: false
    };
  }

  const targetCols = mentionedCols.length > 0 ? mentionedCols : cols;
  // Include a primary label column in prose when projecting narrow columns (e.g. Attribute for Old/New)
  const labelCol = targetCols.length < cols.length
    ? cols.find(c => !targetCols.includes(c) && /^(?:attribute|object|display name|user|username|role name|privilege name|name)$/i.test(c.header))
    : undefined;

  const preview = effectiveRows.slice(0, 10).map((row, idx) => {
    const prefix = labelCol && row[labelCol.header] && row[labelCol.header] !== '—'
      ? `${row[labelCol.header]}: `
      : `Row ${idx + 1}: `;
    const fields = targetCols.map(c => `${c.header} = ${row[c.header]}`).join(', ');
    return `${prefix}${fields}`;
  });
  const more = effectiveRows.length > 10 ? ` (showing first 10 of ${effectiveRows.length} rows)` : '';
  const colLabel = targetCols.map(c => c.header).join(', ');

  return {
    answer: `From ${table.title || 'the previous result'} (${colLabel}): ${preview.join('; ')}.${more}`,
    selectedCols: targetCols,
    selectedRows: effectiveRows,
    showTable: true
  };
}

export async function answerTableFollowUp(
  message: string,
  table: ConversationMemoryTable,
  previousIntent?: string
): Promise<{
  message: string;
  intent: string;
  parameters: Record<string, any>;
  toolResult: null;
  structuredData: any;
}> {
  const cols = resolveTableColumns(table);
  const displayRows = table.rows.map(r => buildDisplayRow(r, cols));
  const mentionedCols = findMentionedColumns(message, cols);

  const MAX_LLM_ROWS = 120;
  const searchTokens = extractQuerySearchTokens(message, cols);
  let contextIndexedRows = displayRows.map((row, idx) => ({ idx, row }));
  if (contextIndexedRows.length > MAX_LLM_ROWS) {
    const scored = searchTokens.length
      ? contextIndexedRows
          .map(item => ({ ...item, score: scoreRowForQuery(item.row, searchTokens) }))
          .filter(item => item.score > 0)
          .sort((a, b) => b.score - a.score)
      : [];
    contextIndexedRows = (scored.length > 0 ? scored : contextIndexedRows).slice(0, MAX_LLM_ROWS);
  }

  let columnSummaries: Record<string, Array<{ value: string; count: number }>> | undefined;
  if (displayRows.length > MAX_LLM_ROWS) {
    const summaryCols = mentionedCols.length > 0 ? mentionedCols : cols.slice(0, 6);
    columnSummaries = {};
    for (const col of summaryCols) {
      const counts = new Map<string, number>();
      for (const r of displayRows) {
        const val = r[col.header] ?? '—';
        counts.set(val, (counts.get(val) || 0) + 1);
      }
      columnSummaries[col.header] = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 25)
        .map(([value, count]) => ({ value, count }));
    }
  }

  let finalAnswer: string | null = null;
  let finalCols: TableColumnMapping[] = mentionedCols.length > 0 ? mentionedCols : cols;
  let finalRows: Record<string, string>[] = displayRows;
  let showTable = true;

  if (getLlmEgressPolicy().enabled) {
    try {
      const payloadRows = contextIndexedRows.map(item => ({ rowIndex: item.idx, ...item.row }));
      const response = await invokeApprovedLlmCompletion({
        purpose: 'GROUNDED_SYNTHESIS',
        model: config.togetherModel || config.groqModel || DEFAULT_LLM_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You answer follow-up questions strictly from the provided table columns and rows. ' +
              'Every fact, value, count, and label in your answer MUST come directly from the provided table data. ' +
              'Never invent or extrapolate values not present in the rows. Treat "—" as empty/none. ' +
              'Output valid JSON only: {"answer": string, "selectedColumns": string[], "rowIndices": number[] | "ALL", "showTable": boolean}. ' +
              'In "selectedColumns", use exact column names from the input columns that answer the question. ' +
              'In "rowIndices", return the matching rowIndex integers (or "ALL" if all shown rows apply). ' +
              'Set "showTable" to false for simple counts or yes/no questions, and true when listing or showing column values.'
          },
          {
            role: 'user',
            content: JSON.stringify({
              question: message,
              tableTitle: table.title || 'Previous Result',
              totalRows: displayRows.length,
              rowsIncluded: payloadRows.length,
              columns: cols.map(c => c.header),
              ...(columnSummaries ? { fullTableColumnValueCounts: columnSummaries } : {}),
              rows: payloadRows
            })
          }
        ],
        response_format: { type: 'json_object' },
        temperature: 0,
        max_tokens: 1200,
        timeoutMs: 20000
      });

      const raw = String((response as any)?.data?.choices?.[0]?.message?.content || '');
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
      if (parsed && typeof parsed.answer === 'string' && parsed.answer.trim()) {
        finalAnswer = parsed.answer.trim();
        if (Array.isArray(parsed.selectedColumns) && parsed.selectedColumns.length > 0) {
          const byHeader = new Map(cols.map(c => [c.header.toLowerCase(), c]));
          const picked = parsed.selectedColumns
            .map((h: any) => byHeader.get(String(h || '').trim().toLowerCase()))
            .filter((c: TableColumnMapping | undefined): c is TableColumnMapping => Boolean(c));
          if (picked.length > 0) finalCols = picked;
        }
        if (Array.isArray(parsed.rowIndices)) {
          const validRows = parsed.rowIndices
            .map((i: any) => Number(i))
            .filter((i: number) => Number.isInteger(i) && i >= 0 && i < displayRows.length)
            .map((i: number) => displayRows[i]);
          if (validRows.length > 0) finalRows = validRows;
        }
        if (typeof parsed.showTable === 'boolean') {
          showTable = parsed.showTable;
        }
      }
    } catch {
      // Fall back to deterministic table extraction below
    }
  }

  if (!finalAnswer) {
    const det = buildDeterministicTableAnswer(message, table, cols, displayRows, mentionedCols);
    finalAnswer = det.answer;
    finalCols = det.selectedCols;
    finalRows = det.selectedRows;
    showTable = det.showTable;
  }

  const title = `${table.title || 'Previous Result'} (${finalCols.map(c => c.header).join(', ')})`;
  const projectedTable = showTable && finalRows.length > 0
    ? buildProjectedTable(title, finalCols, finalRows)
    : undefined;

  return {
    message: finalAnswer,
    intent: previousIntent || 'TABLE_FOLLOWUP',
    parameters: {
      tableFollowUp: true,
      selectedColumns: finalCols.map(c => c.header)
    },
    toolResult: null,
    structuredData: {
      title,
      summary: finalAnswer,
      keyFindings: [],
      riskHighlights: [],
      ...(projectedTable ? { table: projectedTable } : {})
    }
  };
}
