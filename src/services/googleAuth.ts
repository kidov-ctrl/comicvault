import type { UserProfile } from '../types/catalog';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const STORAGE_TOKEN_KEY = 'comicvault_access_token';
const STORAGE_EXPIRY_KEY = 'comicvault_token_expiry';
const STORAGE_PROFILE_KEY = 'comicvault_user_profile';
const STORAGE_CLIENT_ID_KEY = 'comicvault_custom_client_id';

const TOKEN_SAFETY_MARGIN_MS = 120_000; // 2 minutos antes de expirar

interface TokenResponse {
  access_token: string;
  expires_in: number;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            callback: (response: TokenResponse) => void;
            error_callback?: (error: { type: string; message?: string }) => void;
          }) => TokenClient;
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
}

type TokenListener = (newToken: string) => void;
const tokenListeners = new Set<TokenListener>();

export function subscribeTokenRefresh(listener: TokenListener): () => void {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
}

function notifyTokenRefreshed(token: string): void {
  tokenListeners.forEach((listener) => {
    try {
      listener(token);
    } catch {
      // ignora erro de listener
    }
  });
}

export function getConfiguredClientId(): string {
  const custom = localStorage.getItem(STORAGE_CLIENT_ID_KEY)?.trim();
  if (custom) return custom;
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';
}

export function setCustomClientId(clientId: string): void {
  const trimmed = clientId.trim();
  if (trimmed) {
    localStorage.setItem(STORAGE_CLIENT_ID_KEY, trimmed);
  } else {
    localStorage.removeItem(STORAGE_CLIENT_ID_KEY);
  }
}

export function getTokenExpiryMs(): number | null {
  const expiryStr = localStorage.getItem(STORAGE_EXPIRY_KEY);
  if (!expiryStr) return null;
  const expiry = Number(expiryStr);
  return Number.isFinite(expiry) ? expiry : null;
}

export function getStoredAccessToken(): string | null {
  const token = localStorage.getItem(STORAGE_TOKEN_KEY);
  const expiry = getTokenExpiryMs();
  if (!token || !expiry) return null;
  if (Date.now() >= expiry - TOKEN_SAFETY_MARGIN_MS) {
    return null;
  }
  return token;
}

export function getStoredProfile(): UserProfile | null {
  const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UserProfile;
  } catch {
    return null;
  }
}

export async function waitForGisLoaded(timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!window.google?.accounts?.oauth2) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Google Identity Services não carregou. Verifique sua conexão.');
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

function saveTokenToStorage(accessToken: string, expiresInSec: number): void {
  const expiresAt = Date.now() + (expiresInSec || 3600) * 1000;
  localStorage.setItem(STORAGE_TOKEN_KEY, accessToken);
  localStorage.setItem(STORAGE_EXPIRY_KEY, String(expiresAt));
  notifyTokenRefreshed(accessToken);
}

export async function signInWithGoogle(
  prompt: '' | 'consent' | 'select_account' = '',
): Promise<{
  accessToken: string;
  profile: UserProfile;
}> {
  const clientId = getConfiguredClientId();
  if (!clientId || clientId.includes('SEU_CLIENT_ID')) {
    throw new Error('Client ID do Google não configurado.');
  }

  await waitForGisLoaded();
  const storedProfile = getStoredProfile();

  const token = await new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPES,
      hint: storedProfile?.email || undefined,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Falha na autenticação Google.'));
          return;
        }
        saveTokenToStorage(resp.access_token, resp.expires_in);
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Autenticação cancelada ou bloqueada.'));
      },
    });

    client.requestAccessToken({
      ...(prompt ? { prompt } : {}),
      ...(storedProfile?.email ? { hint: storedProfile.email } : {}),
    });
  });

  const profile = await fetchUserProfile(token);
  localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
  return { accessToken: token, profile };
}

let refreshInFlight: Promise<string | null> | null = null;

/**
 * Tenta renovar o access_token silenciosamente (prompt: 'none') usando o e-mail
 * salvo como hint. Usa mutex para evitar múltiplas chamadas simultâneas em lote.
 */
export async function trySilentRefresh(): Promise<string | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    const clientId = getConfiguredClientId();
    const profile = getStoredProfile();
    if (!clientId || !profile?.email) {
      return null;
    }

    try {
      await waitForGisLoaded(5000);
    } catch {
      return null;
    }

    return new Promise<string | null>((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 6000);

      try {
        const client = window.google!.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPES,
          hint: profile.email,
          callback: (resp) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            if (resp.error || !resp.access_token) {
              resolve(null);
              return;
            }
            saveTokenToStorage(resp.access_token, resp.expires_in);
            resolve(resp.access_token);
          },
          error_callback: () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            resolve(null);
          },
        });

        client.requestAccessToken({ prompt: 'none', hint: profile.email });
      } catch {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(null);
        }
      }
    });
  })();

  try {
    return await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

export async function fetchUserProfile(accessToken: string): Promise<UserProfile> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    return getStoredProfile() || { name: 'Leitor', email: '' };
  }
  const data = (await res.json()) as { name?: string; email?: string; picture?: string };
  return {
    name: data.name || data.email || 'Leitor',
    email: data.email || '',
    picture: data.picture,
  };
}

/**
 * Limpa apenas o token expirado (sem revogar permissões no Google),
 * preservando o perfil para facilitar reautenticação com 1 toque.
 */
export function clearExpiredToken(): void {
  localStorage.removeItem(STORAGE_TOKEN_KEY);
  localStorage.removeItem(STORAGE_EXPIRY_KEY);
}

/**
 * Logout explícito do usuário: limpa sessão local e revoga o token no Google.
 */
export function signOutGoogle(): void {
  const token = localStorage.getItem(STORAGE_TOKEN_KEY);
  localStorage.removeItem(STORAGE_TOKEN_KEY);
  localStorage.removeItem(STORAGE_EXPIRY_KEY);
  localStorage.removeItem(STORAGE_PROFILE_KEY);

  if (token && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(token, () => {});
    } catch {
      // ignora erro de revogação
    }
  }
}
