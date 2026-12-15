#!/usr/bin/env node
// orbit-baby — Orbit's pocket-sized offspring.
// One zero-dependency Node server + one HTML page: a ReelStream-style glass pill
// docked at the bottom of the screen. Ask anything, optionally ground it in a
// live DuckDuckGo search (with [n] citations), multi-turn, streamed.
//
//   node server.mjs            # serve on 127.0.0.1:7474
//   curl -s localhost:7474/api/summon   # toggle the pill (bind this to a key)
//
// Env: ORBIT_BABY_PORT, ORBIT_BABY_BASE_URL (OpenAI-compatible, default Groq),
//      ORBIT_BABY_MODEL, ORBIT_BABY_API_KEY | GROQ_API_KEY | key file (see keyFile()).

import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, chmodSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ORBIT_BABY_PORT || 7474);
const HOST = '127.0.0.1';
const BASE_URL = (process.env.ORBIT_BABY_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
const MODEL = process.env.ORBIT_BABY_MODEL || 'qwen/qwen3.8-27b';
const PROFILE = join(homedir(), '.local/share/orbit-baby/profile');

// Window geometry (logical px). The pill window grows upward when an answer arrives.
const WIN_W = 680, PILL_H = 84, MAX_H = 600, MARGIN_BOTTOM = 24;

// ------------------------------------------------------------------ config
export function keyFile() {
  const candidates = [
    process.env.ORBIT_BABY_KEY_FILE,
    join(homedir(), '.config/orbit-baby/api_key'),
    join(homedir(), 'Projects/homelab/groq_api_key.txt'), // same lookup fastagent uses
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

function apiKey() {
  const env = (process.env.ORBIT_BABY_API_KEY || process.env.GROQ_API_KEY || '').trim();
  if (env) return env;
  const f = keyFile();
  return f ? readFileSync(f, 'utf8').trim().split(/\s+/)[0] : '';
}

// ------------------------------------------------------------------ web search (DuckDuckGo HTML, as in Orbit)
const ddgLinkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
const ddgSnippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/div>/gi;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' };
export function cleanHTML(s = '') {
  return s.replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
      if (ENTITIES[e.toLowerCase()]) return ENTITIES[e.toLowerCase()];
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
      return m;
    })
    .replace(/\s+/g, ' ').trim();
}

export function unwrapDDG(raw) {
  raw = cleanHTML(raw);
  if (raw.startsWith('//')) raw = 'https:' + raw;
  try {
    const u = new URL(raw);
    return u.searchParams.get('uddg') || raw;
  } catch { return raw; }
}

export function parseDDG(html, max = 5) {
  const links = [...html.matchAll(ddgLinkRe)];
  const snippets = [...html.matchAll(ddgSnippetRe)];
  const out = [];
  links.forEach((m, i) => {
    if (out.length >= max) return;
    const url = unwrapDDG(m[1]);
    const title = cleanHTML(m[2]);
    if (!url || !title || !/^https?:/.test(url) || /duckduckgo\.com\/y\.js/.test(url)) return;
    const s = snippets[i];
    let domain = '';
    try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch {}
    out.push({ title, url, domain, snippet: s ? cleanHTML((s[1] || '') + ' ' + (s[2] || '')) : '' });
  });
  return out;
}

// Provider order: SearXNG (self-hosted) → Brave → Tavily → DuckDuckGo HTML (zero-config default).
export function searchProvider(env = process.env) {
  if (env.ORBIT_BABY_SEARXNG_URL) return 'searxng';
  if (env.ORBIT_BABY_BRAVE_KEY) return 'brave';
  if (env.ORBIT_BABY_TAVILY_KEY) return 'tavily';
  return 'duckduckgo';
}

const domainOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const norm = (list, max = 5) => list.filter((r) => /^https?:/.test(r.url || '') && r.title)
  .slice(0, max).map((r) => ({ title: cleanHTML(r.title), url: r.url, domain: domainOf(r.url), snippet: cleanHTML(r.snippet || '') }));

async function webSearch(q, signal) {
  const p = searchProvider();
  if (p === 'searxng') {
    const u = new URL('/search', process.env.ORBIT_BABY_SEARXNG_URL);
    u.searchParams.set('q', q); u.searchParams.set('format', 'json');
    const r = await fetch(u, { signal }); if (!r.ok) throw new Error(`searxng HTTP ${r.status}`);
    return norm((await r.json()).results.map((x) => ({ title: x.title, url: x.url, snippet: x.content })));
  }
  if (p === 'brave') {
    const u = new URL('https://api.search.brave.com/res/v1/web/search'); u.searchParams.set('q', q); u.searchParams.set('count', '5');
    const r = await fetch(u, { signal, headers: { Accept: 'application/json', 'X-Subscription-Token': process.env.ORBIT_BABY_BRAVE_KEY } });
    if (!r.ok) throw new Error(`brave HTTP ${r.status}`);
    return norm(((await r.json()).web?.results || []).map((x) => ({ title: x.title, url: x.url, snippet: x.description })));
  }
  if (p === 'tavily') {
    const r = await fetch('https://api.tavily.com/search', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: process.env.ORBIT_BABY_TAVILY_KEY, query: q, max_results: 5 }) });
    if (!r.ok) throw new Error(`tavily HTTP ${r.status}`);
    return norm(((await r.json()).results || []).map((x) => ({ title: x.title, url: x.url, snippet: x.content })));
  }
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST', signal,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36',
    },
    body: new URLSearchParams({ q }),
  });
  if (!res.ok) throw new Error(`duckduckgo HTTP ${res.status}`);
  const html = await res.text();
  if (res.status === 202 || /anomaly/i.test(html) && !/result__a/.test(html))
    throw new Error('DuckDuckGo bot check — set ORBIT_BABY_SEARXNG_URL, ORBIT_BABY_BRAVE_KEY or ORBIT_BABY_TAVILY_KEY');
  return parseDDG(html);
}

// ------------------------------------------------------------------ <think> stripper (qwen-style reasoning leaks)
export function thinkStripper() {
  let buf = '', inThink = false;
  return (chunk, flush = false) => {
    buf += chunk; let out = '';
    for (;;) {
      if (inThink) {
        const end = buf.indexOf('</think>');
        if (end < 0) { buf = buf.slice(Math.max(0, buf.length - 8)); return out; }
        buf = buf.slice(end + 8); inThink = false;
      } else {
        const start = buf.indexOf('<think>');
        if (start >= 0) { out += buf.slice(0, start); buf = buf.slice(start + 7); inThink = true; continue; }
        // hold back a possible partial "<think" tag at the end
        const keep = flush ? 0 : (() => { for (let k = 6; k > 0; k--) if ('<think>'.startsWith(buf.slice(-k))) return k; return 0; })();
        out += buf.slice(0, buf.length - keep); buf = buf.slice(buf.length - keep);
        return out;
      }
    }
  };
}

// ------------------------------------------------------------------ ask (NDJSON stream)
const SYSTEM = `You are Orbit Baby, a tiny, fast desktop assistant living in a search pill.
Answer directly and concisely (a few sentences or a short list unless asked for more).
Use Markdown sparingly: **bold**, \`code\`, short lists, fenced code blocks for code.
If you are not sure of a fact (dates, numbers, recent events), say so plainly instead of guessing.`;
const NO_WEB = `\n\nThe user asked for a live web search but it returned nothing. Answer from memory only, say briefly that you could not check the web, and do not invent citations.`;

async function ask(req, res) {
  const body = JSON.parse(await readBody(req) || '{}');
  const q = String(body.q || '').trim().slice(0, 4000);
  const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  const send = (o) => res.write(JSON.stringify(o) + '\n');
  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());
  if (!q) { send({ type: 'error', message: 'empty question' }); return res.end(); }

  const key = apiKey();
  if (!key) {
    send({ type: 'error', message: 'No API key. Set ORBIT_BABY_API_KEY or put one in ~/.config/orbit-baby/api_key' });
    return res.end();
  }

  let system = SYSTEM;
  if (body.web) {
    send({ type: 'status', message: 'Searching the web…' });
    try {
      const sources = await webSearch(q, ctrl.signal);
      send({ type: 'sources', sources });
      if (sources.length) {
        system += `\n\nToday is ${new Date().toDateString()}. Ground your answer in these live web results and cite them inline as [1], [2]… Only cite numbers that exist.\n\n` +
          sources.map((s, i) => `[${i + 1}] ${s.title} (${s.domain})\n${s.snippet}`).join('\n\n');
      } else {
        send({ type: 'notice', message: 'No web results — answering from memory.' });
        system += NO_WEB;
      }
    } catch (e) {
      if (ctrl.signal.aborted) return res.end();
      send({ type: 'notice', message: `Web search unavailable: ${e.message}. Answering from memory.` });
      system += NO_WEB;
    }
  }

  const messages = [{ role: 'system', content: system }];
  for (const t of history) {
    if ((t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
      messages.push({ role: t.role, content: t.content.slice(0, 6000) });
  }
  messages.push({ role: 'user', content: q });

  const payload = { model: MODEL, messages, stream: true, temperature: 0.4, max_tokens: 1200 };
  if (/groq\.com/.test(BASE_URL) && /qwen/i.test(MODEL)) payload.reasoning_format = 'hidden';

  const t0 = Date.now();
  try {
    const r = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
    });
    if (!r.ok) {
      const txt = (await r.text()).slice(0, 300);
      send({ type: 'error', message: `Model HTTP ${r.status}: ${txt}` });
      return res.end();
    }
    const strip = thinkStripper();
    const dec = new TextDecoder();
    let sse = '', first = null;
    for await (const chunk of r.body) {
      sse += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = sse.indexOf('\n')) >= 0) {
        const line = sse.slice(0, nl).trim(); sse = sse.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let delta = '';
        try { delta = JSON.parse(data).choices?.[0]?.delta?.content || ''; } catch { continue; }
        const text = strip(delta);
        if (text) { first ??= Date.now() - t0; send({ type: 'delta', text }); }
      }
    }
    const tail = strip('', true);
    if (tail) send({ type: 'delta', text: tail });
    send({ type: 'done', model: MODEL, first_token_ms: first, total_ms: Date.now() - t0 });
  } catch (e) {
    if (!ctrl.signal.aborted) send({ type: 'error', message: e.message });
  }
  res.end();
}

// ------------------------------------------------------------------ Hyprland (direct socket, like fastctl)
function hyprSocket() {
  const base = join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, 'hypr');
  const sig = process.env.HYPRLAND_INSTANCE_SIGNATURE
    || (existsSync(base) ? readdirSync(base).sort()[0] : null);
  return sig ? join(base, sig, '.socket.sock') : null;
}

function hypr(cmd) {
  return new Promise((resolve, reject) => {
    const path = hyprSocket();
    if (!path) return reject(new Error('Hyprland socket not found'));
    const s = net.createConnection(path);
    let out = '';
    s.on('connect', () => s.write(cmd));
    s.on('data', (d) => { out += d; });
    s.on('end', () => resolve(out.trim()));
    s.on('error', reject);
    s.setTimeout(3000, () => { s.destroy(); reject(new Error('Hyprland socket timeout')); });
  });
}
const hyprJSON = async (what) => JSON.parse(await hypr(`j/${what}`));
async function lua(code) {
  const r = await hypr(`eval ${code}`);
  if (r.startsWith('error')) throw new Error(r);
  return r;
}

// Chromium derives the Wayland class from the --app URL host (port dropped) + profile name,
// e.g. "chrome-127.0.0.1__-Default"; --class is ignored on Wayland. Match that exactly.
const CLASS_RE = /^chrome-127\.0\.0\.1__-Default$/;
const pillWindow = async () => (await hyprJSON('clients')).find((c) => CLASS_RE.test(c.class));

async function geometry(h) {
  const mons = await hyprJSON('monitors');
  const m = mons.find((x) => x.focused) || mons[0];
  const scale = m.scale || 1;
  const mw = Math.round(m.width / scale), mh = Math.round(m.height / scale);
  const reserved = m.reserved || [0, 0, 0, 0]; // left, top, right, bottom
  return { x: m.x + Math.round((mw - WIN_W) / 2), y: m.y + mh - reserved[3] - h - MARGIN_BOTTOM, w: WIN_W, h };
}

async function registerRule() {
  const g = await geometry(PILL_H);
  await lua(`hl.window_rule({ name = "orbit-baby", match = { class = "${CLASS_RE.source.replace(/\\/g, '\\\\')}" }, float = true, pin = true, size = "${g.w} ${g.h}", move = "${g.x} ${g.y}" })`);
}

const forWindow = (w, body) =>
  `for _,w in ipairs(hl.get_windows({ class = "${w.class.replace(/"/g, '')}" })) do ${body} end`;

async function setHeight(h) {
  const w = await pillWindow();
  if (!w) return { ok: false, reason: 'no window' };
  h = Math.max(PILL_H, Math.min(MAX_H, Math.round(h)));
  const g = await geometry(h);
  await lua(forWindow(w, `hl.dispatch(hl.dsp.window.resize({ x = ${g.w}, y = ${g.h}, window = w })) hl.dispatch(hl.dsp.window.move({ x = ${g.x}, y = ${g.y}, window = w }))`));
  return { ok: true, ...g };
}

async function summon() {
  const w = await pillWindow();
  if (w) { // toggle off
    await lua(forWindow(w, 'hl.dispatch(hl.dsp.window.kill({ window = w }))'));
    return { action: 'hidden' };
  }
  await registerRule();
  mkdirSync(PROFILE, { recursive: true }); chmodSync(PROFILE, 0o700);
  const cmd = `chromium --user-data-dir=${PROFILE} --app=http://${HOST}:${PORT}/ --no-first-run --no-default-browser-check --disable-extensions`;
  await lua(`hl.dispatch(hl.dsp.exec_cmd("${cmd}"))`);
  return { action: 'shown' };
}

async function hide() {
  const w = await pillWindow();
  if (w) await lua(forWindow(w, 'hl.dispatch(hl.dsp.window.kill({ window = w }))'));
  return { action: 'hidden' };
}

// ------------------------------------------------------------------ http
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = ''; req.on('data', (d) => { b += d; if (b.length > 200_000) req.destroy(); });
    req.on('end', () => resolve(b)); req.on('error', reject);
  });
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/inter-latin.woff2': ['inter-latin.woff2', 'font/woff2'],
};

const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

export function createApp() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}`);
    // Local-only: refuse cross-site browser requests (DNS-rebinding / CSRF guard).
    const host = req.headers.host || '';
    if (!new RegExp(`^(127\\.0\\.0\\.1|localhost):${PORT}$`).test(host)) return json(res, 403, { error: 'bad host' });
    const origin = req.headers.origin;
    if (req.method === 'POST' && origin && !new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${PORT}$`).test(origin))
      return json(res, 403, { error: 'bad origin' });
    try {
      if (req.method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(readFileSync(join(HERE, 'web', file)));
      }
      if (url.pathname === '/api/health') return json(res, 200, { ok: true, model: MODEL, base: BASE_URL, key: Boolean(apiKey()) });
      if (url.pathname === '/api/ask' && req.method === 'POST') return await ask(req, res);
      if (url.pathname === '/api/summon') return json(res, 200, await summon());
      if (url.pathname === '/api/hide' && req.method === 'POST') return json(res, 200, await hide());
      if (url.pathname === '/api/size' && req.method === 'POST') {
        const { h } = JSON.parse(await readBody(req) || '{}');
        return json(res, 200, await setHeight(Number(h) || PILL_H));
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: e.message });
      else res.end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createApp().listen(PORT, HOST, () => console.log(`orbit-baby on http://${HOST}:${PORT}  model=${MODEL}`));
}
