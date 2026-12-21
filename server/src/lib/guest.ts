import crypto from 'crypto';
import { Me, Member, Permissions, WaitingGuestEntry } from '@linkup/shared';
import { env } from '../config/env';

const GUEST_TOKEN_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 10;

export interface RoomGuestSettings {
  allowGuests: boolean;
  guestRequiresApproval: boolean;
}

export interface GuestTokenPayload {
  role: 'GUEST';
  guestId: string;
  displayName: string;
  roomId: string;
  roomCode: string;
  exp: number;
}

export interface AdmittedGuestRecord {
  guestId: string;
  roomId: string;
  roomCode: string;
  displayName: string;
  permissions: Permissions;
  joinedAt: string;
}

export interface WaitingGuestRecord {
  guestId: string;
  roomId: string;
  roomCode: string;
  displayName: string;
  requestedAt: string;
  status: 'waiting' | 'admitted' | 'denied';
  token?: string;
}

export type GuestUser = Me & {
  isGuest: true;
  roomId: string;
  roomCode: string;
};

export const DEFAULT_GUEST_PERMISSIONS: Permissions = {
  canMic: false,
  canCamera: false,
  canScreen: false,
  canWhiteboard: false,
  canCode: false,
};

const roomGuestSettingsStore = new Map<string, RoomGuestSettings>();
const admittedGuestsByRoom = new Map<string, Map<string, AdmittedGuestRecord>>();
const waitingGuestsByRoom = new Map<string, Map<string, WaitingGuestRecord>>();
const guestJoinRateLimit = new Map<string, number[]>();

function getGuestSigningSecret(): string {
  return crypto.createHash('sha256').update(`linkup-guest:${env.SUPABASE_SERVICE_ROLE_KEY}`).digest('hex');
}

export function setRoomGuestSettings(roomId: string, settings: Partial<RoomGuestSettings>): RoomGuestSettings {
  const current = roomGuestSettingsStore.get(roomId) ?? {
    allowGuests: false,
    guestRequiresApproval: true,
  };
  const updated: RoomGuestSettings = {
    allowGuests: settings.allowGuests !== undefined ? Boolean(settings.allowGuests) : current.allowGuests,
    guestRequiresApproval:
      settings.guestRequiresApproval !== undefined
        ? Boolean(settings.guestRequiresApproval)
        : current.guestRequiresApproval,
  };
  roomGuestSettingsStore.set(roomId, updated);
  return updated;
}

export function getRoomGuestSettings(roomId: string, dbRow?: Record<string, unknown> | null): RoomGuestSettings {
  const cached = roomGuestSettingsStore.get(roomId);
  const allowFromDb =
    dbRow && dbRow.allow_guests !== undefined && dbRow.allow_guests !== null
      ? Boolean(dbRow.allow_guests)
      : undefined;
  const approvalFromDb =
    dbRow && dbRow.guest_requires_approval !== undefined && dbRow.guest_requires_approval !== null
      ? Boolean(dbRow.guest_requires_approval)
      : undefined;

  return {
    allowGuests: cached?.allowGuests ?? allowFromDb ?? false,
    guestRequiresApproval: cached?.guestRequiresApproval ?? approvalFromDb ?? true,
  };
}

export function checkGuestJoinRateLimit(ip: string): boolean {
  const key = ip || 'unknown';
  const now = Date.now();
  const timestamps = (guestJoinRateLimit.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    guestJoinRateLimit.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  guestJoinRateLimit.set(key, timestamps);
  return true;
}

export function signGuestToken(payload: Omit<GuestTokenPayload, 'role' | 'exp'>): string {
  const fullPayload: GuestTokenPayload = {
    role: 'GUEST',
    guestId: payload.guestId,
    displayName: payload.displayName,
    roomId: payload.roomId,
    roomCode: payload.roomCode,
    exp: Date.now() + GUEST_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getGuestSigningSecret()).update(encoded).digest('base64url');
  return `guest.${encoded}.${sig}`;
}

export function verifyGuestToken(token: string): GuestUser | null {
  if (!token || !token.startsWith('guest.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', getGuestSigningSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as GuestTokenPayload;
    if (
      payload.role !== 'GUEST' ||
      !payload.guestId ||
      !payload.roomId ||
      !payload.roomCode ||
      typeof payload.exp !== 'number' ||
      payload.exp <= Date.now()
    ) {
      return null;
    }

    return {
      id: payload.guestId,
      fullName: payload.displayName || 'Guest',
      role: 'GUEST',
      email: '',
      isApproved: true,
      status: 'NONE',
      isGuest: true,
      roomId: payload.roomId,
      roomCode: payload.roomCode,
    };
  } catch {
    return null;
  }
}

export function isGuestUser(user: Me | undefined | null): user is GuestUser {
  return Boolean(user && ((user as GuestUser).isGuest === true || user.role === 'GUEST'));
}

export function admitGuestToRoom(
  roomId: string,
  roomCode: string,
  displayName: string,
  existingGuestId?: string
): { record: AdmittedGuestRecord; token: string } {
  const guestId = existingGuestId || `guest-${crypto.randomUUID()}`;
  const record: AdmittedGuestRecord = {
    guestId,
    roomId,
    roomCode,
    displayName,
    permissions: { ...DEFAULT_GUEST_PERMISSIONS },
    joinedAt: new Date().toISOString(),
  };

  let roomMap = admittedGuestsByRoom.get(roomId);
  if (!roomMap) {
    roomMap = new Map();
    admittedGuestsByRoom.set(roomId, roomMap);
  }
  roomMap.set(guestId, record);

  const token = signGuestToken({ guestId, displayName, roomId, roomCode });
  return { record, token };
}

export function addWaitingGuest(roomId: string, roomCode: string, displayName: string): WaitingGuestRecord {
  const guestId = `guest-${crypto.randomUUID()}`;
  const record: WaitingGuestRecord = {
    guestId,
    roomId,
    roomCode,
    displayName,
    requestedAt: new Date().toISOString(),
    status: 'waiting',
  };

  let roomMap = waitingGuestsByRoom.get(roomId);
  if (!roomMap) {
    roomMap = new Map();
    waitingGuestsByRoom.set(roomId, roomMap);
  }
  roomMap.set(guestId, record);
  return record;
}

export function getWaitingGuestStatus(roomId: string, guestId: string): WaitingGuestRecord | null {
  return waitingGuestsByRoom.get(roomId)?.get(guestId) ?? null;
}

export function getWaitingGuestsForRoom(roomId: string): WaitingGuestEntry[] {
  const roomMap = waitingGuestsByRoom.get(roomId);
  if (!roomMap) return [];
  return Array.from(roomMap.values())
    .filter((g) => g.status === 'waiting')
    .map((g) => ({
      guestId: g.guestId,
      displayName: g.displayName,
      requestedAt: g.requestedAt,
    }));
}

export function admitWaitingGuest(
  roomId: string,
  guestId: string
): { record: AdmittedGuestRecord; token: string } | null {
  const waiting = waitingGuestsByRoom.get(roomId)?.get(guestId);
  if (!waiting || waiting.status === 'denied') return null;

  const { record, token } = admitGuestToRoom(roomId, waiting.roomCode, waiting.displayName, guestId);
  waiting.status = 'admitted';
  waiting.token = token;
  return { record, token };
}

export function denyWaitingGuest(roomId: string, guestId: string): boolean {
  const waiting = waitingGuestsByRoom.get(roomId)?.get(guestId);
  if (!waiting) return false;
  waiting.status = 'denied';
  waiting.token = undefined;
  return true;
}

export function isAdmittedGuest(roomId: string, guestId: string): boolean {
  return Boolean(admittedGuestsByRoom.get(roomId)?.has(guestId));
}

export function getAdmittedGuestRecord(roomId: string, guestId: string): AdmittedGuestRecord | null {
  return admittedGuestsByRoom.get(roomId)?.get(guestId) ?? null;
}

export function getAdmittedGuestsForRoom(roomId: string): Member[] {
  const roomMap = admittedGuestsByRoom.get(roomId);
  if (!roomMap) return [];
  return Array.from(roomMap.values()).map((g) => ({
    userId: g.guestId,
    fullName: g.displayName,
    userRole: 'GUEST',
    memberRole: 'participant',
    permissions: { ...g.permissions },
    joinedAt: g.joinedAt,
    isGuest: true,
  }));
}

export function updateGuestPermissions(
  roomId: string,
  guestId: string,
  patch: Partial<Permissions>
): { member: Member; permissions: Permissions } | null {
  const guest = admittedGuestsByRoom.get(roomId)?.get(guestId);
  if (!guest) return null;
  guest.permissions = { ...guest.permissions, ...patch };
  return {
    permissions: { ...guest.permissions },
    member: {
      userId: guest.guestId,
      fullName: guest.displayName,
      userRole: 'GUEST',
      memberRole: 'participant',
      permissions: { ...guest.permissions },
      joinedAt: guest.joinedAt,
      isGuest: true,
    },
  };
}

export function removeGuestFromRoom(roomId: string, guestId: string): boolean {
  const removedAdmitted = admittedGuestsByRoom.get(roomId)?.delete(guestId) ?? false;
  const removedWaiting = waitingGuestsByRoom.get(roomId)?.delete(guestId) ?? false;
  return removedAdmitted || removedWaiting;
}
