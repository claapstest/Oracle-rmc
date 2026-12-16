import { schemaLinkingService } from './schemaLinkingService.js';
import { textToSqlService } from './textToSqlService.js';
import { sqlValidatorService, computeQueryTemplateId } from './sqlValidatorService.js';
import { sourceRoutingService } from './sourceRoutingService.js';
import { resultVerificationService } from './resultVerificationService.js';
import { groundedAnswerService, GroundedAnswerResult } from './groundedAnswerService.js';
import { conversationContextService } from './conversationContextService.js';
import { observabilityTraceService, UniversalQueryTrace } from './observabilityTraceService.js';
import { redactForAuditLog } from '../security/auditRedaction.js';

export interface AIResponse {
  message: string;
  intent: string;
  parameters: any;
  toolResult: any;
  structuredData?: any;
  aiExplanation?: string;
}

export class UniversalDatabaseChatbotService {
  /**
   * Executes a universal, schema-aware query across any accessible PostgreSQL / Oracle database table.
   */
  public async processQuery(userQuery: string, context?: any, options?: { requiredFilterValue?: string }): Promise<AIResponse> {
    const startTime = Date.now();
    const requestId = `req_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const sessionId = (context && (context.sessionId || context.username || context.userId)) || 'default_session';

    // 1. Resolve Multi-Turn Conversation Context & Pronouns
    const { resolvedQuery, historySummary } = conversationContextService.resolveContextualQuery(sessionId, userQuery);

    // 2. Intelligent Schema Linking (Sub-schema selection)
    const linkedSchema = await schemaLinkingService.linkSchema(resolvedQuery);

    // 3. General-Purpose Text-to-SQL Generation
    let sqlPlan = await textToSqlService.generateSqlPlan(resolvedQuery, linkedSchema, historySummary);

    // If query was ambiguous or impossible to map to accessible tables
    if (sqlPlan.isAmbiguous || !sqlPlan.sql) {
      const explanation = sqlPlan.clarificationMessage || 'The requested information does not exist or is ambiguous in the accessible database tables.';
      const trace: UniversalQueryTrace = {
        requestId,
        timestamp: new Date().toISOString(),
        userQuestion: userQuery,
        resolvedFollowUp: resolvedQuery !== userQuery ? resolvedQuery : undefined,
        identifiedIntent: 'UNIVERSAL_DATABASE_QUERY',
        extractedEntities: linkedSchema.matchedEntities,
        relevantSchemaSelected: linkedSchema.selectedTables,
        selectedDatabaseSource: 'PostgreSQL Database',
        generatedSql: null,
        sqlParametersRedacted: [],
        sqlValidationPassed: false,
        validationError: explanation,
        executionTimeMs: Date.now() - startTime,
        returnedRecordCount: 0,
        dataFreshness: 'N/A',
        finalAnswerSummary: explanation,
        answerValidationStatus: 'AMBIGUOUS'
      };
      observabilityTraceService.logTrace(trace);

      return {
        message: explanation,
        intent: 'UNIVERSAL_DATABASE_QUERY',
        parameters: { query: userQuery, targetEntity: sqlPlan.targetEntity },
        toolResult: {
          tool: 'universalDatabaseQuery',
          parameters: { query: userQuery },
          dataSource: 'PostgreSQL Database',
          timestamp: new Date().toISOString(),
          success: false,
          error: explanation
        },
        structuredData: {
          title: 'Database Query Clarification',
          summary: explanation,
          keyFindings: [explanation],
          riskHighlights: []
        }
      };
    }

    // 4. Strict AST Parsing, Table Allowlists & Security Validation
    let validation = await sqlValidatorService.validateAndSanitizeSql(sqlPlan.sql);

    // Self-repair: the model's first SQL is sometimes malformed. Give it the validator's reason once.
    if (!validation.isValid) {
      const firstReason = validation.rejectionReason || 'invalid SQL';
      try {
        const retryPlan = await textToSqlService.generateSqlPlan(
          resolvedQuery,
          linkedSchema,
          `${historySummary || ''}\nYour previous SQL for this question was rejected by the validator: ${String(firstReason).slice(0, 300)}. ` +
            'Return one simple, valid PostgreSQL SELECT statement using only the listed tables and columns (no comments, no semicolons, no multiple statements).'
        );
        if (retryPlan.sql && !retryPlan.isAmbiguous) {
          const retryValidation = await sqlValidatorService.validateAndSanitizeSql(retryPlan.sql);
          if (retryValidation.isValid) {
            sqlPlan = retryPlan;
            validation = retryValidation;
          }
        }
      } catch (retryErr) {
        console.warn('[UniversalChatbot] SQL self-repair failed:', (retryErr as Error).message);
      }
    }
    if (!validation.isValid) {
      const rejection = validation.rejectionReason || 'Security rejection: unauthorized query structure.';
      console.warn(`[UniversalChatbot] Query rejected by security layer: ${rejection}`);

      const redactedParams = Array.isArray(sqlPlan.parameters)
        ? sqlPlan.parameters.map((p: any) => redactForAuditLog(p))
        : [];
      const trace: UniversalQueryTrace = {
        requestId,
        timestamp: new Date().toISOString(),
        userQuestion: userQuery,
        resolvedFollowUp: resolvedQuery !== userQuery ? resolvedQuery : undefined,
        identifiedIntent: 'UNIVERSAL_DATABASE_QUERY',
        extractedEntities: linkedSchema.matchedEntities,
        relevantSchemaSelected: validation.tablesUsed,
        selectedDatabaseSource: 'PostgreSQL Database',
        generatedSql: computeQueryTemplateId(sqlPlan.sql),
        sqlParametersRedacted: redactedParams,
        sqlValidationPassed: false,
        validationError: rejection,
        executionTimeMs: Date.now() - startTime,
        returnedRecordCount: 0,
        dataFreshness: 'N/A',
        finalAnswerSummary: rejection,
        answerValidationStatus: 'FAILED'
      };
      observabilityTraceService.logTrace(trace);

      return {
        // Validator details stay in the logs and trace; the user gets a plain-language reply.
        message: "I couldn't turn that question into a safe database lookup. Could you rephrase it a little more specifically, for example naming the user, role, privilege or control you mean?",
        intent: 'UNIVERSAL_DATABASE_QUERY',
        parameters: { query: userQuery, queryTemplateId: computeQueryTemplateId(sqlPlan.sql) },
        toolResult: {
          tool: 'universalDatabaseQuery',
          parameters: { query: userQuery },
          dataSource: 'PostgreSQL Database',
          timestamp: new Date().toISOString(),
          success: false,
          status: 'unsupported',
          error: rejection
        },
        structuredData: {
          title: 'Could not answer that one',
          summary: "I couldn't turn that question into a safe database lookup. Could you rephrase it a little more specifically, for example naming the user, role, privilege or control you mean?",
          keyFindings: [],
          riskHighlights: []
        }
      };
    }

    // An alternative entity lookup must actually filter on the missing name. This
    // prevents an unrelated list generated by the model from replacing "not found".
    if (options?.requiredFilterValue) {
      const requested = options.requiredFilterValue.toLowerCase();
      const whereClause = validation.sanitizedSql.match(/\bwhere\b[\s\S]*/i)?.[0] || '';
      const hasBoundFilter = (sqlPlan.parameters || []).some((value: unknown, index: number) => {
        const normalized = String(value ?? '').replace(/^%+|%+$/g, '').trim().toLowerCase();
        return normalized === requested && new RegExp(`\\$${index + 1}(?!\\d)`).test(whereClause);
      });
      if (!hasBoundFilter) {
        return {
          message: 'The alternative lookup could not reliably identify the requested name.',
          intent: 'UNIVERSAL_DATABASE_QUERY', parameters: {},
          toolResult: { success: false, status: 'unsupported' }
        };
      }
    }

    // 5. Source Routing and Safe Read-Only Execution
    const queryTemplateId = validation.queryTemplateId || computeQueryTemplateId(validation.sanitizedSql);
    const redactedParams = Array.isArray(sqlPlan.parameters)
      ? sqlPlan.parameters.map((p: any) => redactForAuditLog(p))
      : [];

    const queryResult = await sourceRoutingService.executeValidatedQuery(
      validation.sanitizedSql,
      sqlPlan.parameters,
      { targetEntity: sqlPlan.targetEntity }
    );

    if (!queryResult.success) {
      const safeErr = queryResult.error || 'Read-only database execution failed.';
      observabilityTraceService.logTrace({
        requestId,
        timestamp: new Date().toISOString(),
        userQuestion: userQuery,
        resolvedFollowUp: resolvedQuery !== userQuery ? resolvedQuery : undefined,
        identifiedIntent: 'UNIVERSAL_DATABASE_QUERY',
        extractedEntities: linkedSchema.matchedEntities,
        relevantSchemaSelected: validation.tablesUsed,
        selectedDatabaseSource: queryResult.databaseSource,
        generatedSql: queryTemplateId,
        sqlParametersRedacted: redactedParams,
        sqlValidationPassed: true,
        executionTimeMs: queryResult.executionTimeMs,
        returnedRecordCount: 0,
        dataFreshness: 'N/A',
        databaseErrors: safeErr,
        finalAnswerSummary: safeErr,
        answerValidationStatus: 'FAILED'
      });

      return {
        message: `Unable to execute database query safely: ${safeErr}`,
        intent: 'UNIVERSAL_DATABASE_QUERY',
        parameters: { query: userQuery, queryTemplateId },
        toolResult: {
          tool: 'universalDatabaseQuery',
          parameters: { query: userQuery, queryTemplateId },
          dataSource: queryResult.databaseSource,
          timestamp: new Date().toISOString(),
          success: false,
          status: safeErr.toLowerCase().includes('timeout') || safeErr.toLowerCase().includes('econnrefused') ? 'unavailable' : 'failed',
          error: safeErr
        },
        structuredData: {
          title: 'Database Query Error',
          summary: safeErr,
          keyFindings: ['No database rows were fabricated after execution failure or timeout.'],
          riskHighlights: []
        }
      };
    }

    console.log(
      `[UniversalDB] template=${queryTemplateId} | tables=[${validation.tablesUsed.join(', ')}] | rows=${queryResult.rowCount} | paramCount=${redactedParams.length} | latency=${Date.now() - startTime}ms`
    );

    // 6. Deep Result Verification & Semantic Checks
    const verification = resultVerificationService.verifyResult(queryResult, resolvedQuery);

    // 7. Grounded Answer Synthesis
    const grounded = await groundedAnswerService.generateGroundedAnswer(
      resolvedQuery,
      queryResult,
      verification,
      validation.sanitizedSql
    );

    // 8. Record Multi-turn Conversational Memory
    const primaryResultIds = verification.cleanRows.slice(0, 5).map(
      r => String(r.id || r.certification_id || r.role_code || r.username || r.control_id || '')
    ).filter(Boolean);

    conversationContextService.recordTurn(sessionId, {
      id: requestId,
      timestamp: new Date().toISOString(),
      userQuery,
      resolvedQuery,
      targetEntity: sqlPlan.targetEntity,
      activeFilters: {},
      lastResultIds: primaryResultIds,
      lastSqlUsed: validation.sanitizedSql
    });

    // 9. Structured Observability Trace (safe template ID + redacted parameters)
    const trace: UniversalQueryTrace = {
      requestId,
      timestamp: new Date().toISOString(),
      userQuestion: userQuery,
      resolvedFollowUp: resolvedQuery !== userQuery ? resolvedQuery : undefined,
      identifiedIntent: 'UNIVERSAL_DATABASE_QUERY',
      extractedEntities: linkedSchema.matchedEntities,
      relevantSchemaSelected: validation.tablesUsed,
      selectedDatabaseSource: queryResult.databaseSource,
      generatedSql: queryTemplateId,
      sqlParametersRedacted: redactedParams,
      sqlValidationPassed: true,
      executionTimeMs: queryResult.executionTimeMs,
      returnedRecordCount: queryResult.rowCount,
      dataFreshness: queryResult.isCached ? 'Cached Snapshot' : 'Live Synchronized',
      databaseErrors: queryResult.error || null,
      finalAnswerSummary: grounded.message,
      answerValidationStatus: verification.hasRows ? 'VERIFIED_FAITHFUL' : 'EMPTY_MATCH'
    };
    observabilityTraceService.logTrace(trace);

    // 10. Return frontend-compatible response
    return {
      message: grounded.message,
      intent: 'UNIVERSAL_DATABASE_QUERY',
      parameters: {
        query: userQuery,
        resolvedQuery,
        queryTemplateId,
        databaseSource: queryResult.databaseSource
      },
      toolResult: {
        tool: 'universalDatabaseQuery',
        parameters: { query: userQuery, queryTemplateId },
        dataSource: queryResult.databaseSource,
        timestamp: new Date().toISOString(),
        success: queryResult.success,
        status: 'success',
        data: verification.cleanRows
      },
      structuredData: grounded.structuredData,
      aiExplanation: grounded.aiExplanation
    };
  }
}

export const universalDatabaseChatbotService = new UniversalDatabaseChatbotService();
