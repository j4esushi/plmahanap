import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch } from '../api/client.ts';

export interface ClientUser {
  id: string;
  fullName: string;
  nickname: string;
  email: string;
  college: string;
  avatarUrl: string;
  role: 'student' | 'moderator';
  isVerified: boolean;
  isSuspended: boolean;
  preferredContact: string;
  notifClaimUpdates: boolean;
  notifSmartAlerts: boolean;
  createdAt: string;
}

interface AuthContextValue {
  user: ClientUser | null;
  loading: boolean;
  unreadMessagesCount: number;
  unreadNotificationsCount: number;
  pendingVerifyEmail: string | null;
  pendingDevOtp: string | null;
  setPendingOtpContext: (email: string | null, devOtp?: string | null) => void;
  refreshMe: () => Promise<void>;
  setUserDirect: (user: ClientUser | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<ClientUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [unreadMessagesCount, setUnreadMessagesCount] = useState(0);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState<string | null>(null);
  const [pendingDevOtp, setPendingDevOtp] = useState<string | null>(null);

  const refreshMe = useCallback(async () => {
    try {
      const res = await apiFetch<{
        user: ClientUser | null;
        unreadMessagesCount: number;
        unreadNotificationsCount: number;
      }>('/api/auth/me');
      setUser(res.user);
      setUnreadMessagesCount(res.unreadMessagesCount ?? 0);
      setUnreadNotificationsCount(res.unreadNotificationsCount ?? 0);
    } catch {
      setUser(null);
      setUnreadMessagesCount(0);
      setUnreadNotificationsCount(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const setPendingOtpContext = useCallback((email: string | null, devOtp: string | null = null) => {
    setPendingVerifyEmail(email);
    setPendingDevOtp(devOtp ?? null);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
      setUnreadMessagesCount(0);
      setUnreadNotificationsCount(0);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        unreadMessagesCount,
        unreadNotificationsCount,
        pendingVerifyEmail,
        pendingDevOtp,
        setPendingOtpContext,
        refreshMe,
        setUserDirect: setUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
