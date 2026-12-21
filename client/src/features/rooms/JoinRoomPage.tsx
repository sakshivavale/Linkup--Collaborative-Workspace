import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { GuestJoinResponse, RoomPreviewDto } from '@linkup/shared';
import { useAuth } from '../../context/AuthContext';
import { api, API_BASE_URL, HttpError } from '../../lib/api';
import { saveGuestSession, saveAuthRedirect } from '../../lib/guestSession';
import { Logo } from '../../components/ui/Logo';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import {
  Loader2,
  Users,
  Radio,
  LogIn,
  UserPlus,
  UserCheck,
  AlertCircle,
  Clock,
  ArrowRight,
  KeyRound,
  Lock,
} from 'lucide-react';

export const JoinRoomPage: React.FC = () => {
  const { roomCode: rawRoomCode } = useParams<{ roomCode: string }>();
  const navigate = useNavigate();
  const { session, loading: authLoading } = useAuth();

  const roomCode = (rawRoomCode || '').trim().toUpperCase();
  const redirectPath = `/join/${roomCode}`;

  const [preview, setPreview] = useState<RoomPreviewDto | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [joiningAuthed, setJoiningAuthed] = useState(false);

  // Guest join form state
  const [displayName, setDisplayName] = useState('');
  const [guestSubmitting, setGuestSubmitting] = useState(false);
  const [guestError, setGuestError] = useState<string | null>(null);
  const [waitingGuestId, setWaitingGuestId] = useState<string | null>(null);
  const [deniedMessage, setDeniedMessage] = useState<string | null>(null);

  // Manual code fallback state
  const [fallbackCode, setFallbackCode] = useState('');

  // Auto-join if already logged in
  useEffect(() => {
    if (authLoading || !session || !roomCode) return;

    let cancelled = false;
    const joinAsAuthenticatedUser = async () => {
      setJoiningAuthed(true);
      setPreviewError(null);
      try {
        const res = await api.post<{ roomId: string }>('/api/rooms/join', { code: roomCode });
        if (!cancelled && res?.roomId) {
          navigate(`/rooms/${res.roomId}`, { replace: true });
        }
      } catch (err: unknown) {
        if (!cancelled) {
          if (err instanceof HttpError && (err.status === 404 || err.status === 400)) {
            setPreviewError('This classroom invite link is invalid or has expired.');
          } else {
            setPreviewError('Unable to join classroom. Please try again or enter a code manually.');
          }
          setJoiningAuthed(false);
          setLoadingPreview(false);
        }
      }
    };

    joinAsAuthenticatedUser();
    return () => {
      cancelled = true;
    };
  }, [authLoading, session, roomCode, navigate]);

  // Fetch public room preview when logged out
  useEffect(() => {
    if (authLoading || session) return;

    if (!roomCode || roomCode.length !== 6) {
      setPreviewError('This classroom invite link is invalid or has expired.');
      setLoadingPreview(false);
      return;
    }

    let cancelled = false;
    const loadPreview = async () => {
      setLoadingPreview(true);
      setPreviewError(null);
      try {
        const res = await fetch(`${API_BASE_URL}/api/rooms/${encodeURIComponent(roomCode)}/preview`);
        if (!res.ok) {
          if (!cancelled) {
            setPreviewError(
              res.status === 404
                ? 'This classroom invite link is invalid or has expired.'
                : 'Unable to load classroom details.'
            );
          }
          return;
        }
        const data = (await res.json()) as RoomPreviewDto;
        if (!cancelled) {
          setPreview(data);
        }
      } catch {
        if (!cancelled) {
          setPreviewError('Unable to reach the server. Please check your connection.');
        }
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    };

    loadPreview();
    return () => {
      cancelled = true;
    };
  }, [authLoading, session, roomCode]);

  // Poll waiting-room status when waiting for host approval
  useEffect(() => {
    if (!waitingGuestId || !roomCode) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/rooms/${encodeURIComponent(roomCode)}/guest-status/${encodeURIComponent(waitingGuestId)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as GuestJoinResponse;
        if (cancelled) return;

        if (data.status === 'admitted' && data.token) {
          saveGuestSession({
            token: data.token,
            roomId: data.roomId,
            roomCode: data.roomCode,
            guestId: data.guestId,
            displayName: data.displayName,
            permissions: data.permissions,
          });
          navigate(`/rooms/${data.roomId}`, { replace: true });
        } else if (data.status === 'denied') {
          setWaitingGuestId(null);
          setDeniedMessage('The host declined your request to join as a guest.');
        }
      } catch {
        // Keep polling on transient network error
      }
    };

    const interval = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [waitingGuestId, roomCode, navigate]);

  const handleGuestJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setGuestError('Please enter your display name.');
      return;
    }

    setGuestSubmitting(true);
    setGuestError(null);
    setDeniedMessage(null);

    try {
      const res = await fetch(`${API_BASE_URL}/api/rooms/${encodeURIComponent(roomCode)}/guest-join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: trimmed }),
      });

      const data = await res.json();
      if (!res.ok) {
        setGuestError(data?.error?.message || 'Unable to join as guest.');
        return;
      }

      const joinRes = data as GuestJoinResponse;
      if (joinRes.status === 'waiting') {
        setWaitingGuestId(joinRes.guestId);
      } else if (joinRes.status === 'admitted' && joinRes.token) {
        saveGuestSession({
          token: joinRes.token,
          roomId: joinRes.roomId,
          roomCode: joinRes.roomCode,
          guestId: joinRes.guestId,
          displayName: joinRes.displayName,
          permissions: joinRes.permissions,
        });
        navigate(`/rooms/${joinRes.roomId}`, { replace: true });
      }
    } catch {
      setGuestError('Network error. Please try again.');
    } finally {
      setGuestSubmitting(false);
    }
  };

  const handleFallbackSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = fallbackCode.trim().toUpperCase();
    if (clean.length === 6) {
      navigate(`/join/${clean}`);
    }
  };

  const persistRedirect = () => {
    saveAuthRedirect(redirectPath);
  };

  return (
    <div className="min-h-screen ambient-bg flex items-center justify-center p-4 sm:p-6 relative transition-colors duration-300">
      <div className="absolute top-5 right-5 z-20">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-6">
          <div className="flex justify-center mb-3">
            <Logo size="lg" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight heading-gradient">
            Join Classroom
          </h1>
        </div>

        <div className="glass-panel rounded-2xl p-6 sm:p-7 shadow-xl space-y-5">
          {authLoading || joiningAuthed || loadingPreview ? (
            <div className="py-10 flex flex-col items-center gap-3 text-slate-500 dark:text-slate-400">
              <Loader2 className="w-7 h-7 animate-spin text-indigo-600 dark:text-indigo-400" />
              <p className="text-sm font-medium">
                {joiningAuthed ? 'Entering classroom...' : 'Loading classroom details...'}
              </p>
            </div>
          ) : previewError ? (
            <div className="space-y-5">
              <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 flex items-start gap-3 text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="text-sm font-medium">{previewError}</div>
              </div>

              <form onSubmit={handleFallbackSubmit} className="space-y-3">
                <label
                  htmlFor="fallback-room-code"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400"
                >
                  Join with 6-character Code
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="fallback-room-code"
                      type="text"
                      maxLength={6}
                      value={fallbackCode}
                      onChange={(e) => setFallbackCode(e.target.value.toUpperCase())}
                      placeholder="e.g. EVL7RQ"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono uppercase tracking-widest text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={fallbackCode.trim().length !== 6}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold transition-colors"
                  >
                    Go
                  </button>
                </div>
              </form>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-center">
                <Link
                  to={session ? '/' : '/login'}
                  className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  {session ? 'Back to Dashboard' : 'Go to Sign In'}
                </Link>
              </div>
            </div>
          ) : preview ? (
            <>
              {/* Room Metadata Card */}
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-200/70 dark:border-indigo-500/30">
                    {preview.roomCode}
                  </span>
                  {preview.isLive ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-500/30">
                      <Radio className="w-3 h-3 animate-pulse" />
                      Live Now
                    </span>
                  ) : (
                    <span className="text-[11px] font-medium text-slate-400">Not Live</span>
                  )}
                </div>

                <h2 className="text-lg font-bold text-slate-900 dark:text-white leading-snug">
                  {preview.title}
                </h2>

                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>Host: <strong className="text-slate-700 dark:text-slate-200">{preview.teacherName}</strong></span>
                  <span className="inline-flex items-center gap-1">
                    <Users className="w-3.5 h-3.5" />
                    {preview.memberCount} {preview.memberCount === 1 ? 'member' : 'members'}
                  </span>
                </div>
              </div>

              {/* Account Actions (Always Available) */}
              <div className="space-y-2.5">
                <Link
                  to={`/login?redirect=${encodeURIComponent(redirectPath)}`}
                  onClick={persistRedirect}
                  data-testid="join-signin-link"
                  className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-md shadow-indigo-600/20 transition-all"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Sign In to Join</span>
                </Link>
                <Link
                  to={`/register?redirect=${encodeURIComponent(redirectPath)}`}
                  onClick={persistRedirect}
                  data-testid="join-register-link"
                  className="w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Create an Account</span>
                </Link>
              </div>

              {/* Guest Join Section (only when allowGuests === true) */}
              {preview.allowGuests ? (
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Or Join as Guest
                    </span>
                    {preview.requiresApproval && (
                      <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                        Host approval required
                      </span>
                    )}
                  </div>

                  {waitingGuestId ? (
                    <div
                      data-testid="guest-waiting-room"
                      className="p-4 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 flex items-center gap-3 text-amber-800 dark:text-amber-300"
                    >
                      <Clock className="w-5 h-5 shrink-0 animate-pulse" />
                      <div className="text-xs leading-relaxed">
                        <p className="font-bold">Waiting for host approval...</p>
                        <p className="opacity-90">You will enter the classroom automatically once admitted.</p>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleGuestJoin} className="space-y-3">
                      {deniedMessage && (
                        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 font-medium">
                          {deniedMessage}
                        </div>
                      )}
                      {guestError && (
                        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 font-medium">
                          {guestError}
                        </div>
                      )}
                      <div>
                        <label htmlFor="guest-display-name" className="sr-only">
                          Display Name
                        </label>
                        <input
                          id="guest-display-name"
                          data-testid="guest-display-name-input"
                          type="text"
                          maxLength={50}
                          value={displayName}
                          onChange={(e) => {
                            setDisplayName(e.target.value);
                            if (guestError) setGuestError(null);
                          }}
                          placeholder="Enter your display name"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <button
                        type="submit"
                        data-testid="guest-join-submit-btn"
                        disabled={guestSubmitting || !displayName.trim()}
                        className="w-full py-2.5 px-4 rounded-xl bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors"
                      >
                        {guestSubmitting ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Joining...</span>
                          </>
                        ) : (
                          <>
                            <UserCheck className="w-4 h-4" />
                            <span>Join as Guest</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </>
                        )}
                      </button>
                    </form>
                  )}
                </div>
              ) : (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>Guest access is disabled for this classroom. Please sign in or create an account.</span>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
