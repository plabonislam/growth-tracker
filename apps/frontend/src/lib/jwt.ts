import { jwtDecode } from 'jwt-decode';

/** Matches the backend's `TokenPayload` (see apps/backend auth.service.ts). */
export interface AccessTokenPayload {
  sub: string;
  email: string;
  isAuthority: boolean;
}

/** Decodes a JWT without verifying it — verification always happens server-side. */
export function decodeAccessToken(token: string): AccessTokenPayload | null {
  try {
    return jwtDecode<AccessTokenPayload>(token);
  } catch {
    return null;
  }
}

/**
 * True when the token can't be decoded or its `exp` has passed. Like
 * `decodeAccessToken`, this is a client-side hint only: the server still
 * decides whether a token is valid (it may have been revoked).
 */
export function isTokenExpired(token: string): boolean {
  try {
    const { exp } = jwtDecode(token);
    return exp !== undefined && exp * 1000 <= Date.now();
  } catch {
    return true;
  }
}
