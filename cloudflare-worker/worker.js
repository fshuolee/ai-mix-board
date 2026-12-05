/**
 * AI Mix Board - Cloudflare Worker
 * 1. Media CORS Proxy: GET/HEAD /?url=https://... (streaming, Range, inline headers)
 * 2. Google OAuth Silent Refresh Proxy:
 *    - GET  /auth/status   -> { ok: true, configured: boolean }
 *    - POST /auth/exchange -> exchanges authorization code + PKCE verifier for access_token & refresh_token
 *    - POST /auth/refresh  -> silently refreshes access_token using refresh_token
 *
 * Required Cloudflare Secret:
 *   GOOGLE_CLIENT_SECRET  (set via Cloudflare Dashboard -> Worker -> Settings -> Variables and Secrets)
 * Optional Cloudflare Vars:
 *   GOOGLE_CLIENT_ID      (defaults to AI Mix Board's default Web Client ID)
 *   ALLOWED_ORIGINS       (comma-separated extra allowed origins for /auth/*)
 */

const DEFAULT_GOOGLE_CLIENT_ID =
  '244200756201-evcta7f45agj41ei70cnal8jr7ur1q17.apps.googleusercontent.com';

const DEFAULT_AUTH_ALLOWED_ORIGINS = [
  'https://fshuolee.github.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

const MEDIA_ALLOWED_HOSTS = [
  'aliyuncs.com',
  'atlascloud.ai',
  'fal.media',
  'fal.run',
  'replicate.delivery',
  'openai.com',
  'google.com',
  'googleapis.com',
];

function getAllowedAuthOrigins(env) {
  const extra = (env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return new Set([...DEFAULT_AUTH_ALLOWED_ORIGINS, ...extra]);
}

function buildAuthCorsHeaders(origin, allowedOrigins) {
  const allowOrigin = origin && allowedOrigins.has(origin) ? origin : '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

function jsonResponse(payload, status, corsHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders,
    },
  });
}

async function handleAuthRoutes(request, env, pathname) {
  const origin = request.headers.get('Origin') || '';
  const allowedOrigins = getAllowedAuthOrigins(env);
  const corsHeaders = buildAuthCorsHeaders(origin, allowedOrigins);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // Enforce strict Origin allowlist on browser requests to /auth/*
  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse({ error: 'Origin not allowed' }, 403, corsHeaders);
  }

  const clientId = (env?.GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID).trim();
  const clientSecret = (env?.GOOGLE_CLIENT_SECRET || '').trim();

  if (pathname === '/auth/status') {
    return jsonResponse(
      { ok: true, configured: Boolean(clientId && clientSecret) },
      200,
      corsHeaders
    );
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, corsHeaders);
  }

  if (!clientId || !clientSecret) {
    return jsonResponse(
      {
        error: 'OAUTH_NOT_CONFIGURED',
        error_description: 'Worker 尚未設定 GOOGLE_CLIENT_SECRET。',
      },
      503,
      corsHeaders
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400, corsHeaders);
  }

  if (pathname === '/auth/exchange') {
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const redirectUri = typeof body?.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
    const codeVerifier = typeof body?.code_verifier === 'string' ? body.code_verifier.trim() : '';

    if (!code || !redirectUri) {
      return jsonResponse({ error: 'Missing code or redirect_uri' }, 400, corsHeaders);
    }

    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const tokenData = await tokenRes.json();
    return jsonResponse(tokenData, tokenRes.status, corsHeaders);
  }

  if (pathname === '/auth/refresh') {
    const refreshToken = typeof body?.refresh_token === 'string' ? body.refresh_token.trim() : '';
    if (!refreshToken) {
      return jsonResponse({ error: 'Missing refresh_token' }, 400, corsHeaders);
    }

    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const tokenData = await tokenRes.json();
    return jsonResponse(tokenData, tokenRes.status, corsHeaders);
  }

  return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
}

async function handleMediaProxy(request, requestUrl) {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }

  const targetUrlStr = requestUrl.searchParams.get('url');
  if (!targetUrlStr) {
    return new Response(
      JSON.stringify({ error: 'Missing "url" query parameter. Example: /?url=https://...' }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      }
    );
  }

  let targetUrl;
  try {
    targetUrl = new URL(targetUrlStr);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid URL format' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }

  const isAllowed = MEDIA_ALLOWED_HOSTS.some(
    host => targetUrl.hostname === host || targetUrl.hostname.endsWith(`.${host}`)
  );
  if (!isAllowed) {
    return new Response(JSON.stringify({ error: `Host not allowed: ${targetUrl.hostname}` }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }

  const upstreamHeaders = new Headers();
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    upstreamHeaders.set('Range', rangeHeader);
  }
  upstreamHeaders.set('User-Agent', 'Mozilla/5.0 (compatible; AIMixBoardProxy/1.0)');

  const upstreamRes = await fetch(targetUrl.toString(), {
    method: request.method,
    headers: upstreamHeaders,
  });

  const responseHeaders = new Headers(upstreamRes.headers);
  responseHeaders.set('Access-Control-Allow-Origin', '*');
  responseHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  responseHeaders.set(
    'Access-Control-Expose-Headers',
    'Content-Range, Content-Length, Content-Type, Accept-Ranges'
  );
  responseHeaders.set('Content-Disposition', 'inline');
  responseHeaders.delete('x-oss-force-download');

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: responseHeaders,
  });
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    if (requestUrl.pathname.startsWith('/auth/')) {
      return handleAuthRoutes(request, env, requestUrl.pathname);
    }
    return handleMediaProxy(request, requestUrl);
  },
};
