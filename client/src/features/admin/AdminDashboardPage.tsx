import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { socket } from '../../lib/socket';
import { api } from '../../lib/api';
import { Header } from '../../components/layout/Header';
import {
  CheckCircle2,
  XCircle,
  Radio,
  Loader2,
  Users,
  GraduationCap,
  ShieldCheck,
  Clock,
  ArrowRight,
  AlertCircle,
  RefreshCw,
  Search,
  UserCheck,
  LayoutDashboard,
  UserPlus,
  Key,
  Copy,
  Check,
  X,
} from 'lucide-react';
import { PlatformAnalyticsOverview } from '@linkup/shared';
import { AddTeacherModal } from './AddTeacherModal';
import { UserDirectoryView } from './UserDirectoryView';

interface PendingTeacher {
  id: string;
  fullName: string;
  email: string;
  createdAt: string;
  status?: string;
  subject?: string;
  notes?: string;
}

interface NotificationState {
  type: 'success' | 'info' | 'error';
  message: string;
}

const AnimatedNumber: React.FC<{ value: number; duration?: number }> = ({
  value,
  duration = 700,
}) => {
  const [displayValue, setDisplayValue] = useState(0);
  const prevValueRef = useRef(0);

  useEffect(() => {
    const start = prevValueRef.current;
    const end = Number.isFinite(value) ? value : 0;
    if (start === end) {
      setDisplayValue(end);
      return;
    }

    let rafId = 0;
    let startTime: number | null = null;

    const step = (timestamp: number) => {
      if (startTime === null) startTime = timestamp;
      const elapsed = timestamp - startTime;
      const progress = Math.min(elapsed / duration, 1);
      // Ease-out cubic for a smooth finish
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(start + (end - start) * eased);
      setDisplayValue(current);

      if (progress < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        prevValueRef.current = end;
      }
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [value, duration]);

  return <>{displayValue.toLocaleString()}</>;
};

const DonutRing: React.FC<{
  percentage: number;
  strokeColor: string;
  trackClass?: string;
  gradientId: string;
  gradientStart: string;
  gradientEnd: string;
}> = ({
  percentage,
  strokeColor,
  trackClass = 'text-slate-200 dark:text-slate-700/70',
  gradientId,
  gradientStart,
  gradientEnd,
}) => {
  const clamped = Math.max(0, Math.min(100, percentage));
  const size = 56;
  const strokeWidth = 5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const [animatedPct, setAnimatedPct] = useState(0);

  useEffect(() => {
    const timer = requestAnimationFrame(() => setAnimatedPct(clamped));
    return () => cancelAnimationFrame(timer);
  }, [clamped]);

  const offset = circumference - (animatedPct / 100) * circumference;

  return (
    <div className="relative flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={gradientStart} />
            <stop offset="100%" stopColor={gradientEnd} />
          </linearGradient>
        </defs>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className={trackClass}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 800ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      <span className={`absolute text-[11px] font-bold tabular-nums ${strokeColor}`}>
        {Math.round(clamped)}%
      </span>
    </div>
  );
};

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();

  // Active Tab: /admin vs /admin/approvals vs /admin/users
  const isApprovals = location.pathname.includes('/approvals');
  const isUsers = location.pathname.includes('/users');
  const [activeTab, setActiveTab] = useState<'overview' | 'approvals' | 'users'>(
    isUsers ? 'users' : isApprovals ? 'approvals' : 'overview'
  );

  useEffect(() => {
    if (location.pathname.includes('/approvals')) {
      setActiveTab('approvals');
    } else if (location.pathname.includes('/users')) {
      setActiveTab('users');
    } else {
      setActiveTab('overview');
    }
  }, [location.pathname]);

  // State: Platform Analytics (US-3.1)
  const [analytics, setAnalytics] = useState<PlatformAnalyticsOverview>({
    totalUsers: 0,
    activeStudents: 0,
    approvedTeachers: 0,
    pendingApprovals: 0,
    activeRooms: 0,
  });
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [isUsingCached, setIsUsingCached] = useState(false);

  // State: Pending Teacher Verifications (US-3.2)
  const [teachers, setTeachers] = useState<PendingTeacher[]>([]);
  const [teachersLoading, setTeachersLoading] = useState(true);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [actionType, setActionType] = useState<'approved' | 'rejected' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [notification, setNotification] = useState<NotificationState | null>(null);

  // State: Direct Teacher Provisioning (US-3.3)
  const [isAddTeacherOpen, setIsAddTeacherOpen] = useState(false);
  const [provisionedCredentials, setProvisionedCredentials] = useState<{
    fullName: string;
    email: string;
    temporaryPassword?: string;
    department?: string;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);

  // 1. Fetch Analytics Overview (AC 3.1.1, AC 3.1.3)
  const fetchAnalytics = useCallback(async (isBackground = false) => {
    if (!isBackground) {
      setAnalyticsLoading(true);
    }
    try {
      const data = await api.get<PlatformAnalyticsOverview>('/api/admin/analytics/overview');
      if (data) {
        setAnalytics({
          totalUsers: Number(data.totalUsers ?? data.usersCount ?? 0),
          activeStudents: Number(data.activeStudents ?? data.studentsCount ?? 0),
          approvedTeachers: Number(data.approvedTeachers ?? data.approvedTeachersCount ?? 0),
          pendingApprovals: Number(data.pendingApprovals ?? data.pendingApprovalsCount ?? 0),
          activeRooms: Number(data.activeRooms ?? data.activeRoomsCount ?? 0),
        });
        setAnalyticsError(null);
        setIsUsingCached(false);
      }
    } catch (err: any) {
      console.warn('[Admin] Failed to fetch analytics overview:', err);
      setAnalyticsError('Unable to refresh real-time metrics.');
      setIsUsingCached(true);
    } finally {
      if (!isBackground) {
        setAnalyticsLoading(false);
      }
    }
  }, []);

  // 2. Fetch Pending Teachers Queue (AC 3.2.1)
  const fetchPendingTeachers = useCallback(async () => {
    try {
      const res = await api.get<{ pendingTeachers?: PendingTeacher[]; teachers?: PendingTeacher[] }>(
        '/api/admin/pending-teachers'
      );
      const list = res?.pendingTeachers || res?.teachers || [];
      setTeachers(list);
    } catch (err) {
      console.warn('[Admin] Failed to load pending teachers from API:', err);
    } finally {
      setTeachersLoading(false);
    }
  }, []);

  // 3. Initial Load, 30s Periodic Auto-Refresh, & Real-Time WebSocket Events (AC 3.1.3, AC 3.2.1)
  useEffect(() => {
    fetchAnalytics(false);
    fetchPendingTeachers();

    const pollInterval = setInterval(() => {
      fetchAnalytics(true);
      fetchPendingTeachers();
    }, 30000);

    if (!socket.connected) {
      socket.connect();
    }
    socket.emit('admin:join');

    const onTeacherCreated = (newTeacher: PendingTeacher) => {
      setTeachers((prev) => {
        if (prev.some((t) => t.id === newTeacher.id)) return prev;
        return [newTeacher, ...prev];
      });
      fetchAnalytics(true);
    };

    const onTeacherVerified = ({ id }: { id: string }) => {
      setTeachers((prev) => prev.filter((t) => t.id !== id));
      fetchAnalytics(true);
    };

    const onAnalyticsRefresh = () => {
      fetchAnalytics(true);
      fetchPendingTeachers();
    };

    socket.on('teacher_created', onTeacherCreated);
    socket.on('teacher_verified', onTeacherVerified);
    socket.on('analytics_updated', onAnalyticsRefresh);
    socket.on('session:started', onAnalyticsRefresh);
    socket.on('session:ended', onAnalyticsRefresh);

    return () => {
      clearInterval(pollInterval);
      socket.off('teacher_created', onTeacherCreated);
      socket.off('teacher_verified', onTeacherVerified);
      socket.off('analytics_updated', onAnalyticsRefresh);
      socket.off('session:started', onAnalyticsRefresh);
      socket.off('session:ended', onAnalyticsRefresh);
    };
  }, [fetchAnalytics, fetchPendingTeachers]);

  // 4. Action Handlers: Admin Approves / Rejects Teacher Application (AC 3.2.2, AC 3.2.3)
  const handleVerify = async (teacher: PendingTeacher, targetStatus: 'approved' | 'rejected') => {
    setProcessingId(teacher.id);
    setActionType(targetStatus);

    const isApprove = targetStatus === 'approved';

    // Optimistic UI updates
    setTeachers((prev) => prev.filter((t) => t.id !== teacher.id));
    setAnalytics((prev) => ({
      ...prev,
      pendingApprovals: Math.max(0, prev.pendingApprovals - 1),
      approvedTeachers: isApprove ? prev.approvedTeachers + 1 : prev.approvedTeachers,
    }));

    try {
      const payload = {
        isApproved: isApprove,
        status: isApprove ? 'APPROVED' : 'REJECTED',
      };

      // AC 3.2.2: PATCH /api/admin/users/:userId/approval
      await api.patch(`/api/admin/users/${teacher.id}/approval`, payload);

      if (isApprove) {
        setNotification({
          type: 'success',
          message: `Teacher ${teacher.fullName} has been approved successfully.`,
        });
      } else {
        setNotification({
          type: 'info',
          message: 'Teacher application has been rejected.',
        });
      }
    } catch (err: any) {
      console.error(`[Admin] Failed to ${targetStatus} teacher ${teacher.id}:`, err);
      // Revert optimistic removal if error
      setTeachers((prev) => [teacher, ...prev]);
      setNotification({
        type: 'error',
        message: `Failed to update approval for ${teacher.fullName}. Please try again.`,
      });
    } finally {
      setProcessingId(null);
      setActionType(null);
      fetchAnalytics(true);
      fetchPendingTeachers();
    }
  };

  const filteredTeachers = teachers.filter((t) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      t.fullName?.toLowerCase().includes(q) ||
      t.email?.toLowerCase().includes(q) ||
      t.subject?.toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen w-full ambient-bg flex flex-col transition-colors duration-300">
      {/* Shared Top Navbar */}
      <Header
        brandAsLink={false}
        brandAccessory={
          <div className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0">
            <Radio className="w-3 h-3 animate-pulse text-emerald-500 shrink-0" />
            <span>Real-Time Sync</span>
          </div>
        }
      />

      {/* Main Content */}
      <main className="flex-1 w-full max-w-none px-4 sm:px-6 py-6 sm:py-8">
        {/* Navigation Tabs (AC 3.2.1) */}
        <div className="w-full flex items-center justify-between flex-wrap gap-3 mb-6 border-b border-slate-200/80 dark:border-slate-800/80 pb-3">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              id="overview-tab-btn"
              data-testid="overview-tab"
              onClick={() => {
                setActiveTab('overview');
                navigate('/admin');
              }}
              className={`h-9 inline-flex items-center gap-2 px-3.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'overview'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/60'
              }`}
            >
              <LayoutDashboard className="w-4 h-4 shrink-0" />
              <span>Platform Overview</span>
            </button>

            <button
              id="users-tab-btn"
              data-testid="users-tab"
              onClick={() => {
                setActiveTab('users');
                navigate('/admin/users');
              }}
              className={`h-9 inline-flex items-center gap-2 px-3.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'users'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/60'
              }`}
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>User Directory</span>
            </button>

            <button
              id="approvals-tab-btn"
              data-testid="approvals-tab"
              onClick={() => {
                setActiveTab('approvals');
                navigate('/admin/approvals');
              }}
              className={`h-9 inline-flex items-center gap-2 px-3.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'approvals'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/60'
              }`}
            >
              <UserCheck className="w-4 h-4 shrink-0" />
              <span>Teacher Approvals</span>
              {teachers.length > 0 && (
                <span
                  id="tab-pending-badge"
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold leading-none ${
                    activeTab === 'approvals'
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                  }`}
                >
                  {teachers.length}
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0 ml-auto">
            <button
              id="add-teacher-btn"
              data-testid="add-teacher-btn"
              onClick={() => setIsAddTeacherOpen(true)}
              className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-all active:scale-95 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5 shrink-0" />
              <span>+ Add Teacher</span>
            </button>

            <button
              id="refresh-btn"
              data-testid="refresh-btn"
              onClick={() => {
                fetchAnalytics(false);
                fetchPendingTeachers();
              }}
              disabled={analyticsLoading || teachersLoading}
              className="h-9 inline-flex items-center gap-1.5 px-3 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/60 shadow-sm transition-all disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${analyticsLoading || teachersLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* AC 3.3.2: Provisioned Credentials Banner */}
        {provisionedCredentials && (
          <div
            id="provisioned-credentials-card"
            data-testid="provisioned-credentials-card"
            className="mb-6 p-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-950 dark:text-emerald-100 animate-fadeIn"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400">
                  <Key className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold">New Teacher Provisioned Successfully</h3>
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-0.5">
                    Share these temporary credentials with the instructor. They are pre-approved and can log in immediately.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setProvisionedCredentials(null)}
                className="p-1 rounded-lg hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 transition-colors"
                aria-label="Dismiss credentials"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-emerald-500/20 shadow-sm">
                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
                  Full Name
                </span>
                <span className="text-xs font-bold text-slate-900 dark:text-white mt-1 block">
                  {provisionedCredentials.fullName}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-emerald-500/20 shadow-sm">
                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
                  Institutional Email
                </span>
                <span className="text-xs font-bold text-slate-900 dark:text-white mt-1 block select-all">
                  {provisionedCredentials.email}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-emerald-500/20 shadow-sm flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
                    Temporary Password
                  </span>
                  <span className="text-xs font-mono font-bold text-emerald-700 dark:text-emerald-300 mt-1 block select-all">
                    {provisionedCredentials.temporaryPassword || '••••••••'}
                  </span>
                </div>
                {provisionedCredentials.temporaryPassword && (
                  <button
                    id="copy-provisioned-creds-btn"
                    data-testid="copy-provisioned-creds-btn"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          `Email: ${provisionedCredentials.email}\nTemporary Password: ${provisionedCredentials.temporaryPassword}`
                        );
                        setCopiedCredentials(true);
                        setTimeout(() => setCopiedCredentials(false), 2000);
                      } catch {}
                    }}
                    className="p-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-all active:scale-95 shadow-sm"
                    title="Copy email and temporary password"
                  >
                    {copiedCredentials ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Global Notification Banner (AC 3.2.2, AC 3.2.3) */}
        {notification && (
          <div
            id="admin-notification-toast"
            data-testid="admin-notification-toast"
            className={`mb-6 p-4 rounded-2xl flex items-center justify-between gap-3 text-xs font-semibold animate-fadeIn border ${
              notification.type === 'success'
                ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/30'
                : notification.type === 'error'
                ? 'bg-red-500/10 text-red-800 dark:text-red-300 border-red-500/30'
                : 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {notification.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 flex-shrink-0" />
              ) : notification.type === 'error' ? (
                <XCircle className="w-5 h-5 text-red-500 flex-shrink-0" />
              ) : (
                <AlertCircle className="w-5 h-5 text-amber-500 flex-shrink-0" />
              )}
              <span id="admin-notification-message" data-testid="admin-notification-message">
                {notification.message}
              </span>
            </div>
            <button
              id="dismiss-notification-btn"
              onClick={() => setNotification(null)}
              className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 opacity-70 hover:opacity-100 transition-opacity"
              aria-label="Dismiss notification"
            >
              <XCircle className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* AC 3.1.3: Error & Retry Banner if analytics query fails */}
        {analyticsError && (
          <div
            id="analytics-error-banner"
            className="mb-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-4 text-xs text-amber-800 dark:text-amber-200 animate-fadeIn"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 text-amber-500 flex-shrink-0" />
              <div>
                <span className="font-semibold">{analyticsError}</span>
                {isUsingCached && (
                  <span className="ml-1 opacity-90">(Displaying cached platform values)</span>
                )}
              </div>
            </div>
            <button
              id="analytics-retry-btn"
              onClick={() => fetchAnalytics(false)}
              className="px-3 py-1.5 rounded-lg font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-900 dark:text-amber-100 transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {/* Platform Analytics Overview (Shown on Overview tab) */}
        {activeTab === 'overview' && (
          <section className="mb-10 w-full" aria-label="Platform Analytics Overview">
            <style>{`
              @keyframes metricShimmer {
                0% { background-position: 0% 50%; }
                50% { background-position: 100% 50%; }
                100% { background-position: 0% 50%; }
              }
              @keyframes metricEqBar {
                0%, 100% { transform: scaleY(0.3); opacity: 0.7; }
                50% { transform: scaleY(1); opacity: 1; }
              }
              .metric-gradient-bar {
                background-size: 200% 100%;
                animation: metricShimmer 3s ease infinite;
              }
              .metric-eq-bar {
                transform-origin: bottom;
                animation: metricEqBar 1.1s ease-in-out infinite;
              }
            `}</style>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Core Platform Metrics
              </h2>
              <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                Auto-refreshes every 30s
              </span>
            </div>

            {(() => {
              const studentPct =
                analytics.totalUsers > 0
                  ? Math.min(100, Math.round((analytics.activeStudents / analytics.totalUsers) * 100))
                  : 0;
              const teacherPct =
                analytics.totalUsers > 0
                  ? Math.min(100, Math.round((analytics.approvedTeachers / analytics.totalUsers) * 100))
                  : 0;
              const activeUsersPct =
                analytics.totalUsers > 0
                  ? Math.min(
                      100,
                      Math.round(
                        ((analytics.activeStudents + analytics.approvedTeachers) / analytics.totalUsers) * 100
                      )
                    )
                  : 0;

              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                  {/* Card 1: Total Users */}
                  <div
                    id="card-total-users"
                    className="group relative glass-panel p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 shadow-sm flex flex-col justify-between transition-all duration-300 hover:-translate-y-0.5 hover:border-blue-500/50 hover:shadow-[0_0_24px_rgba(59,130,246,0.22)] overflow-hidden"
                  >
                    <div className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full bg-blue-500/10 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                    <div className="flex items-center justify-between mb-3 relative">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Total Users</span>
                      <div className="p-2 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 ring-1 ring-blue-500/20 transition-transform duration-300 group-hover:scale-110">
                        <Users className="w-4 h-4" />
                      </div>
                    </div>
                    <div className="relative">
                      <div
                        id="stat-total-users"
                        data-testid="analytics-total-users"
                        className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums"
                      >
                        {analyticsLoading && !isUsingCached ? (
                          <div className="h-8 w-16 bg-slate-200 dark:bg-slate-700 animate-pulse rounded-lg" />
                        ) : (
                          <AnimatedNumber value={analytics.totalUsers} />
                        )}
                      </div>
                      <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-700/70 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-blue-500 via-sky-400 to-indigo-500 metric-gradient-bar transition-all duration-700 ease-out"
                          style={{
                            width:
                              analyticsLoading && !isUsingCached
                                ? '0%'
                                : analytics.totalUsers > 0
                                ? `${Math.max(12, activeUsersPct)}%`
                                : '0%',
                          }}
                        />
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2">
                        Registered profiles across all roles
                      </p>
                    </div>
                  </div>

                  {/* Card 2: Active Students */}
                  <div
                    id="card-active-students"
                    className="group relative glass-panel p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 shadow-sm flex flex-col justify-between transition-all duration-300 hover:-translate-y-0.5 hover:border-indigo-500/50 hover:shadow-[0_0_24px_rgba(99,102,241,0.22)] overflow-hidden"
                  >
                    <div className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full bg-indigo-500/10 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                    <div className="flex items-center justify-between mb-3 relative">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Active Students</span>
                      <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 ring-1 ring-indigo-500/20 transition-transform duration-300 group-hover:scale-110">
                        <GraduationCap className="w-4 h-4" />
                      </div>
                    </div>
                    <div className="flex items-end justify-between gap-3 relative">
                      <div className="min-w-0">
                        <div
                          id="stat-active-students"
                          data-testid="analytics-active-students"
                          className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums"
                        >
                          {analyticsLoading && !isUsingCached ? (
                            <div className="h-8 w-16 bg-slate-200 dark:bg-slate-700 animate-pulse rounded-lg" />
                          ) : (
                            <AnimatedNumber value={analytics.activeStudents} />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                          {studentPct}% of Total Users
                        </p>
                      </div>
                      {!(analyticsLoading && !isUsingCached) && (
                        <DonutRing
                          percentage={studentPct}
                          strokeColor="text-indigo-600 dark:text-indigo-300"
                          gradientId="students-donut-gradient"
                          gradientStart="#6366f1"
                          gradientEnd="#a78bfa"
                        />
                      )}
                    </div>
                  </div>

                  {/* Card 3: Approved Teachers */}
                  <div
                    id="card-approved-teachers"
                    className="group relative glass-panel p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 shadow-sm flex flex-col justify-between transition-all duration-300 hover:-translate-y-0.5 hover:border-emerald-500/50 hover:shadow-[0_0_24px_rgba(16,185,129,0.22)] overflow-hidden"
                  >
                    <div className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full bg-emerald-500/10 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                    <div className="flex items-center justify-between mb-3 relative">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Approved Teachers</span>
                      <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 ring-1 ring-emerald-500/20 transition-transform duration-300 group-hover:scale-110">
                        <ShieldCheck className="w-4 h-4" />
                      </div>
                    </div>
                    <div className="flex items-end justify-between gap-3 relative">
                      <div className="min-w-0">
                        <div
                          id="stat-approved-teachers"
                          data-testid="analytics-approved-teachers"
                          className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums"
                        >
                          {analyticsLoading && !isUsingCached ? (
                            <div className="h-8 w-16 bg-slate-200 dark:bg-slate-700 animate-pulse rounded-lg" />
                          ) : (
                            <AnimatedNumber value={analytics.approvedTeachers} />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                          {teacherPct}% of Total Users
                        </p>
                      </div>
                      {!(analyticsLoading && !isUsingCached) && (
                        <DonutRing
                          percentage={teacherPct}
                          strokeColor="text-emerald-600 dark:text-emerald-300"
                          gradientId="teachers-donut-gradient"
                          gradientStart="#10b981"
                          gradientEnd="#34d399"
                        />
                      )}
                    </div>
                  </div>

                  {/* Card 4: Pending Approvals (AC 3.1.2) */}
                  <div
                    id="card-pending-approvals"
                    className="group relative glass-panel p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 shadow-sm flex flex-col justify-between transition-all duration-300 hover:-translate-y-0.5 hover:border-amber-500/50 hover:shadow-[0_0_24px_rgba(245,158,11,0.22)] overflow-hidden"
                  >
                    <div className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full bg-amber-500/10 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                    <div className="flex items-center justify-between mb-3 relative">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Pending Approvals</span>
                      <div className="p-2 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500/20 transition-transform duration-300 group-hover:scale-110">
                        <Clock className="w-4 h-4" />
                      </div>
                    </div>
                    <div className="relative">
                      <div
                        id="stat-pending-approvals"
                        data-testid="analytics-pending-approvals"
                        className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums"
                      >
                        {analyticsLoading && !isUsingCached ? (
                          <div className="h-8 w-16 bg-slate-200 dark:bg-slate-700 animate-pulse rounded-lg" />
                        ) : (
                          <AnimatedNumber value={analytics.pendingApprovals} />
                        )}
                      </div>

                      <div className="mt-2.5">
                        {analytics.pendingApprovals > 0 ? (
                          <div className="flex flex-col gap-1.5">
                            <span
                              id="pending-urgency-badge"
                              data-testid="pending-urgency-badge"
                              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 shadow-[0_0_12px_rgba(245,158,11,0.3)] animate-pulse w-fit"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
                              Needs Review
                            </span>
                            <button
                              id="review-queue-link"
                              data-testid="review-queue-link"
                              onClick={() => {
                                setActiveTab('approvals');
                                navigate('/admin/approvals');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 hover:underline transition-all group/link w-fit"
                            >
                              <span>Review Queue</span>
                              <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover/link:translate-x-0.5" />
                            </button>
                          </div>
                        ) : (
                          <div
                            id="all-caught-up"
                            data-testid="all-caught-up"
                            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 shadow-[0_0_12px_rgba(16,185,129,0.28)] animate-pulse w-fit"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                            <span>All Caught Up</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Card 5: Active Rooms */}
                  <div
                    id="card-active-rooms"
                    className="group relative glass-panel p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 shadow-sm flex flex-col justify-between transition-all duration-300 hover:-translate-y-0.5 hover:border-purple-500/50 hover:shadow-[0_0_24px_rgba(168,85,247,0.24)] overflow-hidden"
                  >
                    <div className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full bg-purple-500/10 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                    <div className="flex items-center justify-between mb-3 relative">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Active Rooms</span>
                      <div className="relative p-2 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 ring-1 ring-purple-500/20 transition-transform duration-300 group-hover:scale-110">
                        <span className="pointer-events-none absolute inset-0 rounded-xl bg-purple-500/20 animate-ping opacity-60" />
                        <Radio className="w-4 h-4 relative animate-pulse" />
                      </div>
                    </div>
                    <div className="flex items-end justify-between gap-3 relative">
                      <div className="min-w-0">
                        <div
                          id="stat-active-rooms"
                          data-testid="analytics-active-rooms"
                          className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums"
                        >
                          {analyticsLoading && !isUsingCached ? (
                            <div className="h-8 w-16 bg-slate-200 dark:bg-slate-700 animate-pulse rounded-lg" />
                          ) : (
                            <AnimatedNumber value={analytics.activeRooms} />
                          )}
                        </div>
                        <div className="mt-2.5 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                          <span>Live Workspaces</span>
                        </div>
                      </div>
                      <div className="flex items-end gap-1 h-7 pb-0.5 shrink-0" aria-hidden="true">
                        {[
                          { h: '45%', delay: '0s' },
                          { h: '85%', delay: '0.18s' },
                          { h: '65%', delay: '0.36s' },
                          { h: '100%', delay: '0.12s' },
                          { h: '55%', delay: '0.45s' },
                        ].map((bar, i) => (
                          <span
                            key={i}
                            className="w-1 rounded-full bg-gradient-to-t from-purple-600 to-fuchsia-400 metric-eq-bar"
                            style={{ height: bar.h, animationDelay: bar.delay }}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
          </section>
        )}

        {/* AC 3.4.1: User Directory Section */}
        {activeTab === 'users' && (
          <UserDirectoryView
            onNotify={(n) => setNotification(n)}
            onRefreshAnalytics={() => fetchAnalytics(true)}
          />
        )}

        {/* Teacher Approval Queue Section (AC 3.2.1, AC 3.2.2, AC 3.2.3) */}
        {(activeTab === 'overview' || activeTab === 'approvals') && (
          <section id="approvals-queue" className="scroll-mt-20 w-full">
          <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                  Teacher Approval Queue
                </h2>
                <span
                  id="queue-count-badge"
                  data-testid="queue-count-badge"
                  className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-300/40 dark:border-amber-500/30"
                >
                  {teachers.length} Pending
                </span>
              </div>
            </div>

            {/* Search Filter Input */}
            <div className="relative w-full sm:w-80 md:w-96">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="teacher-search-input"
                data-testid="teacher-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search teacher by name or email..."
                className="w-full pl-9 pr-3 py-1.5 rounded-xl text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          {/* Teacher Queue Table (AC 3.2.1) */}
          <div className="glass-panel rounded-2xl border border-slate-200/80 dark:border-slate-800/80 overflow-hidden shadow-sm w-full">
            {teachersLoading ? (
              <div className="p-12 flex flex-col items-center justify-center gap-3 text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
                <span className="text-xs font-medium">Loading approval queue...</span>
              </div>
            ) : filteredTeachers.length === 0 ? (
              <div className="p-12 text-center text-slate-500 dark:text-slate-400">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2 opacity-80" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  {searchQuery ? 'No teacher applications match your filter' : 'No pending teacher applications'}
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  {searchQuery
                    ? 'Try clearing the search query to see all applications.'
                    : 'All teacher applications have been reviewed! New requests will appear automatically.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto w-full">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
                      <th className="py-3 px-4">Instructor Name</th>
                      <th className="py-3 px-4">Email Address</th>
                      <th className="py-3 px-4">Registration Timestamp</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                    {filteredTeachers.map((teacher) => {
                      const formattedDate = teacher.createdAt
                        ? new Date(teacher.createdAt).toLocaleString(undefined, {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })
                        : 'Just now';

                      const isBusy = processingId === teacher.id;

                      return (
                        <tr
                          key={teacher.id}
                          id={`teacher-row-${teacher.id}`}
                          data-testid={`teacher-row-${teacher.id}`}
                          className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors animate-fadeIn"
                        >
                          <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-white">
                            <div className="flex items-center gap-2">
                              <div className="w-7 h-7 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold text-[11px]">
                                {teacher.fullName?.charAt(0)?.toUpperCase() || 'T'}
                              </div>
                              <div>
                                <div>{teacher.fullName}</div>
                                {teacher.subject && (
                                  <span className="text-[10px] text-slate-400">{teacher.subject}</span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300">
                            {teacher.email}
                          </td>
                          <td className="py-3.5 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formattedDate}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-300/40 dark:border-amber-500/30">
                              Pending Review
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              {/* AC 3.2.2: Approve Button */}
                              <button
                                id={`approve-${teacher.id}`}
                                data-testid={`approve-btn-${teacher.id}`}
                                disabled={isBusy}
                                onClick={() => handleVerify(teacher, 'approved')}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-all active:scale-95 disabled:opacity-50"
                                title="Approve instructor application"
                              >
                                {isBusy && actionType === 'approved' ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                )}
                                <span>Approve</span>
                              </button>

                              {/* AC 3.2.3: Reject Button */}
                              <button
                                id={`reject-${teacher.id}`}
                                data-testid={`reject-btn-${teacher.id}`}
                                disabled={isBusy}
                                onClick={() => handleVerify(teacher, 'rejected')}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-red-50 text-slate-700 hover:text-red-600 dark:bg-slate-800 dark:hover:bg-red-500/20 dark:text-slate-300 dark:hover:text-red-400 transition-all active:scale-95 disabled:opacity-50"
                                title="Reject instructor application"
                              >
                                {isBusy && actionType === 'rejected' ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <XCircle className="w-3.5 h-3.5" />
                                )}
                                <span>Reject</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
        )}
      </main>

      {/* AC 3.3.1: Direct + Add Teacher Modal */}
      <AddTeacherModal
        isOpen={isAddTeacherOpen}
        onClose={() => setIsAddTeacherOpen(false)}
        onSuccess={(creds) => {
          setProvisionedCredentials(creds);
          setNotification({
            type: 'success',
            message: `Teacher ${creds.fullName} has been provisioned and pre-approved successfully!`,
          });
          fetchAnalytics(true);
          fetchPendingTeachers();
        }}
      />
    </div>
  );
};
