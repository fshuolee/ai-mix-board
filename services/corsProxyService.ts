/**
 * Shared Cloudflare Worker / CORS proxy URL resolution and external media blob fetcher.
 * Zero internal service dependencies so googleAuthService, googleDriveService, and atlasCloudService
 * can all import it without circular module graphs.
 */

const STORAGE_KEY_CORS_PROXY = 'ai_mix_board_cors_proxy';
export const DEFAULT_CORS_PROXY_URL = 'https://soft-poetry-46b6.farlasonao.workers.dev/?url=';

export function getDefaultCorsProxy(): string {
  const envValue =
    (typeof process !== 'undefined' && (process.env as any)?.VITE_CORS_PROXY_URL) ||
    (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.VITE_CORS_PROXY_URL) ||
    '';

  return (envValue || DEFAULT_CORS_PROXY_URL).trim();
}

export function getCorsProxy(): string {
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem(STORAGE_KEY_CORS_PROXY);
    if (stored && stored.trim()) return stored.trim();
  }
  return getDefaultCorsProxy();
}

export function setCustomCorsProxy(proxyUrl: string): void {
  if (typeof localStorage !== 'undefined') {
    if (proxyUrl && proxyUrl.trim()) {
      localStorage.setItem(STORAGE_KEY_CORS_PROXY, proxyUrl.trim());
    } else {
      localStorage.removeItem(STORAGE_KEY_CORS_PROXY);
    }
  }
}

export function resolveCorsProxyUrl(targetUrl?: string): string | null {
  const configured = getCorsProxy();
  if (!configured) return null;

  const base = configured.trim().replace(/[?&]url=.*$/i, '').replace(/[?&]$/, '');
  if (!targetUrl) return base || null;

  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}url=${encodeURIComponent(targetUrl)}`;
}

/**
 * Returns the Worker origin/base URL (without trailing slash or `?url=` query)
 * for `/auth/*` endpoints.
 */
export function getWorkerBaseUrl(): string {
  const base = resolveCorsProxyUrl() || DEFAULT_CORS_PROXY_URL.replace(/[?&]url=.*$/i, '');
  return base.replace(/\/+$/, '');
}

/**
 * Safely fetches an image/video blob from a URL (handles data URIs, direct fetch,
 * Vite dev proxy, custom Cloudflare Worker CORS proxy, and public fallbacks).
 */
export async function fetchImageBlob(targetUrl: string): Promise<Blob | null> {
  if (targetUrl.startsWith('data:')) {
    try {
      const res = await fetch(targetUrl);
      return await res.blob();
    } catch {
      return null;
    }
  }

  // 1. Try direct fetch first
  try {
    const directRes = await fetch(targetUrl);
    if (directRes.ok) {
      return await directRes.blob();
    }
  } catch {
    // Direct fetch failed (likely CORS on OSS bucket) - proceed to proxy
  }

  // 2. Try local Vite dev server proxy
  try {
    const proxyUrl = `/api/proxy-image?url=${encodeURIComponent(targetUrl)}`;
    const proxyRes = await fetch(proxyUrl);
    if (proxyRes.ok) {
      return await proxyRes.blob();
    }
  } catch {
    // Dev proxy unavailable on production GitHub Pages
  }

  // 3. Try custom or env-configured Cloudflare Worker CORS proxy
  const customProxyUrl = resolveCorsProxyUrl(targetUrl);
  if (customProxyUrl) {
    try {
      const res = await fetch(customProxyUrl);
      if (res.ok) {
        return await res.blob();
      }
    } catch (customErr) {
      console.warn('Custom CORS proxy fetch failed:', customErr);
    }
  }

  // 4. Public CORS proxies as last-resort fallback
  const publicProxies = [
    (url: string) => `https://corsproxy.io/?${encodeURIComponent(url)}`,
    (url: string) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  ];

  for (const proxyFn of publicProxies) {
    try {
      const res = await fetch(proxyFn(targetUrl));
      if (res.ok) {
        const blob = await res.blob();
        if (blob && blob.size > 0) {
          return blob;
        }
      }
    } catch {
      // Continue to next proxy
    }
  }

  return null;
}
