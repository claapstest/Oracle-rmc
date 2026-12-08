import { useEffect, useState } from 'react';
import { api, getActiveAuthToken } from '../services/api';

const API_BASE =
  (import.meta.env.VITE_API_BASE_URL ? String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '') : '') + '/api';

export interface AuditExportProductSelection {
  productId: string;
  businessObjectMode: 'ALL' | 'SELECTED';
  businessObjectIds?: string[];
}

export interface AuditHistoryExportState {
  isExporting: boolean;
  jobId: string | null;
  progress: number;
  stageMessage: string;
  rowsWritten: number;
  completedTasks: number;
  totalTasks: number;
  error: string;
  completedMessage: string;
}

const INITIAL_STATE: AuditHistoryExportState = {
  isExporting: false,
  jobId: null,
  progress: 0,
  stageMessage: '',
  rowsWritten: 0,
  completedTasks: 0,
  totalTasks: 0,
  error: '',
  completedMessage: ''
};

let currentState: AuditHistoryExportState = { ...INITIAL_STATE };
const listeners = new Set<(state: AuditHistoryExportState) => void>();
let activePollTimer: number | null = null;
let smoothTicker: number | null = null;
let backendProgressFloor = 2;

function setState(patch: Partial<AuditHistoryExportState>) {
  currentState = { ...currentState, ...patch };
  for (const listener of listeners) {
    listener(currentState);
  }
}

function stopPolling() {
  if (activePollTimer !== null) {
    window.clearTimeout(activePollTimer);
    activePollTimer = null;
  }
  if (smoothTicker !== null) {
    window.clearInterval(smoothTicker);
    smoothTicker = null;
  }
}

function startSmoothTicker() {
  if (smoothTicker !== null) window.clearInterval(smoothTicker);
  smoothTicker = window.setInterval(() => {
    if (!currentState.isExporting) return;
    const total = Math.max(1, currentState.totalTasks || 1);
    const completed = currentState.completedTasks || 0;
    const nextTaskCeiling = Math.min(95, Math.round(((completed + 0.85) / total) * 96) + 2);
    const target = Math.max(backendProgressFloor, nextTaskCeiling);
    if (currentState.progress < backendProgressFloor) {
      // Catch up smoothly to real backend progress
      const step = Math.max(1, Math.ceil((backendProgressFloor - currentState.progress) * 0.35));
      setState({ progress: Math.min(98, currentState.progress + step) });
    } else if (currentState.progress < target) {
      // Gently advance within current task slice while waiting on Oracle REST
      setState({ progress: Math.min(target, currentState.progress + 0.6) });
    }
  }, 250);
}

export function useAuditHistoryExportState(): AuditHistoryExportState {
  const [state, setLocalState] = useState<AuditHistoryExportState>(currentState);

  useEffect(() => {
    setLocalState(currentState);
    listeners.add(setLocalState);
    return () => {
      listeners.delete(setLocalState);
    };
  }, []);

  return state;
}

async function triggerFileDownload(jobId: string, filename: string): Promise<void> {
  const token = getActiveAuthToken();
  const res = await fetch(`${API_BASE}/reports/audit-history/export-jobs/${encodeURIComponent(jobId)}/download`, {
    method: 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || errBody.message || `Download failed (${res.status})`);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'audit_history.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function pollJob(jobId: string): Promise<void> {
  if (!currentState.isExporting || currentState.jobId !== jobId) return;

  try {
    const res = await api.getAuditHistoryExportJob(jobId);
    const job = res?.job;
    if (!job) {
      throw new Error('Lost track of export job.');
    }

    if (job.status === 'CANCELLED') {
      stopPolling();
      setState({
        ...INITIAL_STATE,
        error: 'Audit report export was cancelled.'
      });
      return;
    }

    if (job.status === 'FAILED') {
      stopPolling();
      setState({
        ...INITIAL_STATE,
        error: job.error || 'Audit report export failed.'
      });
      return;
    }

    if (job.status === 'COMPLETED') {
      stopPolling();
      setState({
        progress: 99,
        rowsWritten: job.rowsWritten ?? currentState.rowsWritten,
        completedTasks: job.completedTasks ?? currentState.completedTasks,
        totalTasks: job.totalTasks ?? currentState.totalTasks,
        stageMessage: `Downloading ${job.filename} (${(job.rowsWritten || 0).toLocaleString()} rows)...`
      });

      await triggerFileDownload(jobId, job.filename);

      setState({
        ...INITIAL_STATE,
        completedMessage: `Downloaded ${job.filename} (${(job.rowsWritten || 0).toLocaleString()} audit rows).`
      });
      return;
    }

    // PENDING or RUNNING
    if (typeof job.progress === 'number') {
      backendProgressFloor = Math.max(backendProgressFloor, job.progress);
    }
    setState({
      progress: Math.max(currentState.progress, Math.min(currentState.progress + 6, backendProgressFloor)),
      rowsWritten: job.rowsWritten ?? 0,
      completedTasks: job.completedTasks ?? 0,
      totalTasks: job.totalTasks ?? 0,
      stageMessage: job.stageMessage || 'Processing audit records in background — you can explore other pages.'
    });

    activePollTimer = window.setTimeout(() => {
      void pollJob(jobId);
    }, 600);
  } catch (err: any) {
    stopPolling();
    setState({
      ...INITIAL_STATE,
      error: err?.message || 'Failed to check audit export progress.'
    });
  }
}

export async function startAuditHistoryExport(params: {
  products: AuditExportProductSelection[];
  fromDate: string;
  toDate: string;
  eventType?: string;
  username?: string;
}): Promise<void> {
  if (currentState.isExporting) return;

  stopPolling();
  backendProgressFloor = 2;
  setState({
    isExporting: true,
    jobId: null,
    progress: 2,
    stageMessage: 'Starting background audit export — you can explore other pages while it runs...',
    rowsWritten: 0,
    completedTasks: 0,
    totalTasks: 0,
    error: '',
    completedMessage: ''
  });
  startSmoothTicker();

  try {
    const res = await api.startAuditHistoryExportJob(params);
    const job = res?.job;
    if (!job?.jobId) {
      throw new Error(res?.error || 'Failed to start audit export job.');
    }

    backendProgressFloor = Math.max(backendProgressFloor, job.progress ?? 2);
    setState({
      jobId: job.jobId,
      progress: Math.max(currentState.progress, job.progress ?? 2),
      totalTasks: job.totalTasks ?? 0,
      completedTasks: job.completedTasks ?? 0,
      rowsWritten: job.rowsWritten ?? 0,
      stageMessage: job.stageMessage || 'Export job queued...'
    });

    activePollTimer = window.setTimeout(() => {
      void pollJob(job.jobId);
    }, 500);
  } catch (err: any) {
    stopPolling();
    setState({
      ...INITIAL_STATE,
      error: err?.message || 'Unable to start audit history export.'
    });
  }
}

export async function cancelAuditHistoryExport(): Promise<void> {
  const jobId = currentState.jobId;
  stopPolling();
  setState({
    ...INITIAL_STATE,
    error: 'Audit report export cancelled.'
  });
  if (jobId) {
    try {
      await api.cancelAuditHistoryExportJob(jobId);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function clearAuditHistoryExportMessages(): void {
  if (currentState.error || currentState.completedMessage) {
    setState({ error: '', completedMessage: '' });
  }
}
