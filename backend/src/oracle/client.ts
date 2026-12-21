import axios, { AxiosInstance, AxiosError } from 'axios';
import { config } from '../config.js';
import { oracleCredentialProvider, type OracleCredentials } from './credentialProvider.js';

export class OracleFusionClient {
  private client!: AxiosInstance;
  private currentBaseUrl = '';

  constructor() {
    this.recreateClient();
  }

  recreateClient() {
    this.applyCredentials({
      baseUrl: config.oracle.baseUrl,
      authType: config.oracle.authType,
      username: config.oracle.username,
      password: config.oracle.password,
      token: config.oracle.token,
    });
  }

  /**
   * Recreates the HTTP client using credentials from the credential provider (VYR-042).
   * Called by the ingestion pipeline before sync operations.
   */
  async recreateClientFromProvider(): Promise<void> {
    const creds = await oracleCredentialProvider.getCredentials();
    this.applyCredentials(creds);
  }

  private applyCredentials(creds: OracleCredentials): void {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };

    if (creds.authType === 'BEARER' && creds.token) {
      headers['Authorization'] = `Bearer ${creds.token}`;
    } else if (creds.authType === 'BASIC' && creds.username && creds.password) {
      const token = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
      headers['Authorization'] = `Basic ${token}`;
    }

    const activeBaseUrl = (creds.baseUrl || '').trim();
    this.currentBaseUrl = activeBaseUrl;
    if (!activeBaseUrl) {
      console.warn('[Oracle Config] No instance link configured. Set it in Oracle Integration (frontend) before requesting live data.');
    }
    console.log(`[Oracle Config] Active Base URL: ${activeBaseUrl || '(not configured)'}`);

    this.client = axios.create({
      baseURL: activeBaseUrl || 'https://oracle-instance-not-configured.invalid',
      headers,
      timeout: 30000,
    });
  }

  public requireInstanceConfigured(context = 'Oracle request'): void {
    const activeUrl = this.currentBaseUrl || config.oracle.baseUrl || '';
    if (!activeUrl.trim()) {
      throw new Error(`${context} failed: Oracle instance link is not configured. Please configure it in Oracle Integration (frontend) and try again.`);
    }
  }

  // Translate raw Axios errors into human-friendly business messages
  private handleError(error: unknown, context: string): never {
    if (axios.isAxiosError(error)) {
      const axiosError = error as AxiosError;
      const status = axiosError.response?.status;
      const responseData = axiosError.response?.data;
      
      console.error(`[Oracle Client Error] Context: ${context}, Status: ${status}, Detail:`, responseData ? JSON.stringify(responseData, null, 2) : axiosError.message);

      if (axiosError.code === 'ECONNABORTED' || axiosError.message.toLowerCase().includes('timeout')) {
        throw new Error(
          'Oracle Fusion did not respond within the configured timeout'
        );
      }
      if (status === 400) {
        const errDetail = typeof responseData === 'object' && responseData !== null
          ? (responseData as any)?.detail || (responseData as any)?.['o:errorDetails']?.[0]?.detail || (responseData as any)?.message || (responseData as any)?.title || JSON.stringify(responseData)
          : String(responseData || '');
        const lower = errDetail.toLowerCase();
        if (lower.includes('businessobject') || lower.includes('business object') || lower.includes('requires a business object')) {
          throw new Error('Oracle Fusion requires a Business Object Type for this audit query.');
        }
        if (context.includes('Audit')) {
          throw new Error(errDetail || 'The audit history request was rejected by Oracle Fusion.');
        }
        throw new Error(
          errDetail || 'The resolved request was rejected by Oracle'
        );
      }
      if (status === 401) {
        throw new Error(
          'Oracle Fusion connection failed. We could not authenticate with the configured environment. Please check your credentials.'
        );
      }
      if (status === 403) {
        throw new Error(
          'Oracle Fusion access denied. The configured account does not have sufficient privileges to access security, SCIM, or audit APIs.'
        );
      }
      if (status === 404) {
        throw new Error(
          `Oracle Fusion resource not found. The endpoint associated with ${context} could not be located on the server.`
        );
      }
      if (status && status >= 500) {
        throw new Error(
          'Oracle Fusion server failure occurred while processing this request.'
        );
      }
      if (axiosError.code === 'ENOTFOUND' || !axiosError.response) {
        throw new Error(
          'Oracle Fusion host is unreachable. Please verify that the Base URL is correct and the server is online.'
        );
      }
    }
    
    throw new Error(`An error occurred while communicating with Oracle Fusion: ${(error as Error).message || error}`);
  }

  async testConnection(customConfig?: {
    baseUrl: string;
    authType: 'BASIC' | 'BEARER';
    username?: string;
    password?: string;
    token?: string;
  }): Promise<{ success: boolean; status: 'SUCCESS' | 'AUTH_FAILED' | 'FORBIDDEN' | 'UNREACHABLE' | 'ENDPOINT_UNAVAILABLE' | 'ERROR'; message: string }> {
    let testClient = this.client;
    
    if (customConfig) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };

      if (customConfig.authType === 'BEARER' && customConfig.token) {
        headers['Authorization'] = `Bearer ${customConfig.token}`;
      } else if (customConfig.authType === 'BASIC' && customConfig.username && customConfig.password) {
        const token = Buffer.from(`${customConfig.username}:${customConfig.password}`).toString('base64');
        headers['Authorization'] = `Basic ${token}`;
      }

      testClient = axios.create({
        baseURL: customConfig.baseUrl,
        headers,
        timeout: 10000,
      });
    } else {
      if (!config.oracle.baseUrl) {
        return { success: false, status: 'ERROR', message: 'Oracle Fusion Base URL is not configured. Please enter a valid URL.' };
      }
    }

    try {
      await testClient.get('/hcmRestApi/scim/Users', { params: { count: 1 } });
      return { 
        success: true, 
        status: 'SUCCESS',
        message: 'Connection successful. Successfully connected to Oracle Fusion SCIM API.' 
      };
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        const code = error.code;
        
        if (status === 401) {
          return {
            success: false,
            status: 'AUTH_FAILED',
            message: 'Authentication failed. Please verify that the Oracle username and password (or Bearer token) are correct.'
          };
        }
        if (status === 403) {
          return {
            success: false,
            status: 'FORBIDDEN',
            message: 'Access forbidden. The configured account does not have sufficient privileges to access SCIM APIs.'
          };
        }
        if (status === 404) {
          return {
            success: false,
            status: 'ENDPOINT_UNAVAILABLE',
            message: 'API endpoint unavailable. The Oracle SCIM Users API path (/hcmRestApi/scim/Users) could not be located on the server.'
          };
        }
        if (code === 'ECONNABORTED') {
          return {
            success: false,
            status: 'UNREACHABLE',
            message: 'Invalid/unreachable instance URL. Connection timed out. Oracle Fusion did not respond within the expected time.'
          };
        }
        if (code === 'ENOTFOUND' || !error.response) {
          return {
            success: false,
            status: 'UNREACHABLE',
            message: 'Invalid/unreachable instance URL. Oracle Fusion host is unreachable. Please verify that the Base URL is correct and the server is online.'
          };
        }
      }
      return { 
        success: false, 
        status: 'ERROR',
        message: `Connection failed: ${(error as Error).message || error}` 
      };
    }
  }

  async getUsers(params: { count?: number; startIndex?: number; filter?: string } = {}) {
    try {
      const response = await this.client.get('/hcmRestApi/scim/Users', {
        params: {
          count: params.count || 50,
          startIndex: params.startIndex || 1,
          filter: params.filter,
        },
      });
      return response.data;
    } catch (error) {
      this.handleError(error, 'Get Users API');
    }
  }

  async getUser(userId: string) {
    try {
      const response = await this.client.get(`/hcmRestApi/scim/Users/${userId}`);
      return response.data;
    } catch (error) {
      this.handleError(error, `Get User API for user ID "${userId}"`);
    }
  }

  async getRoles(params: { count?: number; startIndex?: number; filter?: string } = {}) {
    try {
      const response = await this.client.get('/hcmRestApi/scim/Roles', {
        params: {
          count: params.count || 50,
          startIndex: params.startIndex || 1,
          filter: params.filter,
        },
      });
      return response.data;
    } catch (error) {
      this.handleError(error, 'Get Roles API');
    }
  }

  async getUsersByRole(roleName: string) {
    try {
      // Endpoint syntax: match by displayName or role code (name)
      const response = await this.client.get('/hcmRestApi/scim/Roles', {
        params: {
          filter: `displayName eq "${roleName}" or name eq "${roleName}"`,
        },
      });
      return response.data;
    } catch (error) {
      this.handleError(error, `Get Users by Role API for role "${roleName}"`);
    }
  }

  async getPublicWorkers(params: { limit?: number; offset?: number; expand?: string } = {}) {
    try {
      this.requireInstanceConfigured('Public Workers');
      const response = await this.client.get('/hcmRestApi/resources/11.13.18.05/publicWorkers', {
        params: {
          limit: params.limit ?? 500,
          offset: params.offset ?? 0,
          expand: params.expand ?? 'assignments',
        },
      });
      return response.data;
    } catch (error) {
      this.handleError(error, 'Public Workers API');
    }
  }

  async getUserAccounts(params: { limit?: number; offset?: number; expand?: string; onlyData?: boolean } = {}) {
    try {
      this.requireInstanceConfigured('User Accounts');
      const response = await this.client.get('/hcmRestApi/resources/11.13.18.05/userAccounts', {
        params: {
          limit: params.limit ?? 100,
          offset: params.offset ?? 0,
          expand: params.expand ?? 'userAccountRoles',
          onlyData: params.onlyData ?? true,
        },
      });
      return response.data;
    } catch (error) {
      this.handleError(error, 'User Accounts API');
    }
  }

  async getWorkerAssignments(personId: string | number) {
    try {
      this.requireInstanceConfigured('Worker Assignments');
      const response = await this.client.get(
        `/hcmRestApi/resources/11.13.18.05/publicWorkers/${encodeURIComponent(String(personId))}/child/assignments`
      );
      return response.data;
    } catch (error) {
      this.handleError(error, `Worker Assignments API for PersonId "${personId}"`);
    }
  }

  async getAssignmentManagers(personId: string | number, assignmentId: string | number) {
    try {
      this.requireInstanceConfigured('Assignment Managers');
      const response = await this.client.get(
        `/hcmRestApi/resources/11.13.18.05/publicWorkers/${encodeURIComponent(String(personId))}/child/assignments/${encodeURIComponent(String(assignmentId))}/child/managers`
      );
      return response.data;
    } catch (error) {
      this.handleError(error, `Assignment Managers API for PersonId "${personId}"`);
    }
  }

  async getAuditHistory(
    payload: {
      product?: string;
      businessObjectType?: string;
      fromDate?: string;
      toDate?: string;
      username?: string;
      eventType?: string;
      includeChildObjects?: string;
      includeImpersonator?: string;
      includeAttributes?: string;
      attributeDetailMode?: string;
      includeExtendedObjectIdentifierColumns?: string;
    } = {},
    options: {
      pageNumber?: number;
      pageSize?: number;
      timeout?: number;
    } = {}
  ) {
    try {
      const pageNumber = options.pageNumber || 1;
      const pageSize = options.pageSize || 500;
      const timeout = options.timeout ?? 85000;
      // Oracle fndAuditRESTService returns truncated results when ?pageNumber=1&pageSize=500 is passed;
      // omit query params on page 1 so Oracle returns the full unpaginated auditData set (matching Postman).
      const path = pageNumber > 1
        ? `/fscmRestApi/fndAuditRESTService/audittrail/getaudithistory?pageNumber=${pageNumber}&pageSize=${pageSize}`
        : `/fscmRestApi/fndAuditRESTService/audittrail/getaudithistory`;
      console.log(`[Oracle Audit Request] Path: ${path} (timeout=${timeout}ms)`);
      console.log(`[Oracle Audit Request] Body: ${JSON.stringify(payload)}`);
      
      const response = await this.client.post(path, payload, { timeout });
      return response.data;
    } catch (error) {
      this.handleError(error, 'Get Audit History API');
    }
  }

  /**
   * Streams only the first few lines/bytes of getaudithistory to extract "pageSize" (or "totalResults")
   * and immediately destroys the stream so large auditData arrays are never downloaded.
   */
  async getAuditHistoryCountFast(
    payload: Record<string, any>,
    timeout = 30000
  ): Promise<{ count: number; verified: boolean }> {
    const path = `/fscmRestApi/fndAuditRESTService/audittrail/getaudithistory`;
    try {
      const response = await this.client.post(path, payload, {
        timeout,
        responseType: 'stream'
      });

      const stream = response.data as NodeJS.ReadableStream & { destroy?: () => void };
      return await new Promise<{ count: number; verified: boolean }>((resolve, reject) => {
        let headBuffer = '';
        let settled = false;

        const finish = (count: number, verified = false) => {
          if (settled) return;
          settled = true;
          try {
            stream.destroy?.();
          } catch (_) {}
          resolve({ count, verified });
        };

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          try {
            stream.destroy?.();
          } catch (_) {}
          reject(err);
        };

        stream.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          headBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');

          if (/"status"\s*:\s*"FAIL"/i.test(headBuffer)) {
            fail(new Error('Oracle audit count request returned a failure status.'));
            return;
          }

          const totalMatch = headBuffer.match(/"totalResults"\s*:\s*"?(\d+)"?/i);
          if (totalMatch) {
            finish(parseInt(totalMatch[1], 10) || 0, true);
            return;
          }

          const pageSizeMatch = headBuffer.match(/"pageSize"\s*:\s*"?(\d+)"?/i);
          if (pageSizeMatch) {
            finish(parseInt(pageSizeMatch[1], 10) || 0);
            return;
          }

          if (headBuffer.length >= 4096) {
            // Head bytes read without pageSize; avoid downloading full body
            finish(0);
          }
        });

        stream.on('end', () => {
          if (settled) return;
          const totalMatch = headBuffer.match(/"totalResults"\s*:\s*"?(\d+)"?/i);
          if (totalMatch) {
            finish(parseInt(totalMatch[1], 10) || 0, true);
            return;
          }
          const pageSizeMatch = headBuffer.match(/"pageSize"\s*:\s*"?(\d+)"?/i);
          if (!pageSizeMatch) {
            try {
              const body = JSON.parse(headBuffer);
              if (String(body?.status || '').toUpperCase() !== 'FAIL' && Array.isArray(body?.auditData) && body.auditData.length === 0) {
                finish(0, true);
                return;
              }
            } catch { /* unrecognized response remains unverified */ }
          }
          finish(pageSizeMatch ? parseInt(pageSizeMatch[1], 10) || 0 : 0);
        });

        stream.on('error', (err: Error) => {
          if (settled) return;
          fail(err);
        });
      });
    } catch (error) {
      this.handleError(error, 'Get Audit History Count API');
    }
  }

  async getRoleBriefing(roleCode: string) {
    const activeBaseUrl = config.oracle.baseUrl || 'https://mock.fusion.oracle.com';
    const path = '/fscmRestApi/resources/11.13.18.05/advancedAccessRequests/action/getRoleBriefing';
    const fullUrl = `${activeBaseUrl}${path}`;
    const body = { roleCodes: [roleCode] };

    console.log(`[Role Briefing] Request started for role "${roleCode}"`);
    console.log(`[Oracle Role Briefing Request] Endpoint: ${fullUrl}`);
    console.log(`[Oracle Role Briefing Request] Method: POST`);
    console.log(`[Oracle Role Briefing Request] Body: ${JSON.stringify(body)}`);
    console.log(`[Oracle Role Briefing Request] Timeout: 12000ms`);

    const tStart = Date.now();
    try {
      const response = await this.client.post(
        path,
        body,
        {
          headers: {
            'Content-Type': 'application/vnd.oracle.adf.action+json',
            'Accept': 'application/json'
          },
          timeout: 12000 // 12-second timeout for non-blocking enrichment
        }
      );
      const elapsed = Date.now() - tStart;
      console.log(`[Role Briefing] Oracle response received: ${elapsed}ms`);
      return response.data;
    } catch (error: any) {
      const elapsed = Date.now() - tStart;
      if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
        console.warn(`[Role Briefing] Request timeout after ${elapsed}ms for role "${roleCode}"`);
      } else {
        console.warn(`[Role Briefing] Request failed after ${elapsed}ms: ${error.message}`);
      }
      this.handleError(error, `Get Role Briefing API for role code "${roleCode}"`);
    }
  }

  async getAdvancedAccessRequests(options: { limit?: number; offset?: number; q?: string } = {}) {
    try {
      const params: Record<string, any> = {
        limit: options.limit || 25,
        offset: options.offset || 0,
      };
      if (options.q) {
        params.q = options.q;
      }
      const response = await this.client.get('/fscmRestApi/resources/11.13.18.05/advancedAccessRequests', {
        params,
      });
      return response.data;
    } catch (error) {
      this.handleError(error, 'Get Advanced Access Requests API');
    }
  }

  async getAccessRequestById(id: string) {
    try {
      const response = await this.client.get(`/fscmRestApi/resources/11.13.18.05/advancedAccessRequests/${encodeURIComponent(id)}`);
      return response.data;
    } catch (error) {
      this.handleError(error, `Get Access Request Detail API for ID "${id}"`);
    }
  }

  async getAdvancedControls(options: { limit?: number; offset?: number; q?: string; orderBy?: string } = {}) {
    try {
      const params: Record<string, any> = {
        limit: options.limit || 100,
        offset: options.offset || 0,
      };
      if (options.q) {
        params.q = options.q;
      }
      if (options.orderBy) {
        params.orderBy = options.orderBy;
      }
      const response = await this.client.get('/fscmRestApi/resources/11.13.18.05/advancedControls', {
        params,
      });
      return response.data;
    } catch (error) {
      this.handleError(error, 'Get Advanced Controls API');
    }
  }

  async getAdvancedControlById(controlId: string, expand: string = 'incidents') {
    try {
      const params: Record<string, any> = {};
      if (expand) {
        params.expand = expand;
      }
      const path = `/fscmRestApi/resources/11.13.18.05/advancedControls/${encodeURIComponent(controlId)}`;
      console.log(`[Oracle Client] GET ${path}${expand ? `?expand=${expand}` : ''}`);
      const response = await this.client.get(path, { params });
      return response.data;
    } catch (error) {
      this.handleError(error, `Get Advanced Control Detail API for ID "${controlId}"`);
    }
  }

  async getAdvancedControlHeader(controlId: string) {
    try {
      const path = `/fscmRestApi/resources/11.13.18.05/advancedControls/${encodeURIComponent(controlId)}`;
      console.log(`[Oracle Client] GET ${path} (Header only)`);
      const response = await this.client.get(path);
      return response.data;
    } catch (error) {
      this.handleError(error, `Get Advanced Control Header API for ID "${controlId}"`);
    }
  }

  async getAdvancedControlIncidents(
    controlId: string,
    options: {
      offset?: number;
      limit?: number;
      totalResults?: boolean;
      timeout?: number;
      fields?: string;
      onlyData?: boolean;
      orderBy?: string;
      q?: string;
    } = {}
  ) {
    try {
      const path = `/fscmRestApi/resources/11.13.18.05/advancedControls/${encodeURIComponent(controlId)}/child/incidents`;
      const params: Record<string, any> = {
        offset: options.offset ?? 0,
        limit: options.limit ?? 500,
      };
      if (options.totalResults !== undefined) {
        params.totalResults = options.totalResults;
      }
      if (options.fields) {
        params.fields = options.fields;
      }
      if (options.onlyData !== undefined) {
        params.onlyData = options.onlyData;
      }
      if (options.orderBy) {
        params.orderBy = options.orderBy;
      }
      if (options.q) {
        params.q = options.q;
      }

      const timeout = options.timeout || 120000; // 2-minute timeout for heavy count/page queries
      console.log(`[Oracle Client] GET ${path} offset=${params.offset} limit=${params.limit} totalResults=${params.totalResults ?? false} orderBy=${params.orderBy || 'none'} timeout=${timeout}ms`);

      const response = await this.client.get(path, {
        params,
        timeout,
      });
      return response.data;
    } catch (error: any) {
      const respData = error?.response?.data;
      const detailStr = typeof respData === 'object' && respData !== null
        ? (respData.detail || respData['o:errorDetails']?.[0]?.detail || JSON.stringify(respData))
        : String(respData || error?.message || '');

      if (
        detailStr.includes('GTG-3660354') ||
        detailStr.toLowerCase().includes("control analysis hasn't been run") ||
        detailStr.toLowerCase().includes('no incidents to view')
      ) {
        console.log(`[Oracle Client] Control ${controlId}: Analysis has not been run in Oracle Fusion. Returning 0 incidents.`);
        return { items: [], totalResults: 0, count: 0, hasMore: false };
      }

      this.handleError(error, `Get Advanced Control Incidents API for ID "${controlId}" (offset: ${options.offset ?? 0})`);
    }
  }
}

