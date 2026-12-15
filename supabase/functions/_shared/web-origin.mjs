export const SITE_ORIGIN = 'https://faderdeck.com.br';

const WEB_ORIGINS = new Set([
  SITE_ORIGIN,
  'https://www.faderdeck.com.br',
  'https://app.faderdeck.com.br',
  'https://fader-deck.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

export function allowedWebOrigins(configured) {
  const origins = new Set(WEB_ORIGINS);
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== 'https:') throw new TypeError('FADERDECK_WEB_URL must use HTTPS.');
    origins.add(url.origin);
  }
  return origins;
}

export function addWebCors(response, request, configured) {
  const headers = new Headers(response.headers);
  headers.delete('Access-Control-Allow-Origin');
  headers.delete('Access-Control-Allow-Headers');
  headers.delete('Access-Control-Allow-Methods');
  headers.delete('Access-Control-Max-Age');
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  headers.append('Vary', 'Origin');
  const origin = request.headers.get('Origin');
  if (origin && allowedWebOrigins(configured).has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set(
      'Access-Control-Allow-Headers',
      'authorization, apikey, x-client-info, content-type, x-app-version',
    );
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    headers.set('Access-Control-Max-Age', '86400');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
