import type { ToolExecutionResult } from '../tools/index.js';

// Deterministic response formatter for different security intents
export function buildStructuredResponse(
  intent: string,
  parameters: any,
  toolResult: ToolExecutionResult,
  synthesisJson: any
): any {
  const data = toolResult.data;
  const source = toolResult.dataSource;
  const timestamp = new Date(toolResult.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const summary = synthesisJson?.summary || `Retrieved security data from the ${source}.`;
  const keyFindings = synthesisJson?.keyFindings || [];
  let riskHighlights: string[] = synthesisJson?.riskHighlights || [];

  let title = 'Security Details';
  let table: any = undefined;
  let actions: any[] = [];
  let totalCount = Array.isArray(data) ? data.length : 1;
  let matchingCount = totalCount;

  switch (intent) {
    case 'LIST_USERS': {
      if (data?.isDuplicateReport) {
        const groups: any[] = data.duplicateAccounts || data.duplicates || [];
        title = 'Accounts Sharing an Email Address';
        totalCount = groups.length;
        matchingCount = groups.length;
        table = {
          type: 'duplicate_users',
          columns: ['Email', 'Accounts', 'Usernames'],
          rows: groups.map((g: any, i: number) => ({
            id: g.email || `g${i}`,
            email: g.email,
            accounts: Number(g.userCount || g.count || (Array.isArray(g.usernames) ? g.usernames.length : 0)),
            usernames: (g.usernames || []).join(', '),
          })),
        };
        break;
      }
      const filterType = parameters.filterType || 'NONE';
      const textFilter = parameters.filter || parameters.keyword;
      title = textFilter ? `Users Matching "${textFilter}"` :
              filterType === 'MULTIPLE_ROLES' ? 'Users with Multiple Roles' :
              filterType === 'NO_ROLES' ? 'Users Without Roles' :
              filterType === 'ADMIN_ROLES' ? 'Security Administrators' :
              filterType === 'HIGH_RISK' ? 'High-Risk Access Accounts' : 'Registered Application Users';

      const userArray = data?.users || (Array.isArray(data) ? data : []);
      totalCount = textFilter ? (data?.totalMatching ?? userArray.length) : (data?.totalAnalyzed || userArray.length);
      matchingCount = data?.totalMatching || userArray.length;

      table = {
        type: 'users',
        columns: Array.isArray(synthesisJson?.requestedColumns) && synthesisJson.requestedColumns.length > 0
          ? synthesisJson.requestedColumns
          : ['Display Name', 'Risk Level', 'Username', 'Status', 'Business Unit', 'Department', 'Job', 'Location', 'Manager', 'Assigned Roles', 'Actions'],
        rows: userArray.map((u: any) => ({
          id: u.userName,
          displayName: u.displayName,
          userName: u.userName,
          active: u.active,
          businessUnit: u.businessUnit || '',
          department: u.department || '',
          job: u.job || '',
          location: u.location || '',
          manager: u.manager || '',
          roleCount: u.roleCount !== undefined ? u.roleCount : (u.assignedRoles?.length || 0),
          riskLevel: u.riskLevel || 'Low',
          recommendation: u.recommendation || 'View Details'
        }))
      };

      if (filterType === 'MULTIPLE_ROLES') {
        const hasIndicator = riskHighlights.some((r: string) => r.toLowerCase().includes('multiple role') || r.toLowerCase().includes('risk indicator'));
        if (!hasIndicator) {
          riskHighlights = [
            `RISK INDICATOR: ${matchingCount} users have multiple role assignments. Multiple roles can increase privilege accumulation and may create excessive-access or Segregation-of-Duties risks. Review users with unusually high role counts or sensitive role combinations.`,
            ...riskHighlights
          ];
        }
      }

      actions = [
        { label: 'Explore Users List', actionType: 'NAVIGATE', params: { page: 'users', filter: filterType } }
      ];
      break;
    }

    case 'USERS_BY_ROLE': {
      const roleName = 
        data?.roleName || 
        (Array.isArray(parameters?.roles) && parameters.roles.length > 0
          ? parameters.roles.join(parameters.matchMode === 'OR' ? ' OR ' : ' AND ')
          : parameters?.roleName) || 
        'Role';
      const isMulti = (Array.isArray(data?.roles) && data.roles.length > 1) || (Array.isArray(parameters?.roles) && parameters.roles.length > 1);
      title = isMulti ? `Assigned Members: ${roleName}` : `Assigned Members: ${roleName}`;
      const memberArray = Array.isArray(data?.users) ? data.users : (Array.isArray(data) ? data : []);
      totalCount = data?.totalMatching !== undefined ? data.totalMatching : memberArray.length;
      matchingCount = totalCount;
      table = {
        type: 'users',
        columns: Array.isArray(synthesisJson?.requestedColumns) && synthesisJson.requestedColumns.length > 0
          ? synthesisJson.requestedColumns
          : ['Display Name', 'Risk Level', 'Username', 'Status', 'Business Unit', 'Department', 'Job', 'Location', 'Manager', 'Assigned Roles', 'Actions'],
        rows: memberArray.map((u: any) => ({
          id: u.userName,
          displayName: u.displayName,
          userName: u.userName,
          active: u.active,
          businessUnit: u.businessUnit || '',
          department: u.department || '',
          job: u.job || '',
          location: u.location || '',
          manager: u.manager || '',
          roleCount: u.roleCount !== undefined ? u.roleCount : (u.assignedRoles?.length || 0),
          riskLevel: u.riskLevel || 'Not assessed',
          recommendation: 'View Details'
        }))
      };
      actions = [
        { label: 'Open Roles Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
      ];
      break;
    }

    case 'ROLES_BY_USER':
    case 'GET_USER': {
      const targetUser = data?.displayName ? data : null;
      if (targetUser) {
        const catFilter = targetUser.filteredRoleCategory;
        const catName = catFilter ? catFilter.charAt(0) + catFilter.slice(1).toLowerCase() : '';
        title = catFilter
          ? `Assigned ${catName} Roles: ${targetUser.displayName}`
          : `Security Profile: ${targetUser.displayName}`;

        table = {
          type: 'general',
          columns: ['Attribute', 'Value'],
          rows: [
            { id: '1', attribute: 'Display Name', value: targetUser.displayName },
            { id: '2', attribute: 'Username', value: targetUser.userName },
            { id: '3', attribute: 'Status', value: targetUser.active ? 'Active' : 'Inactive' },
            ...([
              ['Person Number', targetUser.personNumber], ['Business Unit', targetUser.businessUnit], ['Department', targetUser.department],
              ['Job', targetUser.job], ['Location', targetUser.location], ['Manager', targetUser.manager],
            ] as Array<[string, any]>).map(([attribute, value], i) => ({ id: `p${i}`, attribute, value: value || '—' })),
            { 
              id: '4', 
              attribute: catFilter ? `${catName} Roles Configured` : 'Roles Configured', 
              value: catFilter
                ? `${targetUser.assignedRoles?.length || 0} active ${catName.toLowerCase()} role(s) assigned`
                : `${targetUser.assignedRoles?.length || 0} active roles assigned` 
            }
          ]
        };
        // "Which roles are assigned to X": list the roles themselves.
        if (intent === 'ROLES_BY_USER') {
          const roles = Array.isArray(targetUser.assignedRoles) ? targetUser.assignedRoles : [];
          title = catFilter ? `Assigned ${catName} Roles: ${targetUser.displayName}` : `Roles assigned to ${targetUser.displayName}`;
          table = {
            type: 'roles',
            columns: ['Role Name', 'Role Code', 'Category', 'Module'],
            rows: roles.map((r: any, i: number) => {
              const name = typeof r === 'string' ? r : (r.roleName || r.displayName || r.roleCode || '');
              const code = typeof r === 'string' ? '' : (r.roleCode || r.code || '');
              return { id: code || `r${i}`, displayName: name, roleName: name, roleCode: code || '—', category: (typeof r === 'string' ? '' : r.category) || '—', module: (typeof r === 'string' ? '' : r.module) || '—' };
            })
          };
          totalCount = roles.length;
          matchingCount = roles.length;
        }
        actions = [
          { 
            label: 'Deep Investigation Workspace', 
            actionType: 'INVESTIGATE', 
            params: { 
              type: 'user', 
              id: targetUser.userName, 
              name: targetUser.displayName,
              initialTab: intent === 'ROLES_BY_USER' ? 'ROLES' : 'OVERVIEW'
            }
          }
        ];
      }
      break;
    }

    case 'CONTROLS_OVERVIEW': {
      title = 'Advanced Controls Overview';
      table = {
        type: 'general',
        columns: ['Metric', 'Value'],
        rows: [
          { id: 'm1', attribute: 'Access Controls', value: String(data.accessControls) },
          { id: 'm2', attribute: 'Transaction Controls', value: String(data.transactionControls) },
          { id: 'm3', attribute: 'Active Controls', value: String(data.activeControls) },
          { id: 'm4', attribute: 'Inactive Controls', value: String(data.inactiveControls) },
          { id: 'm5', attribute: 'Total Controls', value: String(data.totalControls) },
          { id: 'm6', attribute: 'Total Incidents', value: Number(data.totalIncidents).toLocaleString() }
        ]
      };
      totalCount = 6;
      matchingCount = 6;
      actions = [
        { label: 'Open Controls Catalog', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }

    case 'CONTROLS_LIST': {
      const cList = Array.isArray(data?.controls) ? data.controls : [];
      totalCount = data?.totalControls ?? cList.length;
      matchingCount = data?.totalMatching ?? cList.length;
      const filterLabel = [parameters?.status, parameters?.type].filter(Boolean).join(' ').toLowerCase();
      title = parameters?.countOnly
        ? `Configured ${filterLabel ? filterLabel.charAt(0).toUpperCase() + filterLabel.slice(1) + ' ' : ''}Controls: ${matchingCount}`
        : `Controls (${matchingCount.toLocaleString()} matching)`;
      if (!parameters?.countOnly) {
        table = {
          type: 'controls',
          columns: ['Control', 'Name', 'Type', 'Status', 'State', 'Incidents', 'Created By', 'Creation Date'],
          rows: cList.map((c: any) => ({
            id: c.control,
            control: c.control,
            name: c.name,
            type: c.type,
            status: c.status,
            state: c.state,
            incidents: (c.incidents || 0).toLocaleString(),
            createdBy: c.createdBy || '—',
            creationDate: c.creationDate ? String(c.creationDate).replace('T', ' ').slice(0, 16) : '—'
          }))
        };
      }
      actions = [
        { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }

    case 'CONTROL_DETAILS': {
      if (data?.notFound) {
        title = 'Control Not Found';
        break;
      }
      const c = data.control;
      if (parameters?.countOnly) {
        title = `Incidents for ${c.name}: ${Number(data.incidentCount || 0).toLocaleString()}`;
        table = undefined;
        totalCount = Number(data.incidentCount || 0);
        matchingCount = 1;
        actions = [
          { label: 'View Incidents for Control', actionType: 'NAVIGATE', params: { page: 'risk-controls' } },
          { label: 'Open Controls Catalog', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
        ];
        riskHighlights = [];
        break;
      }
      title = `Control: ${c.name}`;
      const attrRows: any[] = [
        ['Control ID', c.control], ['Control Name', c.name], ['Type', c.type],
        ['Status', c.status], ['State', c.state],
        ['Total Incidents', Number(data.incidentCount || 0).toLocaleString()],
        ['Description', c.description || '—'], ['Enforcement Type', c.enforcement || '—'],
        ['Last Run', c.lastRun || '—'], ['Last Updated', c.lastUpdated || '—'],
        ['Latest Job ID', c.latestJob !== null && c.latestJob !== undefined ? String(c.latestJob) : '—'],
        ['Created By', c.createdBy || '—'], ['Creation Date', c.creationDate || '—'],
        ['Last Updated By', c.lastUpdatedBy || '—'], ['Scheduled By', c.scheduledBy || '—']
      ];
      table = {
        type: 'general',
        columns: ['Attribute', 'Value'],
        rows: attrRows.map(([attribute, value], i) => ({ id: `a${i}`, attribute, value }))
      };
      totalCount = attrRows.length;
      matchingCount = attrRows.length;
      actions = [
        { label: 'Open Controls Catalog', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }

    case 'INCIDENTS_LIST': {
      title = `Incidents — ${data.scopeLabel || 'requested scope'} (${(data.totalMatching || 0).toLocaleString()} matching)`;
      const iList = Array.isArray(data?.incidents) ? data.incidents : [];
      totalCount = data?.authoritativeTotal ?? data?.totalMatching ?? iList.length;
      matchingCount = data?.totalMatching ?? iList.length;
      const isTransaction = data?.isTransactionControl === true || data?.controlType === 'TRANSACTION';
      if (isTransaction) {
        table = {
          type: 'transaction_control_incidents',
          columns: [
            'RESULT ID',
            'CONTROL ID',
            'CONTROL TYPE',
            'STATUS',
            'GROUPING VALUE',
            'CREATION DATE',
            'CLOSED DATE',
            'LAST RUN DATE',
            'STATE',
            'CREATED BY',
            'LAST UPDATED DATE',
            'INCIDENT INFORMATION',
            'LAST UPDATED BY',
            'DATA SOURCE',
            'INVESTIGATOR',
            'GROUP',
            'ATTACHMENTS',
            'COMMENTS',
            'NUMBER OF OCCURRENCES',
            'Action'
          ],
          rows: iList.map((inc: any) => ({
            id: inc.incident,
            resultId: inc.incident,
            controlId: inc.control || inc.controlName || '—',
            controlType: 'Transaction Control',
            status: inc.status || '—',
            groupingValue: inc.groupingValue || '—',
            creationDate: inc.created || '—',
            closedDate: inc.closed || '—',
            lastRunDate: inc.lastRunDate || '—',
            state: inc.state || '—',
            createdBy: inc.createdBy || '—',
            lastUpdatedDate: inc.lastUpdatedDate || '—',
            incidentInformation: inc.info || '—',
            lastUpdatedBy: inc.lastUpdatedBy || '—',
            dataSource: inc.dataSource || 'Oracle Cloud',
            investigator: inc.investigator || '—',
            group: inc.group || '—',
            attachments: inc.attachments !== null && inc.attachments !== undefined ? String(inc.attachments) : '—',
            comments: inc.comments || '—',
            numberOfOccurrences: inc.numberOfOccurrences !== null && inc.numberOfOccurrences !== undefined ? String(inc.numberOfOccurrences) : '—',
            action: 'View'
          }))
        };
      } else {
        const fmtDate = (v: any) => (v ? String(v).slice(0, 10) : '—');
        const defaultCols = [
          'Incident', 'Control', 'User', 'Incident Information', 'Role', 'AccessPoint',
          'Status', 'State', 'Priority',
          'Created', 'Closed', 'Last Run', 'Last Updated'
        ];
        table = {
          type: 'control_incidents',
          columns: Array.isArray(synthesisJson?.requestedColumns) && synthesisJson.requestedColumns.length > 0
            ? synthesisJson.requestedColumns
            : defaultCols,
          rows: iList.map((inc: any) => ({
            id: inc.incident,
            incident: inc.incident,
            control: inc.control,
            user: inc.user || '—',
            incidentInformation: inc.info || '—',
            role: inc.role || '—',
            accesspoint: inc.accessPoint || '—',
            status: inc.status || '—',
            state: inc.state || '—',
            priority: inc.priority !== null && inc.priority !== undefined ? String(inc.priority) : '—',
            created: fmtDate(inc.created),
            closed: fmtDate(inc.closed),
            lastRun: fmtDate(inc.lastRunDate),
            lastUpdated: fmtDate(inc.lastUpdatedDate)
          }))
        };
      }
      actions = [
        { label: 'Open Incidents Report', actionType: 'NAVIGATE', params: { page: 'reports' } }
      ];
      break;
    }

    case 'INCIDENT_DETAILS': {
      if (data?.notFound) {
        title = 'Incident Not Found';
        break;
      }
      const i = data.incident;
      title = `Incident: ${i.incident}`;
      const isTc = i.isTransactionControl === true || (!i.user && !i.accessPoint && !i.role);
      const groupingVal = i.groupingValue ?? i.grouping ?? null;
      const iRows: any[] = isTc
        ? [
            ['Incident ID', i.incident], ['Control ID', i.control], ['Control Name', i.controlName || '—'],
            ['Control Type', 'Transaction Control'],
            ['Priority', i.priority !== null && i.priority !== undefined ? String(i.priority) : '—'],
            ['Group', i.group || '—'], ['Grouping Value', groupingVal || '—'],
            ['Incident Information', i.info || '—'], ['Incident Information Codes', i.infoCodes || '—'],
            ['Status', i.status || '—'], ['State', i.state || '—'],
            ['Created Date', i.created || '—'], ['Created By', i.createdBy || '—'],
            ['Last Updated', i.updated || '—'], ['Last Updated By', i.updatedBy || '—'],
            ['Closed Date', i.closed || '—'], ['Closed By', i.closedBy || '—'],
            ['Investigator', i.investigator || '—'],
            ['Data Source', i.dataSource || 'Oracle Cloud']
          ]
        : [
            ['Incident ID', i.incident], ['Control ID', i.control], ['Control Name', i.controlName || '—'],
            ['Control Type', 'Access Control'],
            ['Priority', i.priority !== null && i.priority !== undefined ? String(i.priority) : '—'],
            ['User', i.user || '—'], ['User ID', i.userId || '—'],
            ['First Name', i.userFirst || '—'], ['Last Name', i.userLast || '—'],
            ['Role', i.role || '—'], ['Conflicting Roles', i.conflictingRoles || '—'],
            ['Access Point', i.accessPoint || '—'], ['Access Point Type', i.accessPointType || '—'],
            ['Entitlement', i.entitlement || '—'],
            ['Group', i.group || '—'], ['Grouping Value', groupingVal || '—'],
            ['Incident Information', i.info || '—'], ['Incident Information Codes', i.infoCodes || '—'],
            ['Status', i.status || '—'], ['State', i.state || '—'],
            ['Created Date', i.created || '—'], ['Created By', i.createdBy || '—'],
            ['Last Updated', i.updated || '—'], ['Last Updated By', i.updatedBy || '—'],
            ['Closed Date', i.closed || '—'], ['Closed By', i.closedBy || '—'],
            ['Investigator', i.investigator || '—'],
            ['Data Source', i.dataSource || 'Oracle Cloud']
          ];
      table = {
        type: 'general',
        columns: ['Attribute', 'Value'],
        rows: iRows.map(([attribute, value], idx) => ({ id: `i${idx}`, attribute, value }))
      };
      totalCount = iRows.length;
      matchingCount = iRows.length;
      actions = [
        { label: 'Open Incidents Report', actionType: 'NAVIGATE', params: { page: 'reports' } }
      ];
      break;
    }

    case 'SECURITY_INSIGHT': {
      title = data?.title || 'Security Insight';
      table = data?.table;
      totalCount = typeof data?.total === 'number' ? data.total : (data?.table?.rows?.length || 0);
      matchingCount = data?.insight === 'SECURITY_CHANGES' ? totalCount : (data?.table?.rows?.length ?? totalCount);
      break;
    }

    case 'APPLICATION_KNOWLEDGE': {
      title = data?.title || 'VEYRA Platform Intelligence';
      table = data?.table;
      totalCount = data?.table?.rows?.length || 1;
      matchingCount = totalCount;
      actions = data?.actions || [];
      break;
    }

    case 'LIST_ROLES':
    case 'ROLE_SEARCH':
    case 'GET_ROLE':
    case 'ROLE_DETAILS': {
      const catKey = String(parameters.category || parameters.roleCategory || '').toLowerCase().replace(/[\s_-]*roles?$/, '');
      const catTitle = ({ job: 'Job', duty: 'Duty', abstract: 'Abstract', data: 'Data', grc: 'GRC' } as Record<string, string>)[catKey] || '';
      const kwRaw = parameters.keyword || parameters.roleName || '';
      // A keyword that is just the category name ("Duty") is a category listing, not a name search.
      const kw = kwRaw && String(kwRaw).toLowerCase().replace(/[\s_-]*roles?$/, '') !== catKey ? kwRaw : '';
      const modTitle = parameters.module ? `${parameters.module} ` : '';
      title = kw
        ? `${modTitle}${catTitle ? catTitle + ' ' : ''}Roles: "${kw}"`
        : (modTitle || catTitle) ? `${modTitle}${catTitle ? catTitle + ' ' : ''}Roles` : 'Security Roles Catalog';
      const roleArray = Array.isArray(data?.roles) ? data.roles : (Array.isArray(data) ? data : []);
      totalCount = data?.totalResults !== undefined ? data.totalResults : roleArray.length;
      matchingCount = roleArray.length;
      table = {
        type: 'roles',
        columns: ['Role Name', 'Role Code', 'Category', 'Module', 'Actions'],
        rows: roleArray.map((r: any) => ({
          id: r.roleCode,
          displayName: r.displayName,
          roleCode: r.roleCode,
          module: r.module || null,
          category: r.category
        }))
      };
      actions = [
        { label: 'Open Roles Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
      ];
      break;
    }

    case 'AUDIT_HISTORY': {
      if (data?.clarificationRequired) {
        title = 'Audit Scope Required';
        table = undefined;
        totalCount = 0;
        matchingCount = 0;
        actions = [
          { label: 'Open Audit Trail Viewer', actionType: 'NAVIGATE', params: { page: 'audit' } }
        ];
        break;
      }
      if (data?.yesterdayAnalytics) {
        const tp: any[] = Array.isArray(data.topProducts) ? data.topProducts : [];
        title = `Yesterday Audit Activity (${data.targetDate})`;
        totalCount = Number(data.totalRecords || 0);
        matchingCount = tp.length || 1;
        table = parameters?.countOnly ? undefined : {
          type: 'general',
          columns: ['Product', 'Events', 'Share'],
          rows: tp.map((p: any, idx: number) => ({
            id: `ya_${idx}`,
            product: p.productName,
            events: Number(p.recordCount || 0).toLocaleString(),
            share: `${p.sharePct ?? 0}%`
          }))
        };
        actions = [
          { label: 'Open Audit Trail Viewer', actionType: 'NAVIGATE', params: { page: 'audit' } }
        ];
        break;
      }
      // One person's audited business objects: the header and table are about the user, not a product.
      if (data?.businessObjectsForUser) {
        const who = data.user || parameters.username || parameters.userId || 'User';
        const objs: any[] = Array.isArray(data.businessObjects) ? data.businessObjects : [];
        title = `Audited Business Objects: ${who}`;
        totalCount = objs.length;
        matchingCount = objs.length;
        table = {
          type: 'audit_business_objects',
          columns: ['Business Object', 'Product', 'Events', 'First Event', 'Last Event'],
          rows: objs.map((o: any, idx: number) => ({
            id: `abo_${idx}`,
            businessObject: o.businessObject,
            product: o.product,
            events: o.events,
            firstEvent: o.firstEvent || '—',
            lastEvent: o.lastEvent || '—'
          }))
        };
        actions = [
          { label: 'Open Audit Trail Viewer', actionType: 'NAVIGATE', params: { page: 'audit' } }
        ];
        break;
      }
      const pName = data?.productDisplayName || parameters.product || 'Oracle Fusion';
      const boName = data?.businessObjectDisplayName || parameters.businessObjectType;
      title = `Oracle Fusion Audit Trail: ${pName}${boName ? ` (${boName})` : ''}`;
      const logArray = data?.allLogs || data?.flat || data?.logs || (Array.isArray(data) ? data : []);
      totalCount = data?.authoritativeTotal ?? data?.totalRecords ?? logArray.length;
      matchingCount = data?.totalMatching ?? logArray.length;
      table = {
        type: 'audit_vault',
        columns: ['Date', 'User', 'UserId', 'Event', 'Object', 'Description', 'Attribute', 'Old', 'New'],
        rows: logArray.map((a: any, idx: number) => ({
          id: a.id || `aud_${idx}`,
          date: a.date || a.timestamp || '—',
          user: a.user || a.username || '—',
          userid: a.userid || a.userInternalName || '—',
          event: a.event || a.action || '—',
          object: a.object || a.businessObject || '—',
          description: a.description || a.details || a.identifier || '—',
          attribute: a.attribute || '—',
          old: a.old ?? a.oldValue ?? '—',
          new: a.new ?? a.newValue ?? '—'
        }))
      };
      actions = [
        { label: 'Open Audit Trail Viewer', actionType: 'NAVIGATE', params: { page: 'audit' } }
      ];
      break;
    }

    case 'ROLE_HIERARCHY': {
      if (data?.ambiguous && Array.isArray(data.matches)) {
        title = `Select Role: "${parameters.roleName}"`;
        actions = data.matches.map((m: any) => ({ label: m.roleName, actionType: 'PROMPT', params: { query: `show the roles inherited by ${m.roleCode}` } }));
        table = {
          type: 'roles',
          columns: ['Role Name', 'Role Code', 'Category'],
          rows: data.matches.map((m: any) => ({ id: m.roleCode, displayName: m.roleName, roleCode: m.roleCode, category: m.category }))
        };
        break;
      }
      const up = data?.direction === 'UP';
      title = up ? `Roles that inherit ${data.roleName || parameters.roleName}` : `Roles inherited by ${data.roleName || parameters.roleName}`;
      if (Array.isArray(data?.related)) {
        totalCount = data.totalRelated ?? data.related.length;
        matchingCount = data.related.length;
        table = {
          type: 'role_hierarchy',
          columns: ['Role Name', 'Role Code', 'Category', 'Module', 'Relationship'],
          rows: data.related.map((r: any) => ({
            id: r.roleCode,
            roleName: r.roleName,
            roleCode: r.roleCode,
            category: r.category || '—',
            module: r.module || '—',
            relationship: r.relationship === 'Direct' ? (up ? 'Inherits it directly' : 'Directly inherited') : (up ? 'Through another role' : 'Nested (through another role)')
          }))
        };
      }
      actions = [
        { 
          label: 'Deep Investigation Workspace', 
          actionType: 'INVESTIGATE', 
          params: { 
            type: 'role', 
            id: data.roleCode || parameters.roleName, 
            name: data.roleName || parameters.roleName,
            initialTab: 'HIERARCHY'
          } 
        }
      ];
      break;
    }

    case 'ROLE_PRIVILEGES': {
      if (data?.ambiguous && Array.isArray(data.matches)) {
        title = `Select Role: "${parameters.roleName}"`;
        actions = data.matches.map((m: any) => ({
          label: m.roleName,
          actionType: 'PROMPT',
          params: { query: `show privileges of ${m.roleName}` }
        }));
        table = {
          type: 'roles',
          columns: ['Role Name', 'Role Code', 'Category'],
          rows: data.matches.map((m: any) => ({
            id: m.roleCode,
            displayName: m.roleName,
            roleCode: m.roleCode,
            category: m.category
          }))
        };
        break;
      }
      const privArray = Array.isArray(data.privileges) ? data.privileges : [];
      const totalPrivs = Number(data?.summary?.totalPrivileges ?? privArray.length);
      const directPrivs = Number(data?.summary?.directPrivileges ?? totalPrivs);
      const indirectPrivs = Number(data?.summary?.indirectPrivileges ?? data?.summary?.inheritedPrivileges ?? 0);
      const scope = String(parameters?.privilegeScope || data.scope || '').toUpperCase();
      const roleLabel = data.roleName || parameters.roleName;
      const filteredPrivs =
        scope === 'DIRECT'
          ? privArray.filter((p: any) => String(p.type || '').toUpperCase() === 'DIRECT')
          : scope === 'INDIRECT'
          ? privArray.filter((p: any) => String(p.type || '').toUpperCase() === 'INDIRECT')
          : privArray;
      const displayRows = filteredPrivs.length > 0 ? filteredPrivs : privArray;

      if (scope === 'DIRECT') {
        title = `Direct Privileges: ${roleLabel} (${directPrivs.toLocaleString()})`;
        totalCount = directPrivs;
      } else if (scope === 'INDIRECT') {
        title = `Indirect Privileges: ${roleLabel} (${indirectPrivs.toLocaleString()})`;
        totalCount = indirectPrivs;
      } else {
        title = `Privilege Entitlements: ${roleLabel} (${directPrivs.toLocaleString()} Direct · ${indirectPrivs.toLocaleString()} Indirect · ${totalPrivs.toLocaleString()} Total)`;
        totalCount = totalPrivs;
      }
      matchingCount = displayRows.length;
      table = {
        type: 'privileges',
        columns: ['Privilege Name', 'Code', 'Inherited From'],
        rows: displayRows.map((p: any) => ({
          id: p.code,
          name: p.name || p.code,
          privilegeName: p.name || p.code,
          code: p.code,
          type: p.type,
          inheritedFrom: p.type ? (String(p.type).toUpperCase() === 'DIRECT' ? '' : p.inheritedFrom) : (p.inheritedFrom || roleLabel || 'Direct')
        }))
      };
      actions = [
        { 
          label: 'Deep Investigation Workspace', 
          actionType: 'INVESTIGATE', 
          params: { 
            type: 'role', 
            id: data.roleCode || parameters.roleName, 
            name: data.roleName || parameters.roleName,
            initialTab: 'PRIVILEGES'
          } 
        }
      ];
      break;
    }

    case 'ROLES_BY_PRIVILEGE': {
      const privName = data?.privilegeName || parameters.privilegeName || 'Requested Privilege';
      const privCode = data?.privilegeCode ? ` (${data.privilegeCode})` : '';
      title = `Roles with Privilege: ${privName}${privCode}`;
      const rolesList = Array.isArray(data?.roles) ? data.roles : [];
      totalCount = data?.count !== undefined ? data.count : rolesList.length;
      matchingCount = totalCount;

      table = {
        type: rolesList.some((r: any) => r.granted) ? 'general' : 'roles_by_privilege',
        columns: rolesList.some((r: any) => r.granted)
          ? ['Role Name', 'Role Code', 'Category', 'Granted', 'Inherited From', 'Privileges']
          : ['Role Name', 'Role Code'],
        rows: rolesList.map((r: any) => ({
          id: r.roleCode,
          displayName: r.roleName,
          roleName: r.roleName,
          roleCode: r.roleCode,
          category: r.category || '—',
          granted: r.granted || '',
          inheritedFrom: r.inheritedFrom || '—',
          privileges: r.privileges || ''
        }))
      };

      const syncMeta = data?.metadata;
      if (syncMeta) {
        riskHighlights = [
          `Data Source: ${syncMeta.dataSource || 'OTBI'} Analysis (/shared/Custom/CLAAPS privilege_Role_mapping).`,
          `Last Synced: ${syncMeta.lastSuccessfulSync ? new Date(syncMeta.lastSuccessfulSync).toLocaleString() : 'Live'} (${syncMeta.totalMappingRows} total mappings indexed).`
        ];
      }

      actions = [
        { label: 'Open Roles Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
      ];
      break;
    }

    case 'USERS_BY_PRIVILEGE': {
      const privName = data?.privilege || parameters.privilege || 'Requested Privilege';
      title = `Users with Privilege: ${privName}`;
      const usersList = Array.isArray(data?.users) ? data.users : [];
      totalCount = data?.total !== undefined ? data.total : usersList.length;
      matchingCount = usersList.length;

      table = {
        type: 'users_by_privilege',
        columns: ['Username', 'Display Name', 'Email', 'Active', 'Granted Via Role'],
        rows: usersList.map((u: any) => ({
          id: u.username,
          userName: u.username,
          displayName: u.displayName || u.username,
          email: u.email || '—',
          active: u.isActive ? 'Active' : 'Inactive',
          status: u.isActive ? 'Active' : 'Inactive',
          grantedViaRole: u.grantedViaRoleName,
          grantedViaRoleCode: u.grantedViaRoleCode
        }))
      };

      actions = [
        { label: 'Open Users List', actionType: 'NAVIGATE', params: { page: 'users' } }
      ];
      break;
    }

    case 'USER_ACCESS': {
      const usersList = Array.isArray(data?.users) ? data.users : [];
      title = `Users with ${data?.access || parameters.privilegeOrAccess || 'Requested'} Access`;
      totalCount = data?.total ?? usersList.length;
      matchingCount = usersList.length;
      table = {
        type: 'users_by_privilege',
        columns: ['Username', 'Display Name', 'Email', 'Active', 'Granted Via Role'],
        rows: usersList.map((u: any) => ({
          id: u.userName,
          userName: u.userName,
          displayName: u.displayName || u.userName,
          email: u.email || '—',
          active: u.active ? 'Active' : 'Inactive',
          status: u.active ? 'Active' : 'Inactive',
          grantedViaRole: u.grantedViaRoleName
        }))
      };
      actions = [{ label: 'Open Users List', actionType: 'NAVIGATE', params: { page: 'users' } }];
      break;
    }

    case 'PRIVILEGES_BY_USER': {
      const username = data?.username || parameters.username || 'User';
      const dispName = data?.displayName ? ` (${data.displayName})` : '';
      title = `${data?.scope === 'INDIRECT' ? 'Inherited Privileges' : data?.scope === 'DIRECT' ? 'Direct Privileges' : 'Effective Privileges'}: ${username}${dispName}`;
      const privList = Array.isArray(data?.privileges) ? data.privileges : [];
      totalCount = data?.total !== undefined ? data.total : privList.length;
      matchingCount = privList.length;

      table = {
        type: 'privileges_by_user',
        columns: ['Privilege Name', 'Privilege Code', 'Description', 'Granted Via Role'],
        rows: privList.map((p: any) => ({
          id: p.privilegeCode,
          name: p.privilegeName,
          privilegeName: p.privilegeName,
          code: p.privilegeCode,
          privilegeCode: p.privilegeCode,
          description: p.description || '—',
          grantedViaRole: p.grantedViaRoleName
        }))
      };

      actions = [
        { label: 'Open Users List', actionType: 'NAVIGATE', params: { page: 'users' } }
      ];
      break;
    }

    case 'SECURITY_STATISTICS': {
      const cat = parameters?.category;
      const targetMetric = parameters?.targetMetric;
      const s = data || {};
      const num = (v: unknown): number => (typeof v === 'number' && !Number.isNaN(v) ? v : 0);
      const pct = (part: number, total: number): string =>
        total > 0 ? `${((part / total) * 100).toFixed(1)}%` : '0.0%';

      const dutyCount = num(s.dutyRolesCount);
      const jobCount = num(s.jobRolesCount);
      const abstractCount = num(s.abstractRolesCount);
      const dataCount = num(s.dataRolesCount);
      const grcCount = num(s.grcRolesCount);
      const totalRoles = num(s.totalRoles);
      const totalUsers = num(s.totalUsers);
      const activeUsers = num(s.activeUsers);
      const inactiveUsers = num(s.inactiveUsers);
      const totalIncidents = num(s.totalIncidents);
      const accessIncidents = num(s.accessIncidents);
      const transactionIncidents = num(s.transactionIncidents);
      const totalControls = num(s.totalControls);
      const accessControls = num(s.accessControls);
      const transactionControls = num(s.transactionControls);

      const isIncidentQuery = targetMetric === 'TOTAL_INCIDENTS' || targetMetric === 'ACCESS_INCIDENTS' || targetMetric === 'TRANSACTION_INCIDENTS' || targetMetric === 'INCIDENTS' || targetMetric === 'ASSIGNED_INCIDENTS';
      const isControlQuery = targetMetric === 'TOTAL_CONTROLS' || targetMetric === 'ACCESS_CONTROLS' || targetMetric === 'TRANSACTION_CONTROLS' || targetMetric === 'CONTROLS';

      if (targetMetric === 'TOTAL_AUDIT_EVENTS' || targetMetric === 'AUDIT_EVENTS') {
        const auditVal = num(s.auditEventsCount);
        title = `Total Recorded Audit Events: ${auditVal.toLocaleString()}`;
        table = undefined;
        totalCount = auditVal;
        matchingCount = 1;
        actions = [
          { label: 'Open Audit Trail Viewer', actionType: 'NAVIGATE', params: { page: 'audit' } }
        ];
        riskHighlights = [];
        break;
      }

      if (isIncidentQuery) {
        const lcParam = String(toolResult.parameters?.lifecycleStatus || '').toUpperCase();
        const lcInfo: Record<string, { key: string; label: string; globalVal: number }> = {
          ASSIGNED: { key: 'assigned', label: 'Assigned', globalVal: num(s.assignedIncidents) },
          ACCEPTED: { key: 'accepted', label: 'Accepted', globalVal: num(s.acceptedIncidents) },
          REMEDIATE: { key: 'remediate', label: 'Remediate', globalVal: num(s.remediateIncidents) },
          RESOLVED: { key: 'resolved', label: 'Resolved', globalVal: num(s.resolvedIncidents) },
        };
        const activeLc = targetMetric === 'ASSIGNED_INCIDENTS' ? lcInfo.ASSIGNED : lcInfo[lcParam];
        let incVal = targetMetric === 'ACCESS_INCIDENTS' ? accessIncidents : targetMetric === 'TRANSACTION_INCIDENTS' ? transactionIncidents : totalIncidents;
        let incLabel = targetMetric === 'ACCESS_INCIDENTS' ? 'Access Control Incidents' : targetMetric === 'TRANSACTION_INCIDENTS' ? 'Transaction Control Incidents' : 'Total Incidents Across All Controls';
        if (activeLc) {
          if (targetMetric === 'TRANSACTION_INCIDENTS' && s.transactionIncidentBreakdown) {
            incVal = num(s.transactionIncidentBreakdown[activeLc.key]);
            incLabel = `${activeLc.label} Transaction Control Incidents`;
          } else if (targetMetric === 'ACCESS_INCIDENTS' && s.accessIncidentBreakdown) {
            incVal = num(s.accessIncidentBreakdown[activeLc.key]);
            incLabel = `${activeLc.label} Access Control Incidents`;
          } else {
            incVal = activeLc.globalVal;
            incLabel = `${activeLc.label} Incidents`;
          }
        }
        title = `${incLabel}: ${incVal.toLocaleString()}`;
        table = undefined;
        totalCount = incVal;
        matchingCount = 1;
        actions = [
          { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
        ];
        riskHighlights = [];
        break;
      }

      if (isControlQuery) {
        const ctrlStatus = String(toolResult.parameters?.controlStatus || '').toUpperCase();
        let ctrlVal = targetMetric === 'ACCESS_CONTROLS' ? accessControls : targetMetric === 'TRANSACTION_CONTROLS' ? transactionControls : totalControls;
        let ctrlLabel = targetMetric === 'ACCESS_CONTROLS' ? 'Configured Access Controls' : targetMetric === 'TRANSACTION_CONTROLS' ? 'Configured Transaction Controls' : 'Total Advanced Controls';
        if (ctrlStatus === 'ACTIVE') {
          ctrlVal = targetMetric === 'ACCESS_CONTROLS' ? num(s.accessActiveControls) : targetMetric === 'TRANSACTION_CONTROLS' ? num(s.transactionActiveControls) : num(s.activeControls);
          ctrlLabel = targetMetric === 'ACCESS_CONTROLS' ? 'Active Access Controls' : targetMetric === 'TRANSACTION_CONTROLS' ? 'Active Transaction Controls' : 'Active Advanced Controls';
        } else if (ctrlStatus === 'INACTIVE') {
          ctrlVal = targetMetric === 'ACCESS_CONTROLS' ? num(s.accessInactiveControls) : targetMetric === 'TRANSACTION_CONTROLS' ? num(s.transactionInactiveControls) : num(s.inactiveControls);
          ctrlLabel = targetMetric === 'ACCESS_CONTROLS' ? 'Inactive Access Controls' : targetMetric === 'TRANSACTION_CONTROLS' ? 'Inactive Transaction Controls' : 'Inactive Advanced Controls';
        }
        title = `${ctrlLabel}: ${ctrlVal.toLocaleString()}`;
        table = undefined;
        totalCount = ctrlVal;
        matchingCount = 1;
        actions = [
          { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
        ];
        riskHighlights = [];
        break;
      }

      const isUserQuery = (
        targetMetric === 'USERS' || targetMetric === 'TOTAL_USERS' ||
        targetMetric === 'ACTIVE_USERS' || targetMetric === 'INACTIVE_USERS' ||
        targetMetric === 'MULTIPLE_ROLE_USERS' || targetMetric === 'USERS_WITHOUT_ROLES' ||
        targetMetric === 'SINGLE_ROLE_USERS' || targetMetric === 'SECURITY_ADMINS'
      );

      if (isUserQuery) {
        const multiCount = num(s.multipleRoleUsersCount);
        const noRoleCount = num(s.usersWithoutRolesCount);
        const singleRoleCount = num(s.singleRoleUsersCount);
        const secAdminCount = num(s.securityAdminsCount);
        const highRiskUCount = num(s.highRiskUsersCount);

        if (targetMetric === 'MULTIPLE_ROLE_USERS') {
          title = `Users with Multiple Roles: ${multiCount.toLocaleString()}`;
          table = undefined;
          totalCount = multiCount;
          matchingCount = 1;
          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users', filter: 'multiple_roles' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'USERS_WITHOUT_ROLES') {
          title = `Users Without Roles: ${noRoleCount.toLocaleString()}`;
          table = undefined;
          totalCount = noRoleCount;
          matchingCount = 1;
          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users', filter: 'no_roles' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'SINGLE_ROLE_USERS') {
          title = `Single-Role Users: ${singleRoleCount.toLocaleString()}`;
          table = undefined;
          totalCount = singleRoleCount;
          matchingCount = 1;
          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'SECURITY_ADMINS') {
          title = `Security Administrators: ${secAdminCount.toLocaleString()}`;
          table = undefined;
          totalCount = secAdminCount;
          matchingCount = 1;
          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users', filter: 'admin' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'ACTIVE_USERS') {
          title = `Active Users: ${activeUsers.toLocaleString()}`;
          table = undefined;
          totalCount = activeUsers;
          matchingCount = 1;
          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'INACTIVE_USERS') {
          title = `Inactive Accounts: ${inactiveUsers.toLocaleString()}`;
          table = undefined;
          totalCount = inactiveUsers;
          matchingCount = 1;
          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users' } }
          ];
          riskHighlights = [];
        } else {
          title = `Identity Users: ${totalUsers.toLocaleString()}`;
          const wantsDistribution = parameters?.rawQuery?.includes('distribution') || parameters?.rawQuery?.includes('breakdown');
          if (wantsDistribution) {
            table = {
              type: 'user_distribution',
              columns: ['User Population Category', 'Count', 'Percentage', 'Governance Status'],
              rows: [
                {
                  id: 'active',
                  category: 'Active Identity Users',
                  count: activeUsers.toLocaleString(),
                  percentage: pct(activeUsers, totalUsers),
                  status: 'Enabled for interactive access'
                },
                {
                  id: 'inactive',
                  category: 'Inactive User Accounts',
                  count: inactiveUsers.toLocaleString(),
                  percentage: pct(inactiveUsers, totalUsers),
                  status: 'Disabled / retained for compliance audit'
                },
                {
                  id: 'multiple_roles',
                  category: 'Users with Multiple Roles',
                  count: multiCount.toLocaleString(),
                  percentage: pct(multiCount, totalUsers),
                  status: 'Holding >1 enterprise job role'
                },
                {
                  id: 'no_roles',
                  category: 'Users Without Assigned Roles',
                  count: noRoleCount.toLocaleString(),
                  percentage: pct(noRoleCount, totalUsers),
                  status: 'Unassigned role posture'
                },
                {
                  id: 'security_admins',
                  category: 'Security Administrators',
                  count: secAdminCount.toLocaleString(),
                  percentage: pct(secAdminCount, totalUsers),
                  status: 'Privileged administration'
                },
                {
                  id: 'high_risk',
                  category: 'High-Risk Identities',
                  count: highRiskUCount.toLocaleString(),
                  percentage: pct(highRiskUCount, totalUsers),
                  status: 'Elevated access / SoD exposure'
                }
              ]
            };
            totalCount = totalUsers;
            matchingCount = table.rows.length;
          } else {
            table = undefined;
            totalCount = totalUsers;
            matchingCount = 1;
          }

          actions = [
            { label: 'View Users List', actionType: 'NAVIGATE', params: { page: 'users' } }
          ];
          riskHighlights = [];
        }
      } else {
        const resolvedCat = cat || (targetMetric === 'DUTY_ROLES' ? 'Duty' : targetMetric === 'JOB_ROLES' ? 'Job' : targetMetric === 'ABSTRACT_ROLES' ? 'Abstract' : targetMetric === 'DATA_ROLES' ? 'Data' : targetMetric === 'GRC_ROLES' ? 'GRC' : null);
        const catCount = resolvedCat === 'Duty' ? dutyCount : resolvedCat === 'Job' ? jobCount : resolvedCat === 'Abstract' ? abstractCount : resolvedCat === 'Data' ? dataCount : resolvedCat === 'GRC' ? grcCount : null;
        const isSingleCategory = Boolean(resolvedCat && catCount !== null);

        if (targetMetric === 'ROLES_WITHOUT_USERS') {
          const count = num(s.rolesWithoutUsersCount);
          title = `Roles Without Users: ${count.toLocaleString()}`;
          table = undefined;
          totalCount = count;
          matchingCount = 1;
          actions = [
            { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'CONTROLS_WITHOUT_INCIDENTS' || targetMetric === 'CONTROLS_WITH_INCIDENTS') {
          const isWithout = targetMetric === 'CONTROLS_WITHOUT_INCIDENTS';
          const count = num(isWithout ? s.controlsWithoutIncidents : s.controlsWithIncidents);
          title = `${isWithout ? 'Controls With Zero Incidents' : 'Controls With Incidents'}: ${count.toLocaleString()}`;
          const cList: any[] = Array.isArray(isWithout ? s.controlsWithoutIncidentsList : s.controlsWithIncidentsList)
            ? (isWithout ? s.controlsWithoutIncidentsList : s.controlsWithIncidentsList)
            : [];
          table = cList.length > 0 ? {
            type: 'controls',
            columns: ['Control', 'Name', 'Type', 'Status', 'State', 'Incidents', 'Created By', 'Creation Date'],
            rows: cList.map((c: any) => ({
              id: c.control,
              control: c.control,
              name: c.name,
              type: c.type,
              status: c.status,
              state: c.state,
              incidents: (c.incidents || 0).toLocaleString(),
              createdBy: c.createdBy || '—',
              creationDate: c.creationDate ? String(c.creationDate).replace('T', ' ').slice(0, 16) : '—'
            }))
          } : undefined;
          totalCount = count;
          matchingCount = cList.length || 1;
          actions = [
            { label: 'Open Advanced Controls', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'ROLES_WITHOUT_PRIVILEGES') {
          const count = num(s.rolesWithoutPrivilegesCount);
          title = `Roles Without Privileges: ${count.toLocaleString()}`;
          const rList: any[] = Array.isArray(s.rolesWithoutPrivilegesList) ? s.rolesWithoutPrivilegesList : [];
          table = rList.length > 0 ? {
            type: 'roles',
            columns: ['Role Name', 'Role Code', 'Category', 'Module', 'Users Assigned', 'Actions'],
            rows: rList.map((r: any) => ({
              id: r.roleCode,
              displayName: r.displayName,
              roleName: r.displayName,
              roleCode: r.roleCode,
              category: r.category || '—',
              module: r.module || '—',
              usersAssigned: Number(r.users || 0).toLocaleString()
            }))
          } : undefined;
          totalCount = count;
          matchingCount = rList.length || 1;
          actions = [
            { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
          ];
          riskHighlights = [];
        } else if (targetMetric === 'ROLES_WITH_USERS') {
          const count = num(s.rolesWithUsersCount);
          title = `Roles With Users: ${count.toLocaleString()}`;
          table = undefined;
          totalCount = count;
          matchingCount = 1;
          actions = [
            { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
          ];
          riskHighlights = [];
        } else if (isSingleCategory && resolvedCat && catCount !== null) {
          title = `${resolvedCat} Roles: ${catCount.toLocaleString()}`;
          table = undefined;
          totalCount = catCount;
          matchingCount = 1;
          actions = [
            { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles', filter: resolvedCat } }
          ];
          riskHighlights = [];
        } else {
          const catTotal = (dutyCount + jobCount + abstractCount + dataCount + (grcCount > 0 ? grcCount : 0)) || totalRoles;
          title = targetMetric === 'ROLE_CATEGORIES'
            ? `Role Categories in Dashboard: ${catTotal.toLocaleString()}`
            : `Enterprise Roles: ${catTotal.toLocaleString()}`;
          riskHighlights = [];
          const wantsDistribution =
            targetMetric === 'ROLE_CATEGORIES' ||
            parameters?.rawQuery?.includes('distribution') ||
            parameters?.rawQuery?.includes('breakdown');
          if (wantsDistribution) {
            table = {
              type: 'role_distribution',
              columns: ['Role Category', 'Role Count', 'Percentage', 'Classification & Nature'],
              rows: [
                {
                  id: 'duty',
                  roleCategory: 'Duty Roles',
                  category: 'Duty',
                  roleCount: dutyCount.toLocaleString(),
                  percentage: pct(dutyCount, catTotal),
                  nature: 'Modular functional privilege bundles inherited by Job Roles'
                },
                {
                  id: 'job',
                  roleCategory: 'Job Roles',
                  category: 'Job',
                  roleCount: jobCount.toLocaleString(),
                  percentage: pct(jobCount, catTotal),
                  nature: 'Primary business personae assigned directly to identity users'
                },
                {
                  id: 'abstract',
                  roleCategory: 'Abstract Roles',
                  category: 'Abstract',
                  roleCount: abstractCount.toLocaleString(),
                  percentage: pct(abstractCount, catTotal),
                  nature: 'Enterprise worker personae (e.g. Employee, Contingent Worker)'
                },
                {
                  id: 'data',
                  roleCategory: 'Data Roles',
                  category: 'Data',
                  roleCount: dataCount.toLocaleString(),
                  percentage: pct(dataCount, catTotal),
                  nature: 'Dimension-scoped roles enforcing data security boundaries'
                },
                ...(grcCount > 0 ? [{
                  id: 'grc',
                  roleCategory: 'GRC Roles',
                  category: 'GRC',
                  roleCount: grcCount.toLocaleString(),
                  percentage: pct(grcCount, catTotal),
                  nature: 'Governance, Risk & Compliance administrative and auditor access'
                }] : [])
              ]
            };

            totalCount = catTotal;
            matchingCount = table.rows.length;
          } else {
            table = undefined;
            totalCount = catTotal;
            matchingCount = 1;
          }
          actions = [
            { label: 'View Roles in Catalog', actionType: 'NAVIGATE', params: { page: 'roles' } }
          ];
        }
      }
      break;
    }

    case 'RISK_INFORMATION': {
      title = 'GRC Risk Management Overview';
      actions = [
        { label: 'Open GRC Risk Page', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
      ];
      break;
    }

    case 'ADVANCED_CONTROLS': {
      if (data?.control) {
        const ctrl = data.control;
        title = `Control: ${ctrl.name}`;
        const incList = Array.isArray(data.incidents) ? data.incidents : [];
        totalCount = incList.length;
        matchingCount = incList.length;
        if (incList.length > 0) {
          table = {
            type: 'control_incidents',
            columns: ['Incident ID', 'User', 'Role', 'Status', 'State', 'Priority'],
            rows: incList.map((inc: any) => ({
              id: inc.id,
              user: inc.globalUserName || inc.globalUserId || 'N/A',
              role: inc.role || 'N/A',
              status: inc.status || 'N/A',
              state: inc.state || 'N/A',
              priority: inc.priority || 'N/A'
            }))
          };
        }
        actions = [
          { label: 'Open Controls Catalog', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
        ];
      } else {
        title = 'Oracle Advanced Controls Catalog';
        const ctrlList = Array.isArray(data?.items) ? data.items : [];
        totalCount = ctrlList.length;
        matchingCount = ctrlList.length;
        table = {
          type: 'controls',
          columns: ['Control ID', 'Control Name', 'Status', 'State'],
          rows: ctrlList.map((c: any) => ({
            id: c.id,
            name: c.name,
            status: c.status,
            state: c.state || c.stateCode
          }))
        };
        actions = [
          { label: 'Open Controls Catalog', actionType: 'NAVIGATE', params: { page: 'risk-controls' } }
        ];
      }
      break;
    }
    case 'CERTIFICATIONS_OVERVIEW': {
      title = 'Access Certifications Overview';
      const overRows: any[] = [
        ['Total Certifications', String(data.total)],
        ...Object.entries(data.byStatus || {}).map(([s, n]) => [`Status: ${s}`, String(n)]),
        ['Due in October 2026', String(data.dueOct2026)]
      ];
      if (data.avgComplete !== null && data.avgComplete !== undefined) {
        overRows.push(['Average Completion', `${data.avgComplete}%`]);
      }
      table = {
        type: 'general',
        columns: ['Metric', 'Value'],
        rows: overRows.map(([attribute, value], i) => ({ id: `c${i}`, attribute, value }))
      };
      totalCount = overRows.length;
      matchingCount = overRows.length;
      actions = [
        { label: 'Open Access Certificates', actionType: 'NAVIGATE', params: { page: 'risk-certificates' } }
      ];
      break;
    }

    case 'CERTIFICATIONS_LIST': {
      const cl = Array.isArray(data?.certifications) ? data.certifications : [];
      title = `Access Certifications (${cl.length} matching)`;
      totalCount = data?.total ?? cl.length;
      matchingCount = data?.totalMatching ?? cl.length;
      table = {
        type: 'access_certifications',
        columns: ['ID', 'Certification Name', 'Type', 'Status', '% Complete', 'Due Date', 'Owner'],
        rows: cl.map((c: any) => ({
          id: String(c.certificate || c.id || ''),
          certificationId: String(c.certificate || c.id || ''),
          certificate: String(c.certificate || c.id || ''),
          certificationName: c.name || c.certificationName || '',
          name: c.name || c.certificationName || '',
          type: c.type || 'Standard',
          status: c.status || 'Active',
          percentComplete: c.complete !== null && c.complete !== undefined ? c.complete : 0,
          complete: c.complete !== null && c.complete !== undefined ? `${c.complete}%` : '—',
          dueDate: c.due || c.dueDate || '—',
          due: c.due || c.dueDate || '—',
          owner: c.owner || '—',
          certifierName: c.certifierName || c.certifier || c.manager || '—'
        }))
      };
      actions = [
        { label: 'Open Access Certificates', actionType: 'NAVIGATE', params: { page: 'risk-certificates' } }
      ];
      break;
    }

    case 'CERTIFICATION_DETAILS': {
      if (data?.notFound || data?.ambiguous) {
        title = data?.ambiguous ? 'Multiple Certifications Match' : 'Certification Not Found';
        const amb = Array.isArray(data?.matches) ? data.matches : [];
        if (amb.length > 0) {
          table = {
            type: 'access_certifications',
            columns: ['ID', 'Certification Name', 'Type', 'Status', '% Complete', 'Due Date', 'Owner'],
            rows: amb.map((c: any) => ({
              id: String(c.certificate || c.id || ''),
              certificationId: String(c.certificate || c.id || ''),
              certificate: String(c.certificate || c.id || ''),
              certificationName: c.name || c.certificationName || '',
              name: c.name || c.certificationName || '',
              type: c.type || 'Standard',
              status: c.status || 'Active',
              percentComplete: c.complete !== null && c.complete !== undefined ? c.complete : 0,
              complete: c.complete !== null && c.complete !== undefined ? `${c.complete}%` : '—',
              dueDate: c.due || c.dueDate || '—',
              due: c.due || c.dueDate || '—',
              owner: c.owner || '—',
              certifierName: c.certifierName || c.certifier || c.manager || '—'
            }))
          };
        }
        break;
      }
      const c = data.certification;
      title = `Certification: ${c.name}`;
      const cRows: any[] = [
        ['Certification ID', c.certificate], ['Certification Name', c.name],
        ['Type', c.type || '—'], ['Status', c.status || '—'],
        ['Completion', c.complete !== null && c.complete !== undefined ? `${c.complete}%` : '—'],
        ['Due Date', c.due || '—'], ['Creation Date', c.created || '—'],
        ['Supervising Manager', c.manager || '—'], ['Campaign Owner', c.owner || '—'],
        ['Assigned Certifier', c.certifier || '—']
      ];
      if (!parameters?.targetField || parameters.targetField === 'all') {
        table = {
          type: 'general',
          columns: ['Attribute', 'Value'],
          rows: cRows.map(([attribute, value], i) => ({ id: `c${i}`, attribute, value }))
        };
        totalCount = cRows.length;
        matchingCount = cRows.length;
      } else {
        table = undefined;
        totalCount = 1;
        matchingCount = 1;
      }
      actions = [
        { label: 'Open Access Certificates', actionType: 'NAVIGATE', params: { page: 'risk-certificates' } }
      ];
      break;
    }

    case 'REPORTS_LIST': {
      const repList = Array.isArray(data?.reports) ? data.reports : [];
      title = `Generated Reports \u2014 ${data.scopeLabel || 'all'} (${(data.totalMatching || 0).toLocaleString()} matching)`;
      totalCount = data?.totalMatching ?? repList.length;
      matchingCount = data?.totalMatching ?? repList.length;
      table = {
        type: 'generated_reports',
        columns: ['Report', 'Type', 'Category', 'Status', 'Format', 'Size', 'Generated By', 'Generated At', 'Runs', 'Failed Runs'],
        rows: repList.map((rep: any) => ({
          id: rep.reportId,
          report: rep.name || '\u2014',
          type: rep.type || '\u2014',
          category: rep.category || '\u2014',
          status: rep.status || '\u2014',
          format: rep.format || '\u2014',
          size: rep.sizeLabel || '\u2014',
          'generated by': rep.generatedBy || '\u2014',
          'generated at': rep.generatedAt ? rep.generatedAt.slice(0, 10) : '\u2014',
          runs: String(rep.executionCount ?? 0),
          'failed runs': String(rep.failedExecutionCount ?? 0)
        }))
      };
      if (keyFindings.length === 0) {
        keyFindings.push(
          ...Object.entries(data?.byStatus || {}).map(([st, n]) => `${n} report(s) with status ${st}`)
        );
      }
      const failedTotal = repList.reduce((acc: number, rep: any) => acc + (rep.failedExecutionCount || 0), 0);
      if (failedTotal > 0) {
        riskHighlights = [`${failedTotal} failed report execution(s) across the listed reports`];
      }
      actions = [
        { label: 'Open Reports', actionType: 'NAVIGATE', params: { page: 'reports' } }
      ];
      break;
    }

    case 'CERTIFIER_WORKSHEET': {
      if (data?.notFound || data?.ambiguous) {
        title = data?.ambiguous ? 'Multiple Certifications Match' : 'No Worksheet Lines Found';
        const amb = Array.isArray(data?.matches) ? data.matches : [];
        if (amb.length > 0) {
          table = {
            type: 'access_certifications',
            columns: ['ID', 'Certification Name', 'Type', 'Status', '% Complete', 'Due Date', 'Owner'],
            rows: amb.map((c: any) => ({
              id: String(c.certificate || c.id || ''),
              certificationId: String(c.certificate || c.id || ''),
              certificate: String(c.certificate || c.id || ''),
              certificationName: c.name || c.certificationName || '',
              name: c.name || c.certificationName || '',
              type: c.type || 'Standard',
              status: c.status || 'Active',
              percentComplete: c.complete !== null && c.complete !== undefined ? c.complete : 0,
              complete: c.complete !== null && c.complete !== undefined ? `${c.complete}%` : '—',
              dueDate: c.due || c.dueDate || '—',
              due: c.due || c.dueDate || '—',
              owner: c.owner || '—',
              certifierName: c.certifierName || c.certifier || c.manager || '—'
            }))
          };
        }
        break;
      }
      title = `Certifier Worksheet — ${data.scopeLabel} (${(data.totalMatching || 0).toLocaleString()} matching)`;
      const wRows = Array.isArray(data?.rows) ? data.rows : [];
      totalCount = data?.totalRows ?? wRows.length;
      matchingCount = data?.totalMatching ?? wRows.length;
      table = {
        type: 'certifier_worksheet',
        columns: ['User Name', 'Role Name', 'Role Code', 'Direct Manager', 'Business Unit', 'Action'],
        rows: wRows.map((r: any, idx: number) => ({
          id: `${r.certificate || 'row'}-${idx}`,
          certificate: r.certificate || '—',
          certificationId: r.certificate || '—',
          userName: r.user || r.userName || '—',
          user: r.user || r.userName || '—',
          roleName: r.role || r.roleName || '—',
          role: r.role || r.roleName || '—',
          roleCode: r.roleCode || '—',
          code: r.roleCode || '—',
          directManager: r.manager || r.directManager || '—',
          manager: r.manager || r.directManager || '—',
          businessUnit: r.unit || r.businessUnit || '—',
          unit: r.unit || r.businessUnit || '—',
          action: r.action || 'Pending',
          comments: r.comments || '—'
        }))
      };
      actions = [
        { label: 'Open Access Certificates', actionType: 'NAVIGATE', params: { page: 'risk-certificates' } }
      ];
      break;
    }
  }

  const summaryPromisesTable = /\b(?:table below|list is below|listed them all below)\b/i.test(String(summary || ''));
  const keepTableOnCount =
    summaryPromisesTable ||
    intent === 'USERS_BY_ROLE' ||
    (intent === 'SECURITY_STATISTICS' &&
      ['ROLES_WITHOUT_PRIVILEGES', 'CONTROLS_WITHOUT_INCIDENTS', 'CONTROLS_WITH_INCIDENTS'].includes(
        String(parameters?.targetMetric || '').toUpperCase()
      ));
  if (parameters?.countOnly && !keepTableOnCount) {
    table = undefined;
  }

  return {
    title,
    summary,
    keyFindings,
    riskHighlights,
    table,
    actions,
    isAiInvestigation: Boolean(synthesisJson?.isAiInvestigation),
    briefingRaw: data?.briefingRaw || null,
    role: data?.role || (data?.roleName ? { name: data.roleName, code: data.roleCode || '', category: data.category || 'Job' } : null),
    privilegeSummary: data?.summary || null,
    summaryMeta: data?.summary || null,
    user: (intent === 'GET_USER' || intent === 'ROLES_BY_USER') && data?.displayName
      ? (parameters?.targetField ? { ...data, assignedRoles: [] } : data)
      : null,
    metadata: {
      source,
      retrievedAt: timestamp,
      totalCount,
      matchingCount,
      dataStatus: toolResult.status || (toolResult.success ? 'success' : 'failed'),
      explanationStatus: synthesisJson?.explanationStatus || 'DETERMINISTIC'
    }
  };
}
