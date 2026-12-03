import { useEffect, useState } from 'react';
import { exportToExcel, exportToCsv, type ExcelColumn } from './excelExport';
import type { ExportFormat, ExportScope } from '../components/EnterpriseExportControl';
import { getActiveAuthToken } from '../services/api';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ? String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '') : '') + '/api';

export interface RoleHierarchyExportState {
  isExporting: boolean;
  progress: number;
  stageMessage: string;
  error: string;
}

const INITIAL_STATE: RoleHierarchyExportState = {
  isExporting: false,
  progress: 0,
  stageMessage: '',
  error: ''
};

let currentState: RoleHierarchyExportState = { ...INITIAL_STATE };
const listeners = new Set<(state: RoleHierarchyExportState) => void>();

function setState(patch: Partial<RoleHierarchyExportState>) {
  currentState = { ...currentState, ...patch };
  for (const listener of listeners) {
    listener(currentState);
  }
}

export function useRoleHierarchyExportState(): RoleHierarchyExportState {
  const [state, setLocalState] = useState<RoleHierarchyExportState>(currentState);

  useEffect(() => {
    setLocalState(currentState);
    listeners.add(setLocalState);
    return () => {
      listeners.delete(setLocalState);
    };
  }, []);

  return state;
}

export interface StartRoleHierarchyExportParams {
  filename: string;
  sheetName: string;
  reportTitle: string;
  dataSource: string;
  scope: ExportScope;
  format: ExportFormat;
  columns: ExcelColumn[];
  appliedFilters: Array<{ label: string; value: string }>;
  fetchDataset: (scope: ExportScope) => Promise<any[]>;
}

/**
 * Runs the Role Hierarchy export outside React component lifecycle so it keeps
 * executing and updating progress even if the user navigates to other pages.
 */
export async function startRoleHierarchyExport(params: StartRoleHierarchyExportParams): Promise<void> {
  if (currentState.isExporting) return;

  setState({
    isExporting: true,
    progress: 10,
    stageMessage: 'Preparing Role Hierarchy export — this may take some time. You can explore other pages while it downloads.',
    error: ''
  });

  // Smoothly advance indeterminate progress while waiting on dataset retrieval
  const ticker = window.setInterval(() => {
    if (!currentState.isExporting) return;
    if (currentState.progress < 72) {
      setState({ progress: Math.min(72, currentState.progress + 4) });
    }
  }, 500);

  try {
    const dataset = await params.fetchDataset(params.scope);

    setState({
      progress: 80,
      stageMessage: `Formatting ${dataset.length.toLocaleString()} records for ${params.format.toUpperCase()} download...`
    });

    // Yield one frame so the UI updates before synchronous workbook serialization
    await new Promise<void>((resolve) => setTimeout(resolve, 40));

    const exportOptions = {
      filename: `${params.filename}_${params.scope.toLowerCase()}`,
      data: dataset,
      columns: params.columns,
      sheetName: params.sheetName,
      reportTitle: params.reportTitle,
      dataSource: params.dataSource,
      appliedFilters: params.scope === 'PAGE' || params.scope === 'ALL' ? [] : params.appliedFilters
    };

    const success =
      params.format === 'xlsx'
        ? exportToExcel(exportOptions)
        : exportToCsv(exportOptions);

    if (!success) {
      throw new Error('Export failed. Please check browser download permissions and try again.');
    }

    setState({
      progress: 100,
      stageMessage: 'Download started.'
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    setState({ ...INITIAL_STATE });
  } catch (err: any) {
    console.error('[RoleHierarchyExport] Export failed:', err);
    setState({
      isExporting: false,
      progress: 0,
      stageMessage: '',
      error: err?.message || 'An unexpected error occurred during export.'
    });
  } finally {
    window.clearInterval(ticker);
  }
}

export function clearRoleHierarchyExportError() {
  if (currentState.error) {
    setState({ error: '' });
  }
}

/**
 * Streams the exact 9-column Privilege Count Check BI report CSV from the backend
 * outside React component lifecycle so navigation never interrupts the download.
 */
export async function startRoleHierarchyBiCsvExport(params: {
  scope: ExportScope;
  roleCodes?: string[];
}): Promise<void> {
  if (currentState.isExporting) return;

  setState({
    isExporting: true,
    progress: 8,
    stageMessage: 'Requesting BI Privilege Count Check report — this may take some time. You can explore other pages while it downloads.',
    error: ''
  });

  const ticker = window.setInterval(() => {
    if (!currentState.isExporting) return;
    if (currentState.progress < 45) {
      setState({ progress: Math.min(45, currentState.progress + 3) });
    }
  }, 600);

  try {
    const token = getActiveAuthToken();
    const res = await fetch(`${API_BASE}/reports/role-hierarchy/export-csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        scope: params.scope,
        roleCodes: params.scope === 'ALL' ? undefined : params.roleCodes
      })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || errData.message || `Export failed (${res.status})`);
    }

    window.clearInterval(ticker);
    const reader = res.body?.getReader();
    const chunks: BlobPart[] = [];
    let receivedBytes = 0;

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          receivedBytes += value.byteLength;
          const mb = (receivedBytes / (1024 * 1024)).toFixed(1);
          const nextProg = Math.min(92, 48 + Math.round((1 - Math.exp(-receivedBytes / (15 * 1024 * 1024))) * 44));
          setState({
            progress: Math.max(currentState.progress, nextProg),
            stageMessage: `Downloading BI report (${mb} MB received)... You can visit other pages.`
          });
        }
      }
    } else {
      const buf = await res.arrayBuffer();
      chunks.push(buf);
    }

    setState({ progress: 98, stageMessage: 'Saving CSV file...' });

    const blob = new Blob(chunks, { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `role_privilege_count_report_${params.scope.toLowerCase()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    setState({ progress: 100, stageMessage: 'Download complete.' });
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    setState({ ...INITIAL_STATE });
  } catch (err: any) {
    console.error('[RoleHierarchyBiCsvExport] Export failed:', err);
    setState({
      isExporting: false,
      progress: 0,
      stageMessage: '',
      error: err?.message || 'An unexpected error occurred during export.'
    });
  } finally {
    window.clearInterval(ticker);
  }
}
