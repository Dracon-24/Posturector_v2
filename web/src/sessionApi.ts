import type { HardwareSession, HardwareSessionRow } from '../../services/hardwareApi';
import type { VirtualSessionSelection, VirtualUpload } from '../../backend/src/hardware/virtualContract';
import type { ReplayReport } from './replay';

import { SessionRequestError } from './sessionError';
import { browserSessionStatus, deleteBrowserSessions, getBrowserSession, listBrowserSessions, saveBrowserSession } from './browserSessions';

export { SessionRequestError };
export const browserHistory = import.meta.env.VITE_POSTURECTOR_PUBLIC === '1';

async function request<T>(path: string, method = 'GET', body?: VirtualUpload): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`/api/virtual${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal, cache: 'no-store',
    });
    const value: unknown = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
    if (!response.ok || value === null) {
      const message = value && typeof value === 'object' && 'error' in value && typeof value.error === 'string'
        ? value.error : 'Session backend is unavailable';
      throw new SessionRequestError(message, response.status);
    }
    return value as T;
  } finally {
    clearTimeout(timer);
  }
}

export const listSessions = () => browserHistory ? listBrowserSessions() : request<HardwareSessionRow[]>('/sessions');
export const getSession = (id: string) => browserHistory ? getBrowserSession(id) : request<HardwareSession>(`/sessions/${encodeURIComponent(id)}`);
export const sendSession = (session: VirtualUpload) => browserHistory ? saveBrowserSession(session) : request<{ id: string }>('/sessions', 'POST', session);
export const getBackendStatus = () => browserHistory ? browserSessionStatus() : request<{ available: boolean }>('/status');

export function deleteSessions(selection: VirtualSessionSelection) {
  if (browserHistory) return deleteBrowserSessions(selection);
  const search = new URLSearchParams('id' in selection ? { id: selection.id } : 'from' in selection
    ? { from: String(selection.from), until: String(selection.until) } : { all: 'true' });
  return request<{ deletedIds: string[] }>(`/sessions?${search}`, 'DELETE');
}

export async function getDemoSession({ profile, mode }: ReplayReport, signal: AbortSignal): Promise<HardwareSession> {
  const file = mode === 'DEMO' ? `demo/${profile}` : profile;
  const response = await fetch(`${import.meta.env.BASE_URL}demo-sessions/${file}.json.gz`, { signal });
  if (!response.ok || !response.body) throw new Error('The pre-saved demo could not load.');
  if (response.headers.get('content-encoding') === 'gzip') return response.json();
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
}
