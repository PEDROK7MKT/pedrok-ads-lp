'use strict';
/*
 * PK7 Hunter AI: núcleo do painel privado (/hunter).
 * Tudo aqui roda só no servidor (Vercel Functions). Nada deste arquivo vai para o navegador.
 *
 * Variáveis de ambiente (Vercel → Settings → Environment Variables):
 *   HUNTER_USER           usuário autorizado (um só; e-mail ou nome)
 *   HUNTER_PASSWORD       senha forte, mínimo 16 caracteres
 *   HUNTER_API_URL        URL do Web App do Apps Script (https)
 *   HUNTER_API_TOKEN      token secreto do Web App
 *   HUNTER_SESSION_SECRET opcional; sem ele a chave da sessão é derivada da senha
 */
const crypto = require('node:crypto');

const COOKIE = '__Host-pk7_hunter';
const SESSION_TTL_S = 12 * 60 * 60; // 12 h
const CACHE_TTL_MS = 60 * 1000;     // ~60 s
const MIN_REFRESH_MS = 5 * 1000;    // "Atualizar" não martela o Apps Script
const STALE_MAX_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12 * 1000;

/* ---------------- configuração ---------------- */
function authConfig() {
  const user = (process.env.HUNTER_USER || '').trim();
  const pass = process.env.HUNTER_PASSWORD || '';
  const ok = user.length > 0 && pass.length >= 16;
  return { ok, user, pass };
}

function sessionKey(cfg) {
  const s = process.env.HUNTER_SESSION_SECRET;
  if (s && s.length >= 32) return Buffer.from(s, 'utf8');
  // derivada da senha: trocar a senha derruba todas as sessões abertas
  return crypto.createHmac('sha256', cfg.pass).update('pk7-hunter-session-v1|' + cfg.user.toLowerCase()).digest();
}

/* ---------------- utilidades ---------------- */
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return out;
}

async function readForm(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let raw = '';
  if (typeof req.body === 'string') raw = req.body;
  else if (Buffer.isBuffer(req.body)) raw = req.body.toString('utf8');
  else {
    raw = await new Promise((resolve, reject) => {
      let d = '';
      req.on('data', (c) => { d += c; if (d.length > 10000) { reject(new Error('corpo grande demais')); req.destroy(); } });
      req.on('end', () => resolve(d));
      req.on('error', reject);
    });
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // navegadores antigos; o cookie SameSite=Strict cobre o resto
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

/* ---------------- sessão ---------------- */
function signSession(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ u: cfg.user.toLowerCase(), iat: now, exp: now + SESSION_TTL_S }));
  const sig = b64u(crypto.createHmac('sha256', sessionKey(cfg)).update(payload).digest());
  return payload + '.' + sig;
}

function hasSession(req) {
  const cfg = authConfig();
  if (!cfg.ok) return false;
  const tok = parseCookies(req)[COOKIE];
  if (!tok || tok.length > 1000) return false;
  const [payload, sig] = tok.split('.');
  if (!payload || !sig) return false;
  const expect = b64u(crypto.createHmac('sha256', sessionKey(cfg)).update(payload).digest());
  if (!safeEq(sig, expect)) return false;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return d.u === cfg.user.toLowerCase() && typeof d.exp === 'number' && d.exp > Date.now() / 1000;
  } catch { return false; }
}

function checkCredentials(user, pass) {
  const cfg = authConfig();
  if (!cfg.ok) return false;
  const u = safeEq(String(user || '').trim().toLowerCase(), cfg.user.toLowerCase());
  const p = safeEq(String(pass || ''), cfg.pass);
  return u && p;
}

const sessionCookie = (v, maxAge) =>
  `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

/* ---------------- resposta ---------------- */
function baseHeaders(res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'same-origin');
}

function send(res, status, html, extra = {}) {
  baseHeaders(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(html);
}

function redirect(res, location, status = 303, extra = {}) {
  baseHeaders(res);
  res.statusCode = status;
  res.setHeader('Location', location);
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end();
}

/* ---------------- dados do Hunter (só no servidor) ---------------- */
let cache = { data: null, at: 0, error: null, tried: 0 };

function apiConfig() {
  const url = (process.env.HUNTER_API_URL || '').trim();
  const token = process.env.HUNTER_API_TOKEN || '';
  let ok = false;
  try { ok = new URL(url).protocol === 'https:' && token.length > 0; } catch { ok = false; }
  return { ok, url, token };
}

/* Chamada genérica ao Web App. A fase 2 (iniciar/pausar descoberta, aprovar envios, editar config)
   usa esta mesma função com method 'POST' e um body JSON, sempre atrás de hasSession(). */
async function callHunter(recurso, { method = 'GET', body } = {}) {
  const cfg = apiConfig();
  if (!cfg.ok) { const e = new Error('nao_configurado'); e.code = 'nao_configurado'; throw e; }
  const u = new URL(cfg.url);
  u.searchParams.set('token', cfg.token);
  u.searchParams.set('recurso', recurso);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(u, {
      method, redirect: 'follow', signal: ctl.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.code = 'http'; throw e; }
    const text = await r.text();
    try { return JSON.parse(text); } catch { const e = new Error('resposta não é JSON'); e.code = 'json'; throw e; }
  } catch (e) {
    if (e.name === 'AbortError') { const x = new Error('tempo esgotado'); x.code = 'timeout'; throw x; }
    throw e;
  } finally { clearTimeout(t); }
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

function normalize(j) {
  if (!j || typeof j !== 'object' || !j.metricas || typeof j.metricas !== 'object') return null;
  const m = j.metricas;
  const keys = ['empresas_descobertas', 'leads_qualificados', 'auditorias_concluidas', 'emails_preparados',
    'emails_enviados', 'respostas_recebidas', 'interessados', 'negociacoes', 'clientes_fechados', 'taxa_conversao'];
  const metricas = Object.fromEntries(keys.map((k) => [k, num(m[k])]));
  const leads = (Array.isArray(j.top_leads) ? j.top_leads : [])
    .filter((l) => l && typeof l === 'object' && l.empresa)
    .map((l) => ({ ...l, score: num(l.score) }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const c = j.config && typeof j.config === 'object' ? j.config : {};
  return { gerado_em: j.gerado_em || null, metricas, leads, config: { cidade: c.cidade, segmento: c.segmento, modo_envio: c.modo_envio } };
}

async function getMetrics({ force = false } = {}) {
  const now = Date.now();
  const fresh = cache.data && now - cache.at < CACHE_TTL_MS;
  if (fresh && !(force && now - cache.at >= MIN_REFRESH_MS)) return { ...cache, cached: true };
  if (!force && !cache.data && cache.error && now - cache.tried < MIN_REFRESH_MS) return { ...cache, cached: true };
  cache.tried = now;
  try {
    const data = normalize(await callHunter('metrics'));
    if (!data) { cache = { ...cache, data: null, at: now, error: { code: 'vazio', msg: 'o Hunter respondeu sem métricas' } }; }
    else cache = { data, at: now, error: null, tried: now };
  } catch (e) {
    const keep = cache.data && now - cache.at < STALE_MAX_MS; // mostra o último dado real, avisando
    cache = { ...cache, data: keep ? cache.data : null, error: { code: e.code || 'erro', msg: e.message } };
  }
  return { ...cache, cached: false };
}

/* ---------------- layout ---------------- */
const CSS = `
@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-var.woff2) format('woff2');unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-ext-var.woff2) format('woff2');unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}
:root{--bg:#0B0D10;--panel:#12151A;--panel2:#171B21;--line:#232830;--text:#F5F6F7;--muted:#9AA1AC;--green:#00E38C;--yellow:#F5C542;--grey:#6B7280;--red:#FF6B6B}
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--bg);color-scheme:dark}
body{background:var(--bg);color:var(--text);font:15px/1.5 Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased;min-height:100vh}
a{color:var(--green);text-decoration:none}a:hover{text-decoration:underline}
.H,h1,h2{font-family:'Space Grotesk',system-ui,sans-serif;letter-spacing:-.02em}
.wrap{max-width:1200px;margin:0 auto;padding:0 20px}
header.top{border-bottom:1px solid var(--line);background:rgba(11,13,16,.9);position:sticky;top:0;z-index:5;backdrop-filter:blur(8px)}
header.top .wrap{display:flex;align-items:center;gap:16px;min-height:64px;flex-wrap:wrap;padding-top:10px;padding-bottom:10px}
.brand{font:700 18px 'Space Grotesk',sans-serif;color:var(--text);display:flex;align-items:center;gap:10px}
.brand i{width:10px;height:10px;border-radius:50%;background:var(--green);box-shadow:0 0 12px var(--green);display:inline-block}
.ctx{display:flex;gap:8px;flex-wrap:wrap;color:var(--muted);font-size:13px}
.ctx span{border:1px solid var(--line);border-radius:999px;padding:4px 10px;background:var(--panel)}
.ctx b{color:var(--text);font-weight:600}
.actions{margin-left:auto;display:flex;gap:8px}
.btn{font:600 14px Inter,sans-serif;border-radius:10px;padding:9px 14px;border:1px solid var(--line);background:var(--panel2);color:var(--text);cursor:pointer;display:inline-flex;align-items:center;gap:8px}
.btn:hover{border-color:#39414d;text-decoration:none}
.btn.primary{background:var(--green);border-color:var(--green);color:#04140C}
main.wrap{padding-top:24px;padding-bottom:60px}
.meta{color:var(--muted);font-size:13px;margin-bottom:18px}
.alert{border:1px solid #4a3b12;background:#1d1708;color:#F5D98A;border-radius:12px;padding:12px 14px;margin-bottom:18px;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:12px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px}
.card .v{font:700 30px 'Space Grotesk',sans-serif;letter-spacing:-.03em;line-height:1.1}
.card .l{color:var(--muted);font-size:13px;margin-top:6px}
.card.hl{border-color:rgba(0,227,140,.45);background:linear-gradient(180deg,rgba(0,227,140,.08),var(--panel))}
.card.hl .v{color:var(--green)}
h2{font-size:20px;margin:34px 0 12px}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:14px;overflow:hidden}
th{font:600 12px Inter,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);text-align:left;padding:12px 14px;border-bottom:1px solid var(--line);background:var(--panel2)}
td{padding:12px 14px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:0}
td .sub{color:var(--muted);font-size:13px}
.badge{display:inline-flex;align-items:center;gap:6px;font:700 13px 'Space Grotesk',sans-serif;border-radius:999px;padding:3px 10px;border:1px solid}
.p-alta{color:var(--green);border-color:rgba(0,227,140,.5);background:rgba(0,227,140,.1)}
.p-media{color:var(--yellow);border-color:rgba(245,197,66,.5);background:rgba(245,197,66,.1)}
.p-baixa,.p-ignorar{color:#B4BAC3;border-color:#3a414c;background:#1b1f25}
.contact a{display:block;font-size:13px;word-break:break-all}
.badge small{font-size:11px;font-weight:600;opacity:.9}
.empty{border:1px dashed var(--line);border-radius:14px;padding:40px 20px;text-align:center;color:var(--muted)}
.empty .H{color:var(--text);font-size:20px;margin-bottom:6px}
footer{color:var(--muted);font-size:12px;padding:30px 0;border-top:1px solid var(--line)}
.login{min-height:100vh;display:grid;place-items:center;padding:20px}
.login form{width:100%;max-width:380px;background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:28px}
.login h1{font-size:24px;margin:14px 0 4px}
.login p{color:var(--muted);font-size:14px;margin-bottom:20px}
label{display:block;font-size:13px;color:var(--muted);margin:12px 0 6px}
input{width:100%;font:15px Inter,sans-serif;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:11px 12px}
input:focus{outline:2px solid var(--green);outline-offset:1px;border-color:transparent}
.login .btn{width:100%;justify-content:center;margin-top:20px;padding:12px}
.err{color:var(--red);font-size:14px;margin-top:12px}
@media (max-width:1000px){.grid{grid-template-columns:repeat(3,1fr)}}
@media (max-width:720px){
 .grid{grid-template-columns:repeat(2,1fr)}.card .v{font-size:26px}
 .actions{margin-left:0;width:100%}.actions .btn{flex:1;justify-content:center}
 table,thead,tbody,tr,td{display:block}thead{display:none}
 table{background:none;border:0}
 tr{background:var(--panel);border:1px solid var(--line);border-radius:14px;margin-bottom:10px;padding:6px 0}
 td{border:0;padding:6px 14px;display:grid;grid-template-columns:110px 1fr;gap:10px}
 td>*{justify-self:start;min-width:0}
 td:before{content:attr(data-l);color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em;padding-top:2px}
}`;

function page(title, body) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="same-origin">
<title>${esc(title)}</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png">
<link rel="stylesheet" href="/fonts/fonts.css">
<style>${CSS}</style></head><body>${body}</body></html>`;
}

module.exports = {
  COOKIE, SESSION_TTL_S, authConfig, apiConfig, hasSession, checkCredentials, signSession, sessionCookie,
  readForm, sameOrigin, send, redirect, page, esc, getMetrics, callHunter,
};
