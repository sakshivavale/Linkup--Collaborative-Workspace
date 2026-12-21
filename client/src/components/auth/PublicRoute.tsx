import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getAuthRedirect, clearAuthRedirect } from '../../lib/guestSession';
import { Loader2 } from 'lucide-react';

interface PublicRouteProps {
  children: React.ReactNode;
}

export const PublicRoute: React.FC<PublicRouteProps> = ({ children }) => {
  const { session, role, isApproved, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen ambient-bg flex items-center justify-center p-4">
        <div className="flex items-center gap-3 text-slate-600 dark:text-slate-300">
          <Loader2 className="w-5 h-5 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span className="text-sm font-medium">Loading LinkUp...</span>
        </div>
      </div>
    );
  }

  if (session) {
    const redirectParam = new URLSearchParams(location.search).get('redirect') || getAuthRedirect();
    if (redirectParam && redirectParam.startsWith('/') && !redirectParam.startsWith('//')) {
      clearAuthRedirect();
      return <Navigate to={redirectParam} replace />;
    }

    const isApprovedAdmin = (role || '').toUpperCase() === 'ADMIN' && isApproved === true;
    return <Navigate to={isApprovedAdmin ? '/admin' : '/'} replace />;
  }

  return <>{children}</>;
};
