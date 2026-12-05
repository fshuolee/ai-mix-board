import { GoogleUserProfile } from '../types';

declare global {
  interface Window {
    google?: any;
  }
}

const STORAGE_KEY_TOKEN = 'ai_mix_board_gtoken';
const STORAGE_KEY_USER = 'ai_mix_board_guser';
const STORAGE_KEY_REFRESH_TOKEN = 'ai_mix_board_grefresh_token';
const STORAGE_KEY_CLIENT_ID = 'ai_mix_board_client_id';
const STORAGE_KEY_PKCE_VERIFIER = 'ai_mix_board_pkce_verifier';
const STORAGE_KEY_PKCE_STATE = 'ai_mix_board_pkce_state';
const STORAGE_KEY_OAUTH_RETURN_SEARCH = 'ai_mix_board_oauth_return_search';
const STORAGE_KEY_CORS_PROXY = 'ai_mix_board_cors_proxy';
const DEFAULT_AUTH_WORKER_URL = 'https://soft-poetry-46b6.farlasonao.workers.dev';

export function getAuthWorkerBaseUrl(): string {
  try {
    const custom = localStorage.getItem(STORAGE_KEY_CORS_PROXY)?.trim();
    const envVal =
      (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.VITE_CORS_PROXY_URL) || '';
    const raw = (custom || envVal || DEFAULT_AUTH_WORKER_URL).trim();
    return raw.replace(/[?&]url=.*$/i, '').replace(/\/+$/, '');
  } catch {
    return DEFAULT_AUTH_WORKER_URL;
  }
}

export function getStoredRefreshToken(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY_REFRESH_TOKEN);
  } catch {
    return null;
  }
}

export function hasStoredRefreshToken(): boolean {
  return Boolean(getStoredRefreshToken());
}

let cachedAuthWorkerReady: boolean | null = null;
let authWorkerCheckPromise: Promise<boolean> | null = null;

export function isAuthRefreshWorkerReadyCached(): boolean {
  return cachedAuthWorkerReady === true;
}

export async function checkAuthRefreshWorkerReady(force = false): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!force && cachedAuthWorkerReady !== null) return cachedAuthWorkerReady;
  if (!force && authWorkerCheckPromise) return authWorkerCheckPromise;

  authWorkerCheckPromise = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${getAuthWorkerBaseUrl()}/auth/status`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        cachedAuthWorkerReady = false;
        return false;
      }
      const data = await res.json();
      cachedAuthWorkerReady = Boolean(data?.configured);
      return cachedAuthWorkerReady;
    } catch {
      cachedAuthWorkerReady = false;
      return false;
    } finally {
      authWorkerCheckPromise = null;
    }
  })();

  return authWorkerCheckPromise;
}

export const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
].join(' ');

type AuthListener = (user: GoogleUserProfile | null) => void;
const listeners: Set<AuthListener> = new Set();

let currentUser: GoogleUserProfile | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let isRefreshingPromise: Promise<string | null> | null = null;

export const DEFAULT_CLIENT_ID = '244200756201-evcta7f45agj41ei70cnal8jr7ur1q17.apps.googleusercontent.com';

export function getCustomClientId(): string {
  return (
    localStorage.getItem(STORAGE_KEY_CLIENT_ID) ||
    (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID ||
    DEFAULT_CLIENT_ID
  );
}

export function setCustomClientId(clientId: string): void {
  if (clientId) {
    localStorage.setItem(STORAGE_KEY_CLIENT_ID, clientId.trim());
  } else {
    localStorage.removeItem(STORAGE_KEY_CLIENT_ID);
  }
}

/**
 * Schedule a proactive background refresh (local gcloud only) or clean expiry notification.
 * IMPORTANT: Never opens a GIS popup window from a background timer.
 */
function scheduleTokenRefresh(expiresAt: number) {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  const timeUntilExpiry = expiresAt - Date.now();
  if (timeUntilExpiry <= 0) return;

  if (isLocalEnvironment() || hasStoredRefreshToken()) {
    // Pure HTTP silent refresh (local gcloud or Cloudflare Worker refresh_token): refresh proactively before expiry
    const leadTime = timeUntilExpiry > 6 * 60 * 1000
      ? 5 * 60 * 1000
      : Math.max(5000, Math.floor(timeUntilExpiry * 0.2));
    const delay = Math.max(3000, timeUntilExpiry - leadTime);

    refreshTimer = setTimeout(() => {
      refreshGoogleToken().catch(err => {
        console.warn('Proactive background token refresh failed:', err);
      });
    }, delay);
  } else {
    // On web (GIS), there is no silent iframe refresh; mark expired right when the token lapses
    // so the UI shows the 1-click reconnect state without ever spawning background popups.
    refreshTimer = setTimeout(() => {
      if (currentUser && currentUser.expiresAt <= Date.now() && !currentUser.isExpired) {
        currentUser = { ...currentUser, isExpired: true };
        try {
          localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(currentUser));
        } catch {}
        notifyListeners();
      }
    }, timeUntilExpiry + 500);
  }
}

// Initialize user from storage on load - PRESERVE user info and never nuke storage on startup
try {
  const savedUser = localStorage.getItem(STORAGE_KEY_USER);
  const savedToken = localStorage.getItem(STORAGE_KEY_TOKEN);
  if (savedUser) {
    const parsed = JSON.parse(savedUser) as GoogleUserProfile;
    if (savedToken) {
      parsed.accessToken = savedToken;
    }
    if (parsed.expiresAt && parsed.expiresAt > Date.now()) {
      parsed.isExpired = false;
      currentUser = parsed;
      scheduleTokenRefresh(parsed.expiresAt);
    } else {
      // Token expired, but PRESERVE user session so app can silently refresh or 1-click reconnect
      parsed.isExpired = true;
      currentUser = parsed;
      // Attempt background silent refresh shortly after boot if gcloud (local) or refresh_token (Worker) is available
      if (isLocalEnvironment() || hasStoredRefreshToken()) {
        setTimeout(() => {
          refreshGoogleToken().catch(() => {});
        }, 250);
      }
    }
  }
} catch (e) {
  console.warn('Failed to parse cached user', e);
}

export function getCurrentUser(): GoogleUserProfile | null {
  if (currentUser) {
    if (currentUser.expiresAt <= Date.now() && !currentUser.isExpired) {
      currentUser = { ...currentUser, isExpired: true };
    }
  }
  return currentUser;
}

export function getAccessToken(): string | null {
  const user = getCurrentUser();
  return user ? user.accessToken : null;
}

/**
 * Ensures a valid access token is returned, attempting refresh if expired
 */
export async function getValidAccessToken(): Promise<string | null> {
  const user = getCurrentUser();
  if (!user) return null;
  if (user.expiresAt > Date.now() && !user.isExpired) {
    return user.accessToken;
  }
  const refreshed = await refreshGoogleToken();
  return refreshed || null;
}

export function subscribeAuth(listener: AuthListener): () => void {
  listeners.add(listener);
  listener(getCurrentUser());
  return () => {
    listeners.delete(listener);
  };
}

function notifyListeners() {
  const user = getCurrentUser();
  listeners.forEach(fn => {
    try {
      fn(user);
    } catch (err) {
      console.error('Error in auth listener', err);
    }
  });
}

let gisLoadPromise: Promise<boolean> | null = null;

/**
 * Ensure Google Identity Services SDK (window.google.accounts.oauth2) is loaded.
 * Dynamically injects a fresh script tag if the initial one failed (e.g. offline/PWA wake).
 */
export function ensureGISLoaded(timeoutMs = 4500): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(false);
  if (window.google?.accounts?.oauth2) return Promise.resolve(true);
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<boolean>(resolve => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      if (!ok) gisLoadPromise = null;
      resolve(ok);
    };

    const poll = setInterval(() => {
      if (window.google?.accounts?.oauth2) finish(true);
    }, 100);

    const timer = setTimeout(() => finish(Boolean(window.google?.accounts?.oauth2)), timeoutMs);

    // If no live GIS script is loading, inject a fresh one
    const existing = document.querySelector<HTMLScriptElement>('script[src*="accounts.google.com/gsi/client"]');
    if (!existing || existing.dataset.gisFailed === 'true') {
      existing?.remove();
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (window.google?.accounts?.oauth2) finish(true);
      };
      script.onerror = () => {
        script.dataset.gisFailed = 'true';
        finish(false);
      };
      document.head.appendChild(script);
    } else {
      existing.addEventListener('error', () => {
        existing.dataset.gisFailed = 'true';
        finish(false);
      }, { once: true });
    }
  });

  return gisLoadPromise;
}

/**
 * Wait for Google Identity Services SDK (window.google.accounts.oauth2) to load
 */
export function waitForGIS(timeoutMs = 5000): Promise<boolean> {
  return ensureGISLoaded(timeoutMs);
}

/**
 * Helper to generate random string for PKCE
 */
function generateRandomString(length = 64): string {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const values = new Uint8Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, x => charset[x % charset.length]).join('');
}

/**
 * Helper to calculate SHA-256 base64url challenge for PKCE
 */
async function generateCodeChallenge(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Validate token scopes and fetch user info
 */
export async function fetchGoogleProfile(
  accessToken: string,
  expiresInSeconds = 3600,
  authMethod?: 'gis' | 'gcloud' | 'oauth' | 'manual'
): Promise<GoogleUserProfile> {
  // 1. Verify token scopes via tokeninfo
  const tokenInfoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${accessToken}`);
  if (!tokenInfoRes.ok) {
    throw new Error('存取 Token 無效或已過期，請重新授權登入。');
  }

  const tokenInfo = await tokenInfoRes.json();
  const scopes = (tokenInfo.scope || '').split(' ');
  const hasDrive = scopes.some((s: string) => s.includes('drive'));

  if (!hasDrive) {
    throw new Error(
      '此 Token 缺少 Google Drive 存取權限。請確認授權時已勾選 Google 雲端硬碟存取權限。'
    );
  }

  // 2. Fetch User Profile
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(`無法取得 Google 使用者資訊: ${res.statusText}`);
  }

  const data = await res.json();
  const actualExpiresIn = Number(tokenInfo.expires_in) || expiresInSeconds;
  const bufferSeconds = Math.min(60, Math.max(0, Math.floor(actualExpiresIn * 0.1)));
  const validSeconds = Math.max(10, actualExpiresIn - bufferSeconds);
  const expiresAt = Date.now() + validSeconds * 1000;

  const profile: GoogleUserProfile = {
    email: data.email || tokenInfo.email || 'user@gmail.com',
    name: data.name || data.email || tokenInfo.email || 'Google User',
    picture: data.picture,
    accessToken,
    expiresAt,
    isExpired: false,
    authMethod: authMethod || currentUser?.authMethod || (isLocalEnvironment() ? 'gcloud' : 'gis'),
  };

  currentUser = profile;
  localStorage.setItem(STORAGE_KEY_TOKEN, accessToken);
  localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(profile));
  scheduleTokenRefresh(expiresAt);
  notifyListeners();

  return profile;
}

/**
 * Refresh Google Access Token in the background.
 * Deduplicates concurrent calls and NEVER opens a popup window.
 *
 * Note: Google Identity Services (GIS) Token Client `requestAccessToken` ALWAYS
 * opens a browser popup window — even with `prompt: 'none'`. Therefore background
 * refresh only uses popup-free local gcloud refresh, and otherwise marks the session
 * as expired so the user can reconnect with a single explicit click.
 */
export async function refreshGoogleToken(): Promise<string | null> {
  // If an interactive sign-in popup is already in progress, do not interfere
  if (isAuthPopupInProgress()) {
    return null;
  }

  if (isRefreshingPromise) {
    return isRefreshingPromise;
  }

  isRefreshingPromise = (async () => {
    try {
      // 1. If we have a stored OAuth refresh_token, silently exchange it via the Cloudflare Worker (zero popups!)
      const storedRefreshToken = getStoredRefreshToken();
      if (storedRefreshToken) {
        try {
          const refreshRes = await fetch(`${getAuthWorkerBaseUrl()}/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: storedRefreshToken }),
          });
          const refreshData = await refreshRes.json().catch(() => ({}));
          if (refreshRes.ok && refreshData?.access_token) {
            const profile = await fetchGoogleProfile(
              refreshData.access_token,
              Number(refreshData.expires_in) || 3600,
              'oauth'
            );
            return profile.accessToken;
          }
          if (refreshData?.error === 'invalid_grant') {
            // Refresh token was revoked or expired (e.g. 7-day GCP Testing cap) — clear it so user can re-auth cleanly
            try {
              localStorage.removeItem(STORAGE_KEY_REFRESH_TOKEN);
            } catch {}
          }
        } catch (e) {
          console.warn('Cloudflare Worker silent token refresh failed:', e);
        }
      }

      // 2. If in local environment, attempt popup-free gcloud HTTP token refresh
      if (isLocalEnvironment()) {
        try {
          const gcloudRes = await tryFetchLocalGcloudToken();
          if (gcloudRes.success && gcloudRes.profile?.accessToken) {
            return gcloudRes.profile.accessToken;
          }
        } catch (e) {
          console.warn('gcloud local refresh failed:', e);
        }
      }

      // 2. On web, do NOT call GIS requestAccessToken({ prompt: 'none' }) in background,
      // as GIS Token Client spawns a real popup window and causes cascading popups when expired.
      // Mark user as expired while preserving identity so the UI offers a single-click reconnect.
      if (currentUser && !currentUser.isExpired) {
        currentUser = { ...currentUser, isExpired: true };
        try {
          localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(currentUser));
        } catch {}
        notifyListeners();
      }
      return null;
    } finally {
      isRefreshingPromise = null;
    }
  })();

  return isRefreshingPromise;
}

/**
 * 1. OAuth 2.0 PKCE Authorization Code Flow
 * Initiates redirect to Google OAuth with PKCE parameters
 */
export async function initiateOAuthPKCE(customClientId?: string, hintEmail?: string): Promise<void> {
  const clientId = customClientId || getCustomClientId();
  if (!clientId) {
    throw new Error('請先輸入 Google OAuth 2.0 Web Client ID 才能發起登入。');
  }

  const verifier = generateRandomString(64);
  const challenge = await generateCodeChallenge(verifier);
  const state = generateRandomString(32);

  sessionStorage.setItem(STORAGE_KEY_PKCE_VERIFIER, verifier);
  sessionStorage.setItem(STORAGE_KEY_PKCE_STATE, state);
  if (window.location.search) {
    sessionStorage.setItem(STORAGE_KEY_OAUTH_RETURN_SEARCH, window.location.search);
  }

  const redirectUri = window.location.origin + window.location.pathname;

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', SCOPES);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('include_granted_scopes', 'true');
  authUrl.searchParams.set('prompt', 'consent');
  if (hintEmail) {
    authUrl.searchParams.set('login_hint', hintEmail);
  }

  window.location.href = authUrl.toString();
}

/**
 * 2. OAuth 2.0 Direct Implicit Redirect Flow (Static SPA fallback)
 * Redirects to Google and returns token in URL hash (#access_token=...)
 */
export function initiateOAuthImplicit(customClientId?: string, hintEmail?: string): void {
  const clientId = customClientId || getCustomClientId();
  if (!clientId) {
    throw new Error('請先輸入 Google OAuth 2.0 Web Client ID 才能發起登入。');
  }

  const state = generateRandomString(32);
  sessionStorage.setItem(STORAGE_KEY_PKCE_STATE, state);
  if (window.location.search) {
    sessionStorage.setItem(STORAGE_KEY_OAUTH_RETURN_SEARCH, window.location.search);
  }

  const redirectUri = window.location.origin + window.location.pathname;

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'token');
  authUrl.searchParams.set('scope', SCOPES);
  authUrl.searchParams.set('state', state);
  if (hintEmail) {
    authUrl.searchParams.set('login_hint', hintEmail);
  } else {
    authUrl.searchParams.set('prompt', 'select_account');
  }

  window.location.href = authUrl.toString();
}

/**
 * 3. Handle OAuth Redirect Callback (both PKCE code and Implicit hash)
 * Call this on application startup
 */
export async function handleOAuthCallback(): Promise<{ success: boolean; profile?: GoogleUserProfile; error?: string }> {
  if (typeof window === 'undefined') return { success: false };

  // Check URL hash (#access_token=...&expires_in=...)
  if (window.location.hash && window.location.hash.includes('access_token')) {
    try {
      const hashParams = new URLSearchParams(window.location.hash.substring(1));
      const accessToken = hashParams.get('access_token');
      const expiresIn = Number(hashParams.get('expires_in')) || 3600;

      if (accessToken) {
        const savedSearch = sessionStorage.getItem(STORAGE_KEY_OAUTH_RETURN_SEARCH) || '';
        sessionStorage.removeItem(STORAGE_KEY_OAUTH_RETURN_SEARCH);
        const restoredSearch = window.location.search || savedSearch;
        // Clean URL hash without reloading and restore project/board query params
        window.history.replaceState({}, document.title, window.location.origin + window.location.pathname + restoredSearch);
        const profile = await fetchGoogleProfile(accessToken, expiresIn, 'oauth');
        return { success: true, profile };
      }
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  }

  // Check URL query search (?code=...&state=...)
  const queryParams = new URLSearchParams(window.location.search);
  const code = queryParams.get('code');
  const error = queryParams.get('error');

  if (error) {
    window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
    return { success: false, error: `Google 授權錯誤: ${error}` };
  }

  if (code) {
    const savedVerifier = sessionStorage.getItem(STORAGE_KEY_PKCE_VERIFIER);
    const savedState = sessionStorage.getItem(STORAGE_KEY_PKCE_STATE);
    const savedSearch = sessionStorage.getItem(STORAGE_KEY_OAUTH_RETURN_SEARCH) || '';
    const state = queryParams.get('state');

    sessionStorage.removeItem(STORAGE_KEY_PKCE_VERIFIER);
    sessionStorage.removeItem(STORAGE_KEY_PKCE_STATE);
    sessionStorage.removeItem(STORAGE_KEY_OAUTH_RETURN_SEARCH);

    window.history.replaceState({}, document.title, window.location.origin + window.location.pathname + savedSearch);

    if (savedState && state && savedState !== state) {
      return { success: false, error: 'OAuth State 驗證失敗，可能存在 CSRF 風險。' };
    }

    const clientId = getCustomClientId();
    if (!clientId) {
      return { success: false, error: '缺少 Client ID，無法完成 Token 交換。' };
    }

    try {
      const redirectUri = window.location.origin + window.location.pathname;
      const workerBase = getAuthWorkerBaseUrl();
      let tokenRes = await fetch(`${workerBase}/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          redirect_uri: redirectUri,
          ...(savedVerifier ? { code_verifier: savedVerifier } : {}),
        }),
      });

      // Fallback to direct Google token endpoint only if Worker doesn't have /auth/exchange yet
      if (tokenRes.status === 404 || tokenRes.status === 503) {
        const body = new URLSearchParams({
          client_id: clientId,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
          ...(savedVerifier ? { code_verifier: savedVerifier } : {}),
        });
        tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
      }

      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.access_token) {
        return {
          success: false,
          error: tokenData.error_description || tokenData.error || 'Token 交換失敗',
        };
      }

      if (typeof tokenData.refresh_token === 'string' && tokenData.refresh_token) {
        try {
          localStorage.setItem(STORAGE_KEY_REFRESH_TOKEN, tokenData.refresh_token);
        } catch {}
      }

      const profile = await fetchGoogleProfile(tokenData.access_token, Number(tokenData.expires_in) || 3600, 'oauth');
      return { success: true, profile };
    } catch (err: any) {
      return { success: false, error: err.message || 'Token 交換請求失敗' };
    }
  }

  return { success: false };
}

let activePopupPromise: Promise<GoogleUserProfile> | null = null;
let activePopupStartedAt = 0;
let activePopupCancel: (() => void) | null = null;
let isAuthPopupActive = false;
let popupCooldownTimer: ReturnType<typeof setTimeout> | null = null;

export function isAuthPopupInProgress(): boolean {
  return isAuthPopupActive || activePopupPromise !== null;
}

/**
 * 4. Login using Google Identity Services (GIS) Token Client popup
 * Deduplicates rapid double-clicks, but self-heals if a mobile/PWA popup was closed or blocked
 * without invoking GIS's error_callback.
 */
export function signInWithGooglePopup(customClientId?: string, hintEmail?: string): Promise<GoogleUserProfile> {
  // Deduplicate rapid clicks within 4s; if older than 4s, assume previous popup was abandoned/blocked on mobile
  if (activePopupPromise) {
    if (Date.now() - activePopupStartedAt < 4000) {
      return activePopupPromise;
    }
    activePopupCancel?.();
  }

  const clientId = customClientId || getCustomClientId();

  if (!clientId) {
    return Promise.reject(
      new Error(
        'Google Client ID 尚未設定。請在設定中輸入 GCP OAuth 2.0 Web Client ID。'
      )
    );
  }

  if (typeof window === 'undefined' || !window.google?.accounts?.oauth2) {
    const gisErr = new Error('Google 登入元件尚未載入完成，正在改用跳轉登入。') as any;
    gisErr.code = 'GIS_NOT_LOADED';
    return Promise.reject(gisErr);
  }

  if (popupCooldownTimer) {
    clearTimeout(popupCooldownTimer);
    popupCooldownTimer = null;
  }
  isAuthPopupActive = true;
  activePopupStartedAt = Date.now();

  activePopupPromise = new Promise((resolve, reject) => {
    let settled = false;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (safetyTimer) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      activePopupPromise = null;
      activePopupCancel = null;
      activePopupStartedAt = 0;
      // Retain popup active flag briefly so window focus events right after popup close don't trigger secondary auth checks
      if (popupCooldownTimer) {
        clearTimeout(popupCooldownTimer);
      }
      popupCooldownTimer = setTimeout(() => {
        isAuthPopupActive = false;
        popupCooldownTimer = null;
      }, 1500);
    };

    activePopupCancel = () => {
      if (settled) return;
      settled = true;
      finish();
      reject(new Error('先前的登入視窗未回應，已重新發起連線。'));
    };

    // Guard against mobile browsers / PWAs that close or block popups without firing error_callback
    safetyTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        finish();
        const timeoutErr = new Error('登入視窗沒有回應或被瀏覽器阻擋，建議改用「跳轉登入」。') as any;
        timeoutErr.code = 'POPUP_TIMEOUT';
        reject(timeoutErr);
      }
    }, 45000);

    try {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES,
        hint: hintEmail,
        callback: async (response: any) => {
          if (settled) return;
          settled = true;

          if (response.error) {
            console.error('Google Auth Error:', response);
            finish();
            reject(new Error(response.error_description || response.error));
            return;
          }

          try {
            const expiresIn = Number(response.expires_in) || 3600;
            const profile = await fetchGoogleProfile(response.access_token, expiresIn, 'gis');
            finish();
            resolve(profile);
          } catch (fetchErr) {
            finish();
            reject(fetchErr);
          }
        },
        error_callback: (err: any) => {
          if (settled) return;
          settled = true;
          finish();
          const isBlocked = err?.type === 'popup_failed_to_open';
          const outErr = new Error(
            isBlocked
              ? '瀏覽器阻擋了彈出視窗，請改用「跳轉登入」。'
              : (err?.message || 'Google 登入失敗或已取消')
          ) as any;
          if (isBlocked) outErr.code = 'POPUP_BLOCKED';
          reject(outErr);
        },
      });

      // If user provided hintEmail, skip account chooser
      client.requestAccessToken({
        prompt: hintEmail ? '' : 'select_account',
        hint: hintEmail,
      });
    } catch (err: any) {
      if (!settled) {
        settled = true;
        finish();
        reject(err);
      }
    }
  });

  return activePopupPromise;
}

export function isLocalEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');
}

/**
 * Set token manually
 */
export async function setManualAccessToken(token: string, expiresIn = 3600): Promise<GoogleUserProfile> {
  const profile = await fetchGoogleProfile(token.trim(), expiresIn, 'manual');
  return profile;
}

/**
 * Attempt to auto-fetch token from local dev server (if gcloud is configured with drive access)
 */
export async function tryFetchLocalGcloudToken(): Promise<{ success: boolean; profile?: GoogleUserProfile; error?: string }> {
  if (!isLocalEnvironment()) {
    return { success: false, error: 'NOT_LOCAL' };
  }
  try {
    const res = await fetch('/api/gcloud-token');
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { success: false, error: data.message || data.error || 'gcloud Token 無效' };
    }
    const data = await res.json();
    if (data.token) {
      const profile = await fetchGoogleProfile(data.token, data.expiresIn || 3600, 'gcloud');
      return { success: true, profile };
    }
  } catch (e: any) {
    return { success: false, error: e.message };
  }
  return { success: false, error: '未取得 Token' };
}

export function signOutGoogle(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  currentUser = null;
  localStorage.removeItem(STORAGE_KEY_TOKEN);
  localStorage.removeItem(STORAGE_KEY_USER);
  localStorage.removeItem(STORAGE_KEY_REFRESH_TOKEN);
  notifyListeners();
}
