import { Permissions } from '@linkup/shared';

const GUEST_SESSION_KEY = 'linkup_guest_session';
const AUTH_REDIRECT_KEY = 'linkup_auth_redirect';

export interface GuestSessionData {
  token: string;
  roomId: string;
  roomCode: string;
  guestId: string;
  displayName: string;
  permissions?: Permissions;
}

export function saveGuestSession(data: GuestSessionData): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(GUEST_SESSION_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function getGuestSession(): GuestSessionData | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(GUEST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GuestSessionData;
    return parsed?.token && parsed?.roomId ? parsed : null;
  } catch {
    return null;
  }
}

export function getGuestToken(): string | undefined {
  return getGuestSession()?.token;
}

export function clearGuestSession(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(GUEST_SESSION_KEY);
  } catch {
    // Ignore
  }
}

export function isGuestInRoom(roomId?: string): boolean {
  if (!roomId) return false;
  const guest = getGuestSession();
  return Boolean(guest && guest.roomId === roomId);
}

export function saveAuthRedirect(path: string): void {
  if (typeof window === 'undefined') return;
  if (!path || !path.startsWith('/') || path.startsWith('//')) return;
  try {
    sessionStorage.setItem(AUTH_REDIRECT_KEY, path);
  } catch {
    // Ignore
  }
}

export function getAuthRedirect(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = sessionStorage.getItem(AUTH_REDIRECT_KEY);
    if (val && val.startsWith('/') && !val.startsWith('//')) {
      return val;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearAuthRedirect(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(AUTH_REDIRECT_KEY);
  } catch {
    // Ignore
  }
}
