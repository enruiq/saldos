/**
 * Proxy CORS mínimo para la PWA "Saldos" — Cloudflare Worker.
 *
 * 1. dash.cloudflare.com → Workers & Pages → Create → "Hello World" → pega este archivo → Deploy.
 * 2. Settings → Variables → añade un secreto PROXY_TOKEN (una contraseña larga inventada).
 * 3. (Opcional) variable ALLOWED_ORIGIN con la URL donde publiques la PWA, p. ej. https://tu-usuario.github.io
 * 4. En la app: Ajustes → URL del proxy + el mismo token.
 *
 * Solo reenvía GET a los hosts de la lista y no guarda nada.
 */
const ALLOWED_HOSTS = [
  'api.anthropic.com',
  'api.x.com',
  'api.twitter.com',
  'api.elevenlabs.io',
  'openrouter.ai',
  'api.deepseek.com',
];
const FORWARD_HEADERS = ['authorization', 'x-api-key', 'xi-api-key', 'anthropic-version', 'anthropic-beta', 'accept'];

export default {
  async fetch(req, env) {
    const origin = env.ALLOWED_ORIGIN || '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': [...FORWARD_HEADERS, 'x-proxy-token'].join(', '),
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET') return json({ message: 'Solo GET' }, 405, cors);

    if (!env.PROXY_TOKEN || req.headers.get('x-proxy-token') !== env.PROXY_TOKEN) {
      return json({ message: 'Token del proxy incorrecto' }, 401, cors);
    }

    let target;
    try { target = new URL(new URL(req.url).searchParams.get('url')); } catch { return json({ message: 'URL no válida' }, 400, cors); }
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.includes(target.hostname)) {
      return json({ message: `Host no permitido: ${target.hostname}` }, 403, cors);
    }

    const headers = new Headers();
    for (const h of FORWARD_HEADERS) { const v = req.headers.get(h); if (v) headers.set(h, v); }
    const upstream = await fetch(target.toString(), { headers });
    const out = new Headers(cors);
    out.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json');
    out.set('Cache-Control', 'no-store');
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};

const json = (b, s, h) => new Response(JSON.stringify(b), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
