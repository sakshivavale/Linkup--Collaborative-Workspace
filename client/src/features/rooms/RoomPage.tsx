import React, { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Radio,
  PenLine,
  Code2,
  MessageSquare,
  Users,
  Loader2,
  ShieldX,
  Key,
  Copy,
  Check,
  RefreshCw,
  Edit3,
  Clock,
  Info,
  X,
  ClipboardList,
  MoreVertical,
  ShieldAlert,
  ExternalLink,
  Sparkles,
  MoreVertical,
  Subtitles,
} from 'lucide-react';
import { Session, CodeState } from '@linkup/shared';
import { useRoom } from './useRoom';
import { LiveTab } from './LiveTab';
import { BROWSER_PERMISSION_HELP_URL, PERMISSION_DENIED_MESSAGE } from './useMediaDevices';
import { WhiteboardTab } from './WhiteboardTab';
import { CodeTab } from './CodeTab';
import { ChatPanel } from './ChatPanel';
import { PeoplePanel } from './PeoplePanel';
import { EditRoomModal } from '../dashboard/EditRoomModal';
import { api, HttpError } from '../../lib/api';
import { socket } from '../../lib/socket';
import { useAuth } from '../../context/AuthContext';
import { getGuestSession } from '../../lib/guestSession';
import { PermissionToastContainer } from './PermissionToast';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { LiveCaptions } from '../../components/LiveCaptions';
import { useAiAssistant } from '../../context/AiAssistantContext';

// ─── Tab & sidebar definitions ───────────────────────────────────────────────
type MainTab = 'live' | 'whiteboard' | 'code';
type SideTab = 'chat' | 'people';

const MAIN_TABS: { key: MainTab; label: string; Icon: React.FC<{ className?: string }> }[] = [
  { key: 'live',       label: 'Live',        Icon: Radio    },
  { key: 'whiteboard', label: 'Whiteboard',  Icon: PenLine  },
  { key: 'code',       label: 'Code',        Icon: Code2    },
];

const getSideTabs = (isHost: boolean): { key: SideTab; label: string; Icon: React.FC<{ className?: string }> }[] => [
  { key: 'chat',   label: 'Chat',   Icon: MessageSquare },
  { key: 'people', label: isHost ? 'Participants' : 'People', Icon: Users },
];

// ─── RoomPage ─────────────────────────────────────────────────────────────────
export const RoomPage: React.FC = () => {
  const { id: roomId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const { room, setRoom, loading, error } = useRoom(roomId);
  const guestSession = getGuestSession();
  const isGuestSession = Boolean(guestSession && guestSession.roomId === roomId);
  const currentUserId = isGuestSession ? guestSession!.guestId : user?.id;
  const currentMember = room?.members?.find((m) => m && m.userId === currentUserId);

  const [mainTab, setMainTab] = useState<MainTab>('live');
  const [sideTab, setSideTab] = useState<SideTab>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [showCaptions, setShowCaptions] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  // US-LIVE-07: Auto-reconnect state on Socket.IO or network drop
  const [isReconnecting, setIsReconnecting] = useState(false);

  const [currentJoinCode, setCurrentJoinCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [codeState, setCodeState] = useState<CodeState | null>(null);
  const [boardElements, setBoardElements] = useState<any[]>([]);

  // US-CODE-08: Pending code editor pen requests count for host badge indicator
  const [pendingCodeRequests, setPendingCodeRequests] = useState(0);

  // US-LIVE-01 & US-LIVE-05 & US-LIVE-06: Session state, inCall state & timer
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [isInCall, setIsInCall] = useState(false);
  // Ref so the socket effect can always read the latest isInCall without re-subscribing
  const isInCallRef = useRef(false);
  const [isStartingSession, setIsStartingSession] = useState(false);
  const [isEndingSession, setIsEndingSession] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Auto-end idle session: ends the live session after 2 minutes with <=1 participant in the call
  const [idleEndNotice, setIdleEndNotice] = useState(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const IDLE_SESSION_TIMEOUT_MS = 2 * 60 * 1000;

  // AI Teaching Assistant Agent integration (FEAT-AI-01)
  const { toggleDrawer, isOpen: isAiDrawerOpen, setActiveCodeSnippet } = useAiAssistant();

  // Close header "More" dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!moreMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  // Synchronize active Monaco editor code into AI context
  useEffect(() => {
    if (codeState?.content) {
      setActiveCodeSnippet(codeState.content);
    } else {
      setActiveCodeSnippet(null);
    }
  }, [codeState?.content, setActiveCodeSnippet]);

  // US-ERR-03: Browser camera/mic permission denial state
  const [mediaPermissionDenied, setMediaPermissionDenied] = useState(false);

  // Synchronize activeSession with room summary
  useEffect(() => {
    if (room?.activeSessionId) {
      setActiveSession((prev) => {
        if (prev && prev.id === room.activeSessionId) return prev;
        return {
          id: room.activeSessionId!,
          roomId: room.id,
          startedAt: room.createdAt || new Date().toISOString(),
          endedAt: null,
          startedBy: (room as any).ownerId || room.hostName || '',
        };
      });
    } else if (room && !room.activeSessionId) {
      setActiveSession(null);
    }
  }, [room?.activeSessionId, room?.id, room?.createdAt, room?.hostName]);

  // Fetch active session details from server if room is live
  useEffect(() => {
    if (!roomId) return;
    let cancelled = false;
    const fetchActiveSession = async () => {
      try {
        const res = await api.get<{ session: Session | null }>(`/api/rooms/${roomId}/sessions/active`);
        if (!cancelled && res?.session) {
          setActiveSession(res.session);
          setRoom((prev) => (prev ? { ...prev, activeSessionId: res.session!.id } : prev));
        }
      } catch {
        // Fallback to room's activeSessionId
      }
    };
    fetchActiveSession();
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  // US-LIVE-01 Acceptance Criteria 4: Session timer starts counting from 00:00
  useEffect(() => {
    if (!activeSession) {
      setElapsedSeconds(0);
      return;
    }

    const startTime = new Date(activeSession.startedAt).getTime();
    const updateTimer = () => {
      const now = Date.now();
      const diff = Math.max(0, Math.floor((now - startTime) / 1000));
      setElapsedSeconds(diff);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [activeSession]);

  const formatTimer = (totalSeconds: number): string => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    const hrs = Math.floor(mins / 60);
    const remainingMins = mins % 60;

    if (hrs > 0) {
      return `${hrs.toString().padStart(2, '0')}:${remainingMins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // US-LIVE-01 Acceptance Criteria 1 & 2: Start session handler
  const handleStartSession = async () => {
    if (!roomId || isStartingSession) return;
    setIsStartingSession(true);
    setSessionError(null);
    try {
      const session = await api.post<Session>(`/api/rooms/${roomId}/sessions`);
      if (session?.id) {
        setActiveSession(session);
        setSessionEnded(false);
        isInCallRef.current = true;
        setIsInCall(true);
        if (room) {
          room.activeSessionId = session.id;
        }
      }
    } catch (err: any) {
      console.error('[RoomPage] Error starting session:', err);
      if (err instanceof HttpError && err.code === 'SESSION_ACTIVE') {
        setSessionError('A session is already active');
      } else {
        setSessionError(err?.message || 'Failed to start session');
      }
      setTimeout(() => setSessionError(null), 4000);
    } finally {
      setIsStartingSession(false);
    }
  };

  // US-LIVE-05 Acceptance Criteria 1 & 2: End session handler (Host only)
  const handleEndSession = async () => {
    if (!roomId || isEndingSession) return;
    setIsEndingSession(true);
    setSessionError(null);
    try {
      const sessId = activeSession?.id;
      const url = sessId
        ? `/api/rooms/${roomId}/sessions/${sessId}/end`
        : `/api/rooms/${roomId}/sessions/end`;
      await api.post<Session>(url);
      setActiveSession(null);
      setSessionEnded(true);
      isInCallRef.current = false;
      setIsInCall(false);
      if (room) {
        room.activeSessionId = null;
      }
      // Return to non-live view if currently on live tab (US-LIVE-05 AC-3)
      setMainTab((prev) => (prev === 'live' ? 'whiteboard' : prev));
    } catch (err: any) {
      console.error('[RoomPage] Error ending session:', err);
      setSessionError(err?.message || 'Failed to end session');
      setTimeout(() => setSessionError(null), 4000);
    } finally {
      setIsEndingSession(false);
    }
  };

  // Keep a ref to the latest end-session handler so the idle timer never calls a stale closure
  const handleEndSessionRef = useRef<() => void>(() => {});
  useEffect(() => {
    handleEndSessionRef.current = handleEndSession;
  });

  // Count distinct users currently in the live call (presence.inLive), including self when in call
  // but not yet reflected in presence.
  const liveCallCount = (() => {
    const ids = new Set<string>();
    for (const p of room?.presence ?? []) {
      if (p && p.inLive && p.userId) ids.add(p.userId);
    }
    if (isInCall && currentUserId && !ids.has(currentUserId)) {
      ids.add(currentUserId);
    }
    return ids.size;
  })();

  // Auto-end idle timer: while the session is active and <=1 participant is in the call,
  // start a 2-minute countdown; any additional participant cancels/resets it immediately.
  useEffect(() => {
    if (!activeSession || !room || room.myRole !== 'host' || liveCallCount > 1) {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      return;
    }

    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      handleEndSessionRef.current();
      setIdleEndNotice(true);
      if (idleNoticeTimerRef.current) clearTimeout(idleNoticeTimerRef.current);
      idleNoticeTimerRef.current = setTimeout(() => setIdleEndNotice(false), 4000);
    }, IDLE_SESSION_TIMEOUT_MS);

    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- room object identity changes often; only role matters here
  }, [activeSession, liveCallCount, room?.myRole, roomId]);

  // Ensure no timer leaks after unmount
  useEffect(
    () => () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (idleNoticeTimerRef.current) clearTimeout(idleNoticeTimerRef.current);
    },
    []
  );

  useEffect(() => {
    if (room?.joinCode) {
      setCurrentJoinCode(room.joinCode);
    }
  }, [room?.joinCode]);

  // US-LIVE-07: Auto-reconnect on network drop & sync from room:join snapshot (FR-3.8)
  useEffect(() => {
    if (!roomId) return;

    const syncRoomSnapshot = (snapshot: any) => {
      if (!snapshot) return;
      if (snapshot.room) {
        setRoom(snapshot.room);
      }
      if (snapshot.session !== undefined) {
        setActiveSession(snapshot.session);
        if (snapshot.session) {
          setSessionEnded(false);
        }
      }
      if (snapshot.screenShare !== undefined && room) {
        room.activeScreenShare = snapshot.screenShare;
      }
      if (snapshot.joinCode) {
        setCurrentJoinCode(snapshot.joinCode);
      }
      if (snapshot.code) {
        setCodeState(snapshot.code);
      }
      if (snapshot.board) {
        const elements = snapshot.board.elements || snapshot.board;
        if (Array.isArray(elements)) {
          setBoardElements(elements);
        }
      }
    };

    const handleDisconnect = (reason: string) => {
      console.warn('[RoomPage] Socket disconnected / network dropped:', reason);
      setIsReconnecting(true);
    };

    const handleConnectError = (err: any) => {
      console.warn('[RoomPage] Socket connect_error:', err?.message || err);
      setIsReconnecting(true);
    };

    const handleConnect = () => {
      console.log('[RoomPage] Socket connected / reconnected. Syncing state from room:join snapshot...');
      // US-ERR-08 AC-3: The banner disappears and controls re-enable within 1 second of reconnection
      setIsReconnecting(false);

      socket.emit('room:join', { roomId }, (res: any) => {
        if (res?.error?.code === 'NOT_A_MEMBER' || (res?.ok === false && res?.error?.code === 'NOT_A_MEMBER')) {
          navigate('/', { replace: true, state: { flash: 'ROOM_KICKED' } });
          return;
        }
        const snapshot = res?.snapshot || res?.data;
        syncRoomSnapshot(snapshot);

        // US-LIVE-07 AC-4: If in live call, re-emit live:joined to cancel grace timer & reuse open attendance record
        if (isInCallRef.current) {
          socket.emit('live:joined', { roomId });
        }
      });
    };

    const handleRoomError = (err: any) => {
      if (err?.code === 'NOT_A_MEMBER') {
        navigate('/', { replace: true, state: { flash: 'ROOM_KICKED' } });
      }
    };

    const handleOffline = () => {
      console.warn('[RoomPage] Browser offline event detected');
      setIsReconnecting(true);
    };

    const handleOnline = () => {
      console.log('[RoomPage] Browser online restored. Reconnecting socket...');
      if (!socket.connected) {
        socket.connect();
      }
    };

    const handleReconnectAttempt = () => {
      setIsReconnecting(true);
    };

    if (!socket.connected) {
      socket.connect();
    }

    if (socket.connected) {
      handleConnect();
    }

    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('connect', handleConnect);
    socket.on('room:error', handleRoomError);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    socket.io.on('reconnect', handleConnect);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('connect', handleConnect);
      socket.off('room:error', handleRoomError);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      socket.io.off('reconnect', handleConnect);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      socket.emit('room:leave', roomId);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  useEffect(() => {
    const handleJoinCodeUpdated = (data: { roomId: string; joinCode: string }) => {
      if (data.roomId === roomId) {
        setCurrentJoinCode(data.joinCode);
        setRoom((prev) => (prev ? { ...prev, joinCode: data.joinCode } : prev));
      }
    };

    const handleRoomUpdated = (data: { roomId: string; name?: string; description?: string | null }) => {
      if (data.roomId === roomId) {
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                name: data.name || prev.name,
                description: data.description !== undefined ? data.description : prev.description,
              }
            : prev
        );
      }
    };

    const handleRoomArchived = (data: { roomId: string }) => {
      if (data.roomId === roomId) {
        navigate('/', { replace: true, state: { flash: 'ROOM_ARCHIVED' } });
      }
    };

    // US-LIVE-01 Acceptance Criteria 2: all room members receive a session:started socket event and see room update to "Live" status
    const handleSessionStarted = (data: { roomId: string; session: Session }) => {
      if (data.roomId === roomId && data.session?.id) {
        setActiveSession(data.session);
        setSessionEnded(false);
        setRoom((prev) => (prev ? { ...prev, activeSessionId: data.session.id } : prev));
      }
    };

    // US-LIVE-05 Acceptance Criteria 2 & 3: session:ended broadcast handler
    const handleSessionEnded = (data: { roomId: string; sessionId: string }) => {
      if (data.roomId === roomId) {
        setActiveSession(null);
        setSessionEnded(true);
        isInCallRef.current = false;
        setIsInCall(false);
        setRoom((prev) => (prev ? { ...prev, activeSessionId: null } : prev));
        // US-LIVE-05 AC-3: All participants return to the room's non-live view
        setMainTab((prev) => (prev === 'live' ? 'whiteboard' : prev));
      }
    };

    const handleCodeState = (data: { roomId: string } & CodeState) => {
      if (data.roomId === roomId) {
        setCodeState({
          content: data.content,
          language: data.language,
          rev: data.rev,
          holderId: data.holderId ?? null,
        });
      }
    };

    const handleCodePen = (data: { roomId: string; holderId: string; by?: string }) => {
      if (data.roomId === roomId) {
        setCodeState((prev) =>
          prev
            ? { ...prev, holderId: data.holderId }
            : { content: '', language: 'python', rev: 0, holderId: data.holderId }
        );
        setPendingCodeRequests((prev) => Math.max(0, prev - 1));
      }
    };

    // US-CODE-08 AC-3: Host receives code:pen-requested badge indicator
    const handlePenRequested = (data: { roomId: string; userId: string }) => {
      if (data.roomId === roomId) {
        setPendingCodeRequests((prev) => prev + 1);
      }
    };

    // US-WB-02: Whiteboard remote update broadcast listener
    const handleWhiteboardUpdate = (data: { roomId: string; elements: any[]; by?: string }) => {
      if (data.roomId === roomId && Array.isArray(data.elements)) {
        setBoardElements((prev) => {
          const map = new Map<string, any>(prev.map((el) => [el.id, el]));
          for (const el of data.elements) {
            if (!el || !el.id) continue;
            const existing = map.get(el.id);
            if (!existing) {
              map.set(el.id, el);
            } else {
              const elVer = typeof el.version === 'number' ? el.version : 0;
              const exVer = typeof existing.version === 'number' ? existing.version : 0;
              if (elVer > exVer) {
                map.set(el.id, el);
              } else if (elVer === exVer) {
                const elNonce = typeof el.versionNonce === 'number' ? el.versionNonce : 0;
                const exNonce = typeof existing.versionNonce === 'number' ? existing.versionNonce : 0;
                if (elNonce < exNonce) {
                  map.set(el.id, el);
                }
              }
            }
          }
          return Array.from(map.values());
        });
      }
    };

    const handleWhiteboardCleared = (data: { roomId?: string }) => {
      if (!data?.roomId || data.roomId === roomId) {
        setBoardElements([]);
      }
    };

    // US-ERR-05 Acceptance Criteria 1: Upon receiving room:kicked, the UI redirects to / with a toast: "You were removed from this room."
    const handleRoomKicked = (data?: { roomId?: string }) => {
      if (!data?.roomId || data.roomId === roomId) {
        navigate('/', { replace: true, state: { flash: 'ROOM_KICKED' } });
      }
    };

    socket.on('room:join-code-updated', handleJoinCodeUpdated);
    socket.on('room:updated', handleRoomUpdated);
    socket.on('room:archived', handleRoomArchived);
    socket.on('room:kicked', handleRoomKicked);
    socket.on('session:started', handleSessionStarted);
    socket.on('session:ended', handleSessionEnded);
    socket.on('code:state', handleCodeState);
    socket.on('code:pen', handleCodePen);
    socket.on('code:pen-requested', handlePenRequested);
    socket.on('wb:update', handleWhiteboardUpdate);
    socket.on('wb:cleared', handleWhiteboardCleared);

    return () => {
      socket.off('room:join-code-updated', handleJoinCodeUpdated);
      socket.off('room:updated', handleRoomUpdated);
      socket.off('room:archived', handleRoomArchived);
      socket.off('room:kicked', handleRoomKicked);
      socket.off('session:started', handleSessionStarted);
      socket.off('session:ended', handleSessionEnded);
      socket.off('code:state', handleCodeState);
      socket.off('code:pen', handleCodePen);
      socket.off('code:pen-requested', handlePenRequested);
      socket.off('wb:update', handleWhiteboardUpdate);
      socket.off('wb:cleared', handleWhiteboardCleared);
    };
  }, [roomId, room, navigate]);

  const handleCopyJoinCode = () => {
    const code = currentJoinCode || room?.joinCode;
    if (code) {
      navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  // Close the "More" dropdown on outside click
  useEffect(() => {
    if (!isMoreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setIsMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isMoreMenuOpen]);

  // AC-2: Non-member → redirect to dashboard with a flash message (US-ERR-05 AC-2)
  useEffect(() => {
    if (error === 'NOT_A_MEMBER') {
      navigate('/', { replace: true, state: { flash: 'ROOM_KICKED' } });
    }
    if (error === 'NOT_FOUND') {
      navigate('/', { replace: true, state: { flash: 'ROOM_NOT_FOUND' } });
    }
  }, [error, navigate]);

  // ── Loading skeleton ────────────────────────────────────────────────────────
  if (loading) {
    return (
      <main className="flex-1 flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-4 text-slate-400 dark:text-slate-500">
          <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
          <p className="text-sm font-medium">Loading room…</p>
        </div>
      </main>
    );
  }

  // ── Error fallback (NOT_A_MEMBER triggers redirect above, this covers UNKNOWN) ──
  if (error === 'UNKNOWN' || !room) {
    return (
      <main className="flex-1 flex items-center justify-center min-h-[60vh]">
        <div className="glass-panel rounded-3xl p-8 flex flex-col items-center gap-4 max-w-sm text-center">
          <ShieldX className="w-12 h-12 text-rose-500" />
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">Unable to load room</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Something went wrong. Please try again or return to the dashboard.
          </p>
          <Link
            to="/"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Dashboard
          </Link>
        </div>
      </main>
    );
  }

  // ── Main room workspace ────────────────────────────────────────────────────
  return (
    <div className="flex flex-col flex-1 h-full overflow-hidden">
      {/* US-ERR-08 & US-LIVE-07: Persistent top-of-screen "Reconnecting..." banner appears on socket disconnect */}
      {isReconnecting && (
        <aside
          id="reconnecting-banner"
          data-testid="reconnecting-banner"
          role="alert"
          aria-live="assertive"
          className="shrink-0 bg-amber-500 text-slate-950 font-bold px-4 py-2 text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md animate-pulse z-50 border-b border-amber-600/30"
        >
          <RefreshCw className="w-4 h-4 animate-spin text-slate-950 shrink-0" />
          <span>Reconnecting... Network connection dropped. Real-time features are temporarily unavailable.</span>
        </aside>
      )}

      {/* Auto-end idle session notice */}
      {idleEndNotice && (
        <div
          id="room-idle-end-notice"
          data-testid="room-idle-end-notice"
          role="status"
          className="shrink-0 bg-emerald-500/15 border-b border-emerald-500/30 text-emerald-700 dark:text-emerald-300 px-4 py-2 text-xs font-medium flex items-center justify-center gap-2 z-10 animate-fade-in"
        >
          <Info className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>Session ended automatically after 2 minutes of inactivity.</span>
        </div>
      )}

      {/* ── Room Header ─────────────────────────────────────────────────────── */}
      <header className="shrink-0 w-full border-b border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/80 backdrop-blur-sm px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 z-30">
        {/* Left group: breadcrumb, title, session status & controls */}
        <div className="flex items-center gap-2.5 flex-wrap min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <Link
              to="/"
              id="room-back-to-dashboard"
              className="h-8 inline-flex items-center gap-1.5 px-1.5 -ml-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-indigo-600 hover:bg-slate-100/80 dark:text-slate-400 dark:hover:text-indigo-400 dark:hover:bg-slate-800/70 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>Dashboard</span>
            </Link>

            <span className="text-slate-300 dark:text-slate-700 select-none shrink-0">/</span>

            <h1 className="text-sm font-bold text-slate-900 dark:text-white truncate max-w-[160px] sm:max-w-[240px]">
              {room.name}
            </h1>

            {isGuestSession && guestSession && (
              <Link
                to={`/register?redirect=${encodeURIComponent(`/join/${guestSession.roomCode}`)}`}
                data-testid="guest-upgrade-banner"
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 hover:bg-amber-100 dark:hover:bg-amber-500/25 transition-colors"
              >
                <span>Create an account to save progress &amp; keep access</span>
              </Link>
            )}

          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Session status badge */}
            <div
              id="room-header-status-badge"
              data-testid="room-header-status-badge"
              className={`h-7 shrink-0 inline-flex items-center gap-1.5 px-2.5 rounded-full text-[10px] font-bold uppercase tracking-wide transition-colors ${
                activeSession
                  ? 'bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400'
                  : 'bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${activeSession ? 'bg-red-500 animate-pulse' : 'bg-slate-400'}`} />
              <span>{activeSession ? 'Live' : 'Idle'}</span>
            </div>

            {/* US-LIVE-01 & US-LIVE-05: Session timer in header stops and is replaced with "Session ended" */}
            {activeSession ? (
              <div
                id="room-header-session-timer"
                data-testid="room-header-session-timer"
                className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200/70 dark:border-red-500/25 text-red-600 dark:text-red-400 font-mono text-xs font-bold tracking-wider shrink-0 animate-fade-in"
                title="Live session duration"
              >
                <Clock className="w-3.5 h-3.5 animate-pulse text-red-500 shrink-0" />
                <span>{formatTimer(elapsedSeconds)}</span>
              </div>
            ) : sessionEnded ? (
              <div
                id="room-header-session-timer"
                data-testid="room-header-session-timer"
                className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 font-mono text-xs font-semibold shrink-0 animate-fade-in"
                title="Session ended"
              >
                <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>Session ended</span>
              </div>
            ) : null}

            {/* US-LIVE-01 Acceptance Criteria 1: Start Session button for host when no session is active */}
            {room.myRole === 'host' && !activeSession && (
              <button
                id="room-header-start-session-btn"
                data-testid="room-header-start-session-btn"
                type="button"
                onClick={handleStartSession}
                disabled={isStartingSession || isReconnecting}
                className="h-8 inline-flex items-center gap-1.5 px-3 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 shadow-sm shadow-red-500/20 active:scale-95 disabled:opacity-50 transition-all shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                title={isReconnecting ? 'Reconnecting...' : 'Start live session'}
                aria-label="Start live session"
              >
                {isStartingSession ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>Starting…</span>
                  </>
                ) : (
                  <>
                    <Radio className="w-3.5 h-3.5 animate-pulse shrink-0" />
                    <span>Start Session</span>
                  </>
                )}
              </button>
            )}

            {/* US-LIVE-05: End/Leave session is handled by the single button in the bottom LiveTab control bar */}

            {/* US-ERR-02: Waiting indicator for student when live session has not started */}
            {!activeSession && room.myRole !== 'host' && (
              <div
                id="room-header-waiting-session"
                data-testid="room-header-waiting-session"
                className="h-8 hidden sm:inline-flex items-center gap-1.5 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 text-xs font-medium shrink-0 animate-fade-in"
                title="Waiting for the teacher to start the session."
              >
                <Radio className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>Waiting for teacher…</span>
              </div>
            )}

            {sessionError && (
              <span
                id="room-header-session-error"
                className="h-7 inline-flex items-center text-[11px] font-medium text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 px-2.5 rounded-lg border border-rose-200/70 dark:border-rose-800/50 shrink-0"
              >
                {sessionError}
              </span>
            )}

            <span className="hidden sm:inline-flex items-center h-8 text-xs text-slate-500 dark:text-slate-400 font-medium truncate max-w-[160px]">
              Host: {room.hostName}
            </span>
          </div>
        </div>

        {/* Right utility group */}
        <div className="flex items-center gap-2 shrink-0 ml-auto">
          {/* US-ROOM-04: Host room join code with Copy & Regenerate options in Room Header */}
          {room.myRole === 'host' && (currentJoinCode || room.joinCode) && (
            <div
              id="room-header-join-code-section"
              data-testid="room-header-join-code-section"
              className="h-8 inline-flex items-center gap-1.5 bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/25 rounded-xl px-2.5 text-xs shrink-0"
              title={`Room join code: ${currentJoinCode || room.joinCode}`}
            >
              <Key className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium hidden md:inline">
                Code:
              </span>
              <span
                id="room-header-join-code-display"
                data-testid="room-header-join-code-display"
                className="text-[11px] font-mono font-bold text-indigo-600 dark:text-indigo-400 tracking-wider"
              >
                {currentJoinCode || room.joinCode}
              </span>

              {/* Copy button */}
              <div className="relative flex items-center">
                <button
                  id="room-header-copy-code-btn"
                  data-testid="room-header-copy-code-btn"
                  type="button"
                  disabled={isReconnecting}
                  onClick={handleCopyJoinCode}
                  className="w-6 h-6 inline-flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-100/60 dark:hover:bg-indigo-500/20 rounded-md transition-colors active:scale-90 disabled:opacity-50 cursor-pointer"
                  title={copiedCode ? 'Copied!' : 'Copy join code'}
                  aria-label="Copy join code"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                {copiedCode && (
                  <span className="absolute -top-7 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-600 text-white whitespace-nowrap pointer-events-none shadow-md z-20">
                    Copied!
                  </span>
                )}
              </div>

            </div>
          )}

          {/* US-ATT-04/US-ATT-06 & Rename: Host "More" dropdown menu */}
          {room.myRole === 'host' && (
            <div className="relative" ref={moreMenuRef}>
              <button
                id="room-header-more-btn"
                data-testid="room-header-more-btn"
                type="button"
                onClick={() => setIsMoreMenuOpen((v) => !v)}
                title="More options"
                aria-label="More options"
                aria-haspopup="menu"
                aria-expanded={isMoreMenuOpen}
                className={`h-8 w-8 inline-flex items-center justify-center shrink-0 rounded-xl border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer ${
                  isMoreMenuOpen
                    ? 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200/80 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-400'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:border-slate-200 dark:hover:border-slate-700'
                }`}
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              {isMoreMenuOpen && (
                <div
                  id="room-header-more-menu"
                  data-testid="room-header-more-menu"
                  role="menu"
                  className="absolute right-0 top-9 z-30 w-44 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg shadow-slate-900/10 dark:shadow-black/40 py-1 overflow-hidden"
                >
                  <button
                    id="room-header-rename-room-btn"
                    data-testid="room-header-rename-room-btn"
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsMoreMenuOpen(false);
                      setIsEditModalOpen(true);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span>Rename Room</span>
                  </button>
                  <Link
                    to={`/rooms/${roomId}/attendance`}
                    id="room-attendance-link"
                    data-testid="room-attendance-link"
                    role="menuitem"
                    onClick={() => setIsMoreMenuOpen(false)}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <ClipboardList className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span>Attendance</span>
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* Sidebar toggle */}
          <button
            id="room-sidebar-toggle"
            type="button"
            onClick={() => setSidebarOpen(v => !v)}
            title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            aria-pressed={sidebarOpen}
            className={`h-8 w-8 inline-flex items-center justify-center shrink-0 rounded-xl border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer ${
              sidebarOpen
                ? 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200/80 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:border-slate-200 dark:hover:border-slate-700'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
          </button>

          {/* More options menu (Google Meet style) */}
          <div className="relative" ref={moreMenuRef}>
            <button
              id="room-more-menu-btn"
              data-testid="room-more-menu-btn"
              type="button"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
              title="More options"
              aria-label="More options"
              className={`h-8 w-8 inline-flex items-center justify-center shrink-0 rounded-xl border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer ${
                moreMenuOpen || showCaptions
                  ? 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200/80 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:border-slate-200 dark:hover:border-slate-700'
              }`}
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {moreMenuOpen && (
              <div
                id="room-more-menu-dropdown"
                data-testid="room-more-menu-dropdown"
                role="menu"
                aria-label="More room options"
                className="absolute right-0 mt-2 w-60 rounded-2xl bg-slate-900/95 backdrop-blur-xl border border-slate-700/80 shadow-2xl shadow-black/40 p-1.5 z-50 text-slate-100"
              >
                <button
                  id="room-more-toggle-captions-btn"
                  data-testid="room-more-toggle-captions-btn"
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showCaptions}
                  onClick={() => {
                    setShowCaptions((prev) => !prev);
                    setMoreMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-slate-100 hover:bg-indigo-500/20 hover:text-white transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Subtitles className="w-4 h-4 text-indigo-400 shrink-0" />
                    <span className="truncate">
                      {showCaptions ? 'Turn off Live Captions' : 'Turn on Live Captions'}
                    </span>
                  </span>
                  {showCaptions && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-indigo-500/25 text-indigo-300 border border-indigo-400/30 shrink-0">
                      ON
                    </span>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* US-LIVE-05 Acceptance Criteria 3: All participants see a "Session has ended" message */}
      {sessionEnded && (
        <div
          id="room-session-ended-notice"
          data-testid="room-session-ended-notice"
          className="shrink-0 bg-amber-500/10 dark:bg-amber-500/15 border-b border-amber-500/30 text-amber-800 dark:text-amber-200 px-4 sm:px-6 py-2.5 text-xs font-medium flex items-center justify-between z-10 transition-all animate-fade-in"
        >
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-amber-500 shrink-0" />
            <span className="font-semibold">Session has ended</span>
            <span className="text-amber-600/80 dark:text-amber-400/80 hidden sm:inline">
              — The host has ended the live call. You have been returned to the workspace.
            </span>
          </div>
          <button
            id="room-dismiss-ended-notice-btn"
            data-testid="room-dismiss-ended-notice-btn"
            type="button"
            onClick={() => setSessionEnded(false)}
            className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 hover:text-amber-900 dark:hover:text-amber-100 text-xs font-semibold px-2 py-0.5 rounded hover:bg-amber-500/20 transition-colors cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
            <span>Dismiss</span>
          </button>
        </div>
      )}

      {/* US-ERR-03: Camera and Mic Browser Permission Denied Banner (FRD Section 7) */}
      {mediaPermissionDenied && (
        <aside
          id="room-media-permission-banner"
          data-testid="room-media-permission-banner"
          role="alert"
          className="shrink-0 bg-amber-500/10 dark:bg-amber-950/40 border-b border-amber-500/30 text-amber-900 dark:text-amber-200 px-4 sm:px-6 py-2.5 text-xs font-medium flex items-center justify-between z-10 transition-all animate-fade-in"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
            <span className="font-bold">{PERMISSION_DENIED_MESSAGE}</span>
            <span className="text-amber-700/80 dark:text-amber-300/80 hidden md:inline">
              — You can still use chat, code, and whiteboard.
            </span>
            <a
              id="room-media-permission-help-link"
              data-testid="room-media-permission-help-link"
              href={BROWSER_PERMISSION_HELP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400 underline hover:text-indigo-700 dark:hover:text-indigo-300 ml-1.5"
              title="Learn how to allow camera and mic permissions in your browser"
            >
              <span>Help</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <button
            id="room-dismiss-permission-notice-btn"
            data-testid="room-dismiss-permission-notice-btn"
            type="button"
            onClick={() => setMediaPermissionDenied(false)}
            className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 hover:text-amber-900 dark:hover:text-amber-100 text-xs font-semibold px-2 py-0.5 rounded hover:bg-amber-500/20 transition-colors cursor-pointer"
            aria-label="Dismiss banner"
          >
            <X className="w-3.5 h-3.5" />
            <span>Dismiss</span>
          </button>
        </aside>
      )}

      {/* ── Body: main content column (tabs + workspace) + aligned sidebar ── */}
      <div className="flex flex-1 overflow-hidden min-h-0">
        {/* Main content column */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
          {/* Sub-navigation tab bar */}
          <nav
            id="room-main-tabs"
            className="h-11 shrink-0 flex items-center gap-6 px-4 sm:px-6 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-slate-950/70 backdrop-blur-sm overflow-x-auto"
            aria-label="Room workspace tabs"
          >
            {MAIN_TABS.map(({ key, label, Icon }) => (
              <button
                key={key}
                id={`room-tab-${key}`}
                data-testid={`room-tab-${key}`}
                onClick={() => {
                  setMainTab(key);
                  if (key === 'code') {
                    setPendingCodeRequests(0);
                  }
                }}
                className={`h-full inline-flex items-center gap-2 px-1 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-inset cursor-pointer ${
                  mainTab === key
                    ? 'border-indigo-600 dark:border-indigo-400 text-indigo-600 dark:text-indigo-400'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
                aria-selected={mainTab === key}
                role="tab"
              >

                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
                {key === 'code' && room?.myRole === 'host' && pendingCodeRequests > 0 && (
                  <span
                    id="room-tab-code-badge"
                    data-testid="room-tab-code-badge"
                    className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-white animate-pulse leading-none"
                  >
                    {pendingCodeRequests}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {/* Main content area */}
          <main
            className={`flex-1 overflow-y-auto p-4 sm:p-6 min-h-0 ${showCaptions ? 'pb-24' : ''}`}
            id={`room-tab-panel-${mainTab}`}
            role="tabpanel"
          >
            <ErrorBoundary fallbackTitle="An error occurred loading this workspace view">
              <div className={mainTab === 'live' ? 'h-full' : 'hidden'}>
                <LiveTab
                  roomId={roomId!}
                  sessionId={activeSession?.id ?? null}
                  inCall={isInCall}
                  onJoinCall={() => { isInCallRef.current = true; setIsInCall(true); }}
                  onLeaveCall={() => { isInCallRef.current = false; setIsInCall(false); }}
                  onEndSession={handleEndSession}
                  isHost={room.myRole === 'host'}
                  disabled={isReconnecting}
                  isReconnecting={isReconnecting}
                  onMediaPermissionError={setMediaPermissionDenied}
                />
              </div>
              {mainTab === 'whiteboard' && (
                <WhiteboardTab
                  roomId={roomId!}
                  canWhiteboard={room.myRole === 'host' || Boolean(currentMember?.permissions?.canWhiteboard ?? false)}
                  isHost={room.myRole === 'host'}
                  initialElements={boardElements}
                  onElementsChange={setBoardElements}
                  disabled={isReconnecting}
                />
              )}
              {mainTab === 'code' && (
                <CodeTab
                  roomId={roomId!}
                  canCode={room.myRole === 'host' || Boolean(currentMember?.permissions?.canCode ?? true)}
                  members={room.members || []}
                  initialCodeState={codeState}
                  onCodeStateChange={setCodeState}
                  isHost={room.myRole === 'host'}
                  disabled={isReconnecting}
                />
              )}
            </ErrorBoundary>
          </main>

          {/* Real-Time Regional Language Captions (English -> Marathi & Hindi) */}
          {showCaptions && (
            <LiveCaptions
              socket={socket}
              roomCode={roomId!}
              isTeacher={room.myRole === 'host'}
              onClose={() => setShowCaptions(false)}
            />
          )}
        </div>


        {/* Sidebar */}
        {sidebarOpen && (
          <aside
            id="room-sidebar"
            className="w-72 lg:w-80 shrink-0 border-l border-slate-200/80 dark:border-slate-800/80 bg-white/75 dark:bg-slate-950/75 backdrop-blur-sm flex flex-col overflow-hidden"
          >
            {/* Sidebar tab bar aligned seamlessly with room-main-tabs */}
            <nav
              id="room-sidebar-tabs"
              className="h-11 shrink-0 flex items-center border-b border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-slate-950/70"
              aria-label="Room sidebar tabs"
            >
              {getSideTabs(room?.myRole === 'host').map(({ key, label, Icon }) => (
                <button
                  key={key}
                  id={`room-sidebar-tab-${key}`}
                  data-testid={`room-sidebar-tab-${key}`}
                  onClick={() => setSideTab(key)}
                  className={`flex-1 h-full inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-inset cursor-pointer ${
                    sideTab === key
                      ? 'border-indigo-600 dark:border-indigo-400 text-indigo-600 dark:text-indigo-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                  aria-selected={sideTab === key}
                  role="tab"
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>

            {/* Sidebar panel content */}
            <div className="flex-1 overflow-hidden min-h-0">
              {sideTab === 'chat' && <ChatPanel roomId={roomId!} disabled={isReconnecting} />}
              {sideTab === 'people' && <PeoplePanel room={room} />}
            </div>
          </aside>
        )}
      </div>

      {/* Edit Room Modal for host */}
      {room.myRole === 'host' && isEditModalOpen && (
        <EditRoomModal
          isOpen={isEditModalOpen}
          room={room}
          onClose={() => setIsEditModalOpen(false)}
          onSuccess={(updated) => {
            room.name = updated.name;
            room.description = updated.description;
          }}
          onArchive={() => {
            navigate('/', { replace: true, state: { flash: 'ROOM_ARCHIVED' } });
          }}
        />
      )}

      {!isAiDrawerOpen && (
        <button
          id="room-ai-assistant-toggle-btn"
          data-testid="room-ai-assistant-toggle-btn"
          type="button"
          onClick={toggleDrawer}
          title="Ask AI Assistant"
          aria-label="Ask AI Assistant"
          className="fixed bottom-6 right-6 z-50 flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 via-indigo-600 to-purple-600 text-white shadow-lg shadow-indigo-500/40 transition-transform duration-200 hover:scale-110 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 cursor-pointer"
        >
          <Sparkles className="h-6 w-6" />
        </button>
      )}

      {/* US-PERM-03: Real-time non-blocking permission change toast notification (FR-4.4) */}
      <PermissionToastContainer
        roomId={roomId}
        currentUserId={user?.id}
        initialPermissions={currentMember?.permissions || null}
      />
    </div>
  );
};

export default RoomPage;
