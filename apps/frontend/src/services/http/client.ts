import axios, { type AxiosError } from 'axios';

import { tokenStorage } from '@/services/token-storage';
import { useAuthStore } from '@/store/auth.store';

declare module 'axios' {
  interface InternalAxiosRequestConfig {
    /** Set on the one retry after a token refresh, so a second 401 isn't retried. */
    _retriedAfterRefresh?: boolean;
  }
}

const baseURL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

/** Global Axios client. Injects the stored access token; see `pages/auth/callback-page.tsx`. */
export const httpClient = axios.create({ baseURL });

/**
 * Used only for `/auth/refresh`. It has none of `httpClient`'s interceptors,
 * so a 401 from the refresh call can't trigger another refresh.
 */
const refreshClient = axios.create({ baseURL });

httpClient.interceptors.request.use((config) => {
  const token = tokenStorage.getAccessToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/** Ends the local session and sends the user to log in again. */
function endSession(): void {
  tokenStorage.clearTokens();
  useAuthStore.getState().clear();
  // A full navigation (not a router push) also drops cached query data that
  // belonged to the session that just ended.
  if (window.location.pathname !== '/login') window.location.replace('/login');
}

/**
 * The refresh in progress, if any. When a token expires, several requests
 * usually fail at once; they all wait on this one call instead of each
 * starting their own.
 */
let refreshInFlight: Promise<string> | null = null;

/**
 * Trades the stored refresh token for a new access token and saves it.
 * Ends the session when the server rejects the refresh token (expired or
 * revoked). A network error or 5xx leaves the session alone: the refresh
 * token may still be good once the backend is reachable again.
 */
function refreshAccessToken(): Promise<string> {
  refreshInFlight ??= (async () => {
    const refreshToken = tokenStorage.getRefreshToken();
    if (!refreshToken) {
      endSession();
      throw new Error('No refresh token stored');
    }
    try {
      const { data } = await refreshClient.post<{ accessToken: string }>(
        '/auth/refresh',
        { refreshToken },
      );
      tokenStorage.setAccessToken(data.accessToken);
      useAuthStore.getState().setFromToken(data.accessToken);
      return data.accessToken;
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      if (status !== undefined && status >= 400 && status < 500) endSession();
      throw error;
    }
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

httpClient.interceptors.response.use(undefined, async (error: AxiosError) => {
  const config = error.config;
  const sentAuth = config?.headers.Authorization;
  if (
    !config ||
    error.response?.status !== 401 ||
    !sentAuth || // unauthenticated request: nothing to refresh
    config._retriedAfterRefresh
  ) {
    throw error;
  }

  // If another request already refreshed the token after this one was sent,
  // just retry with the newer token instead of refreshing again.
  const currentToken = tokenStorage.getAccessToken();
  if (!currentToken || sentAuth === `Bearer ${currentToken}`) {
    try {
      await refreshAccessToken();
    } catch {
      throw error; // callers see the original 401, not the refresh failure
    }
  }

  // The request interceptor attaches the new token on the way out.
  config._retriedAfterRefresh = true;
  return httpClient(config);
});

/** Best-effort message extraction from a NestJS error response. */
export function getApiErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { message?: string | string[] };
    const message = data?.message;
    if (Array.isArray(message)) return message.join(', ');
    if (typeof message === 'string') return message;
  }
  return fallback;
}

/**
 * The stable `code` a NestJS error carries, when it has one. Screens branch on
 * this rather than on the message, which is prose and free to be reworded.
 */
export function getApiErrorCode(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { code?: unknown };
    if (typeof data?.code === 'string') return data.code;
  }
  return null;
}

/** True for a 409 response — e.g. a uniqueness conflict caught server-side. */
export function isConflictError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 409;
}
