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

interface TokenResponse {
  access_token: string;
  expires_in: number;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: TokenResponse) => void;
          }) => TokenClient;
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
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

export function getStoredAccessToken(): string | null {
  const token = sessionStorage.getItem(STORAGE_TOKEN_KEY);
  const expiryStr = sessionStorage.getItem(STORAGE_EXPIRY_KEY);
  if (!token || !expiryStr) return null;
  const expiry = Number(expiryStr);
  if (Date.now() >= expiry - 60_000) {
    return null;
  }
  return token;
}

export function getStoredProfile(): UserProfile | null {
  const raw = sessionStorage.getItem(STORAGE_PROFILE_KEY);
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

export async function signInWithGoogle(prompt: '' | 'consent' | 'select_account' = ''): Promise<{
  accessToken: string;
  profile: UserProfile;
}> {
  const clientId = getConfiguredClientId();
  if (!clientId || clientId.includes('SEU_CLIENT_ID')) {
    throw new Error('Client ID do Google não configurado.');
  }

  await waitForGisLoaded();

  const token = await new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPES,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Falha na autenticação Google.'));
          return;
        }
        const expiresAt = Date.now() + (resp.expires_in || 3600) * 1000;
        sessionStorage.setItem(STORAGE_TOKEN_KEY, resp.access_token);
        sessionStorage.setItem(STORAGE_EXPIRY_KEY, String(expiresAt));
        resolve(resp.access_token);
      },
    });

    client.requestAccessToken(prompt ? { prompt } : undefined);
  });

  const profile = await fetchUserProfile(token);
  sessionStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
  return { accessToken: token, profile };
}

export async function fetchUserProfile(accessToken: string): Promise<UserProfile> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    return { name: 'Leitor', email: '' };
  }
  const data = (await res.json()) as { name?: string; email?: string; picture?: string };
  return {
    name: data.name || data.email || 'Leitor',
    email: data.email || '',
    picture: data.picture,
  };
}

export function signOutGoogle(): void {
  const token = sessionStorage.getItem(STORAGE_TOKEN_KEY);
  sessionStorage.removeItem(STORAGE_TOKEN_KEY);
  sessionStorage.removeItem(STORAGE_EXPIRY_KEY);
  sessionStorage.removeItem(STORAGE_PROFILE_KEY);

  if (token && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(token, () => {});
    } catch {
      // ignora erro de revogação
    }
  }
}
