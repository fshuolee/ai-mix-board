const RELOADED_BUILD_SESSION_KEY = 'ai_mix_board_reloaded_build';

export const CURRENT_APP_BUILD_ID: string =
  typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : '';

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function canCheckForAppUpdate(): boolean {
  if (import.meta.env.DEV) return false;
  if (!CURRENT_APP_BUILD_ID) return false;
  if (isLocalhost()) return false;
  return true;
}

/**
 * Fetches ./version.json with cache bypass and returns the remote buildId
 * if a newer deployment is live; otherwise returns null.
 */
export async function checkForAppUpdate(): Promise<string | null> {
  if (!canCheckForAppUpdate()) return null;

  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json();
    const remoteBuildId = typeof data?.buildId === 'string' ? data.buildId.trim() : '';
    if (!remoteBuildId || remoteBuildId === CURRENT_APP_BUILD_ID) {
      return null;
    }
    return remoteBuildId;
  } catch {
    return null;
  }
}

export function hasAttemptedAutoReload(buildId: string): boolean {
  try {
    return sessionStorage.getItem(RELOADED_BUILD_SESSION_KEY) === buildId;
  } catch {
    return false;
  }
}

async function refreshDocumentCacheAndReload(): Promise<void> {
  try {
    // Prime browser HTTP cache with the freshest index.html before reloading
    await fetch(window.location.href, { cache: 'reload' });
  } catch {
    // Best-effort cache refresh
  }
  window.location.reload();
}

/**
 * Safely auto-reloads at most once per remote buildId to avoid infinite reload loops
 * (e.g. if CDN still serves a slightly older index.html briefly).
 */
export async function performSafeAutoReload(remoteBuildId: string): Promise<boolean> {
  if (hasAttemptedAutoReload(remoteBuildId)) {
    return false;
  }
  try {
    sessionStorage.setItem(RELOADED_BUILD_SESSION_KEY, remoteBuildId);
  } catch {
    // Ignore storage errors
  }
  await refreshDocumentCacheAndReload();
  return true;
}

export async function performManualAppUpdate(): Promise<void> {
  try {
    sessionStorage.removeItem(RELOADED_BUILD_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
  await refreshDocumentCacheAndReload();
}
