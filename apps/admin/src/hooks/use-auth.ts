import { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '@/lib/api';

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  full_name?: string | null;
  mfa_enabled?: boolean;
  passkey_count?: number;
}

interface AuthState {
  user: AuthUser | null;
  isLoading: boolean;
}

/** Admin della sessione corrente (GET /api/auth/me). Il login vive in pages/login.tsx con authClient. */
export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const res = await fetch(`${API_BASE}/api/auth/me`, { credentials: 'include' });
  if (!res.ok) return null;
  const data = (await res.json()) as { user?: AuthUser };
  return data.user ?? null;
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({ user: null, isLoading: true });

  const reload = useCallback(async () => {
    try {
      const user = await fetchCurrentUser();
      setState({ user, isLoading: false });
      return user;
    } catch {
      setState({ user: null, isLoading: false });
      return null;
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Chiude la sessione di questo dispositivo (le altre restano: Impostazioni → Sicurezza). */
  const signOut = useCallback(async () => {
    await fetch(`${API_BASE}/api/auth/logout`, {
      method: 'POST',
      credentials: 'include',
    }).catch((err) => console.error('Logout request failed:', err));
    setState({ user: null, isLoading: false });
  }, []);

  return {
    user: state.user,
    isLoading: state.isLoading,
    reload,
    signOut,
  };
}
