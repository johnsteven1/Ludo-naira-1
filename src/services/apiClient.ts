import type {
  ErrorLogRecord,
  GameSessionRecord,
  HealthResponse,
  MobilePlatform,
  RuntimeStatusPayload,
  UserProfile,
  UserSettings,
} from '../types/ludo';

let memoryBearerToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryBearerToken = token;
}

export function getAuthToken(): string | null {
  return memoryBearerToken;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryBearerToken) {
    headers.set('Authorization', `Bearer ${memoryBearerToken}`);
  }

  const response = await fetch(path, { ...init, headers });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };

  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}`);
  }

  return data;
}

export const apiClient = {
  getHealth: () => apiFetch<HealthResponse>('/api/health'),

  register: async (input: { email: string; displayName: string; password: string }) => {
    const res = await apiFetch<{ token: string; expiresAt: number; user: UserProfile }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: JSON.stringify({ ...input, clientType: 'dashboard' }),
      }
    );
    setAuthToken(res.token);
    return res;
  },

  login: async (input: { email: string; password: string }) => {
    const res = await apiFetch<{ token: string; expiresAt: number; user: UserProfile }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ ...input, clientType: 'dashboard' }),
      }
    );
    setAuthToken(res.token);
    return res;
  },

  logout: async () => {
    try {
      await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setAuthToken(null);
    }
  },

  getStatus: () => apiFetch<RuntimeStatusPayload>('/api/status'),

  createMobileToken: (platform: MobilePlatform) =>
    apiFetch<{ platform: MobilePlatform; token: string; androidToken: string; expiresAt: number; wsPath: string }>(
      '/api/devices/mobile-token',
      {
        method: 'POST',
        body: JSON.stringify({ platform }),
      }
    ),

  createAndroidToken: () =>
    apiFetch<{ androidToken: string; expiresAt: number; wsPath: string }>(
      '/api/devices/android-token',
      { method: 'POST' }
    ),

  sendStreamCommand: (command: 'start_screen_share' | 'stop_screen_share') =>
    apiFetch<{ dispatched: boolean; platform: MobilePlatform | null }>('/api/stream/command', {
      method: 'POST',
      body: JSON.stringify({ command }),
    }),

  getAndroidDownloadStatus: () =>
    apiFetch<{
      available: boolean;
      downloadUrl: string | null;
      packageId: string;
      deepLinkScheme: string;
      buildWorkflow: string;
    }>('/api/downloads/android-status'),

  getSessions: () =>
    apiFetch<{
      sessions: GameSessionRecord[];
      stats: {
        total_sessions: number;
        total_frames: number;
        total_recommendations: number;
      };
    }>('/api/sessions'),

  endSession: (sessionId: string) =>
    apiFetch<{ session: GameSessionRecord }>(`/api/sessions/${encodeURIComponent(sessionId)}/end`, {
      method: 'POST',
    }),

  getLogs: (filters?: { severity?: string; component?: string }) => {
    const params = new URLSearchParams();
    if (filters?.severity && filters.severity !== 'all') {
      params.set('severity', filters.severity);
    }
    if (filters?.component && filters.component !== 'all') {
      params.set('component', filters.component);
    }
    const qs = params.toString();
    return apiFetch<{ logs: ErrorLogRecord[] }>(`/api/logs${qs ? `?${qs}` : ''}`);
  },

  clearLogs: () => apiFetch<{ ok: boolean }>('/api/logs', { method: 'DELETE' }),

  getSettings: () => apiFetch<{ settings: UserSettings }>('/api/settings'),

  updateSettings: (settings: Partial<UserSettings>) =>
    apiFetch<{ settings: UserSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
};
