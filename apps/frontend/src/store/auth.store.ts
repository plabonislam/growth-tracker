import { create } from 'zustand';

import { decodeAccessToken, isTokenExpired } from '@/lib/jwt';
import { tokenStorage } from '@/services/token-storage';

interface AuthRole {
  userId: string | null;
  email: string | null;
  isAuthority: boolean;
}

interface AuthStore extends AuthRole {
  setFromToken: (accessToken: string) => void;
  clear: () => void;
}

function decodeRole(accessToken: string | null): AuthRole {
  const payload = accessToken ? decodeAccessToken(accessToken) : null;
  return {
    userId: payload?.sub ?? null,
    email: payload?.email ?? null,
    isAuthority: payload?.isAuthority ?? false,
  };
}

/**
 * The access token to hydrate from on load, or null when the session can't be
 * resumed. An expired access token is fine (the HTTP client refreshes it), but
 * once the refresh token has expired too, the session is over.
 */
function initialAccessToken(): string | null {
  const refreshToken = tokenStorage.getRefreshToken();
  if (!refreshToken || isTokenExpired(refreshToken)) {
    tokenStorage.clearTokens();
    return null;
  }
  return tokenStorage.getAccessToken();
}

/** Auth role derived from the JWT `accessToken` — hydrated from `localStorage` on load. */
export const useAuthStore = create<AuthStore>((set) => ({
  ...decodeRole(initialAccessToken()),
  setFromToken: (accessToken) => set(decodeRole(accessToken)),
  clear: () => set(decodeRole(null)),
}));
