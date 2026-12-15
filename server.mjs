#!/usr/bin/env node
// orbit-baby — Orbit's pocket-sized offspring.
// One zero-dependency Node server + one HTML page: a ReelStream-style glass pill
// that is always docked at the bottom of the screen, never steals focus, and when
// opened sees the window you were looking at. Ask anything; fast streamed answers.
//
//   node server.mjs            # serve on 127.0.0.1:7474
//   curl -s localhost:7474/api/toggle   # open/close the pill (bind this to a key)
//
// Env: ORBIT_BABY_PORT, ORBIT_BABY_BASE_URL (OpenAI-compatible, default Groq),
//      ORBIT_BABY_MODEL, ORBIT_BABY_API_KEY | GROQ_API_KEY | key file (see keyFile()).

import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, chmodSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { createBridge, runAgent, makeLLM } from './agent.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ORBIT_BABY_PORT || 7474);
const HOST = '127.0.0.1';
const BASE_URL = (process.env.ORBIT_BABY_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
const MODEL = process.env.ORBIT_BABY_MODEL || 'qwen/qwen3.8-27b';
// The agent ("do") can use its own provider. With ~/.config/orbit-baby/openrouter_key present it
// uses Meta Muse Ember on OpenRouter (free, tools + vision, far higher limits than Groq's free tier).
const OPENROUTER_KEY_FILE = join(homedir(), '.config/orbit-baby/openrouter_key');
const readKey = (f) => { try { return readFileSync(f, 'utf8').trim().split(/\s+/)[0]; } catch { return ''; } };
const useOpenRouter = () => !process.env.ORBIT_BABY_AGENT_BASE_URL && existsSync(OPENROUTER_KEY_FILE);
const agentConfig = () => useOpenRouter()
  ? { baseUrl: 'https://openrouter.ai/api/v1', model: process.env.ORBIT_BABY_AGENT_MODEL || 'meta/muse-ember-1.1:free', key: readKey(OPENROUTER_KEY_FILE) }
  : { baseUrl: (process.env.ORBIT_BABY_AGENT_BASE_URL || BASE_URL).replace(/\/$/, ''), model: process.env.ORBIT_BABY_AGENT_MODEL || MODEL,
      key: (process.env.ORBIT_BABY_AGENT_API_KEY || '').trim() || apiKey() };
const PROFILE = join(homedir(), '.local/share/orbit-baby/profile');

// Window geometry (logical px). The pill window grows upward when an answer arrives.
const WIN_W = 640, PILL_H = 64, MAX_H = 600, MARGIN_BOTTOM = 22;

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

// ------------------------------------------------------------------ router: answer, or act?
// One input box. Requests that start with an action verb go to fastagent; everything else is answered.
const REQUEST = /^(?:(?:hey|ok|okay|yo)[,\s]+)?(?:orbit[,:]?\s+)?((?:(?:can|could|would|will) you|please|pls|plz|go ahead and|i want you to|i need you to|help me)\s+)*/i;
const ACTION = new RegExp('^(?:' + [
  'open', 'close', 'play', 'pause', 'resume', 'stop', 'skip', 'replay', 'mute', 'unmute', 'launch', 'start', 'quit', 'exit',
  'search(?: for)?', 'google', 'look up', 'go to', 'go back', 'navigate', 'visit', 'type', 'click', 'press', 'scroll',
  'turn (?:up|down|on|off)', 'volume', 'switch to', 'focus', 'move', 'resize', 'maximi[sz]e', 'minimi[sz]e',
  'full ?screen', 'make (?:it|this|that|the \\w+) (?:full ?screen|bigger|smaller|louder|quieter)', 'put (?:on|it)',
  'screenshot', 'take a screenshot', 'refresh', 'reload', 'download', 'bookmark', 'copy', 'paste',
  'watch', 'listen to', 'queue', 'next', 'previous',
].join('|') + ')\\b', 'i');

export function route(text) {
  const q = String(text).trim();
  const m = q.match(REQUEST);
  const asked = Boolean(m && m[1]);                 // "can you …", "please …"
  const rest = q.slice(m ? m[0].length : 0);
  if (ACTION.test(rest)) return 'do';
  if (!asked && /\?\s*$/.test(q)) return 'ask';
  return 'ask';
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
  if (body.route !== false && route(q) === 'do') {
    send({ type: 'handoff', goal: q });
    res.end();
    runTask(q).catch((e) => console.error('task failed to start:', e.message));
    return;
  }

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
  const cap = body.see ? state.capture : null;
  if (cap) {
    messages[0].content += `\n\nThe attached image is a screenshot of the window the user was just looking at: "${cap.title}" (app: ${cap.class}). ` +
      `Use it whenever the question could be about what is on screen ("this", "here", "what am I looking at", errors, code, pages). ` +
      `Read text from it carefully; if something is unreadable, say so.`;
    messages.push({ role: 'user', content: [
      { type: 'text', text: q },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${cap.jpeg.toString('base64')}` } },
    ] });
    send({ type: 'status', message: 'Looking at your screen…' });
  } else {
    messages.push({ role: 'user', content: q });
  }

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

// ------------------------------------------------------------------ peek (the companion's curiosity)
// A small crop around the pointer → one short remark. Only sent when the user has turned
// curiosity on (right-click the companion), and only after the pointer has rested on something.
export const PEEK_SYSTEM = `You are Orbi, a tiny cheerful anime companion who floats next to the user's mouse pointer.
The image is a small crop of their screen around the pointer (the pointer is at the given spot; a little chibi character may be visible at the edge: that is you, ignore it).
Say ONE short, warm, playful remark about the thing being pointed at, at most 12 words, like a friend glancing over. Be specific to what you see.
Never read out passwords, codes, keys, addresses or other personal details. No markdown, no quotes, at most one kaomoji.`;

export function peekMessages(image, pointer) {
  const where = Array.isArray(pointer) ? ` The pointer is at x=${Math.round(pointer[0])}, y=${Math.round(pointer[1])} in the image.` : '';
  return [
    { role: 'system', content: PEEK_SYSTEM },
    { role: 'user', content: [
      { type: 'text', text: `What am I pointing at?${where}` },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image}` } },
    ] },
  ];
}

export function cleanRemark(text) {
  return String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').replace(/[*_`#>"“”]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 140);
}

async function peek(req, res) {
  const { image, pointer } = JSON.parse(await readBody(req) || '{}');
  if (typeof image !== 'string' || !image || image.length > 2_000_000 || !/^[A-Za-z0-9+/=]+$/.test(image))
    return json(res, 400, { error: 'bad image' });
  const key = apiKey();
  if (!key) return json(res, 200, { text: '' });
  const payload = { model: MODEL, messages: peekMessages(image, pointer), temperature: 0.8, max_tokens: 400 };
  if (/groq\.com/.test(BASE_URL) && /qwen/i.test(MODEL)) payload.reasoning_format = 'hidden';
  const r = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(payload),
  });
  if (!r.ok) return json(res, 200, { text: '', error: `Model HTTP ${r.status}` });
  const out = await r.json();
  return json(res, 200, { text: cleanRemark(out.choices?.[0]?.message?.content) });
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
const PARK = 'special:orbit-baby';   // hidden workspace where the panel waits while closed
const LAYER_SHELL_LIB = ['/usr/lib/libgtk4-layer-shell.so', '/usr/lib64/libgtk4-layer-shell.so'].find((p) => existsSync(p));
const CAPTURE_MAX_W = 1280;

// "Do" tasks are handed to the fastagent harness (planner + validated, focus-guarded executor).
const CDP_BASE = process.env.ORBIT_BABY_CDP_BASE || 'http://127.0.0.1:9222';

// mode: 'idle' = small dimmed pill that never takes focus; 'open' = expanded, focused, sees your window.
export const state = { mode: 'idle', prev: null, capture: null, task: null, proc: null };
const listeners = new Set();
function broadcast() {
  const msg = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const r of listeners) r.write(msg);
}
function publicState() {
  const c = state.capture;
  const t = state.task;
  return { mode: state.mode, capture: c ? { title: c.title, class: c.class, at: c.at, w: c.w, h: c.h } : null,
           task: t ? { goal: t.goal, waiting: t.waiting || 0, status: t.status, steps: t.steps.map(({ result, ...x }) => x), error: t.error, summary: t.summary, total_s: t.total_s, log: t.log.slice(-40) } : null };
}

export const luaStr = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\x00-\x1f]/g, ' ') + '"';
const pillWindow = async () => (await hyprJSON('clients')).find((c) => CLASS_RE.test(c.class));
const forPill = (body) => `for _,w in ipairs(hl.get_windows({ class = ${luaStr('chrome-127.0.0.1__-Default')} })) do ${body} end`;

async function geometry(w, h) {
  const mons = await hyprJSON('monitors');
  const m = mons.find((x) => x.focused) || mons[0];
  const scale = m.scale || 1;
  const mw = Math.round(m.width / scale), mh = Math.round(m.height / scale);
  const reserved = m.reserved || [0, 0, 0, 0]; // left, top, right, bottom
  return { x: m.x + Math.round((mw - w) / 2), y: m.y + mh - reserved[3] - h - MARGIN_BOTTOM, w, h };
}

async function place(w, h) {
  const g = await geometry(w, h);
  // capsule while short (radius = half height), soft rounded panel once it grows
  const r = h <= 64 ? Math.floor(h / 2) : 24;
  await lua(forPill(`hl.dispatch(hl.dsp.window.resize({ x = ${g.w}, y = ${g.h}, window = w })) hl.dispatch(hl.dsp.window.move({ x = ${g.x}, y = ${g.y}, window = w })) hl.dispatch(hl.dsp.window.set_prop({ prop = "rounding", value = "${r}", window = w }))`));
  return g;
}
// Older runtime rules (from earlier builds, alive until Hyprland reloads) may have pinned the
// window or set no_focus; pinned windows can't change workspace, so clear both explicitly.
const unstick = () => lua(forPill('hl.dispatch(hl.dsp.window.pin({ action = "disable", window = w })) hl.dispatch(hl.dsp.window.set_prop({ prop = "no_focus", value = "0", window = w }))'));
const park = () => lua(forPill(`hl.dispatch(hl.dsp.window.move({ workspace = ${luaStr(PARK)}, follow = false, window = w }))`));
async function unpark() {
  const m = (await hyprJSON('monitors')).find((x) => x.focused);
  await lua(forPill(`hl.dispatch(hl.dsp.window.move({ workspace = ${m.activeWorkspace.id}, follow = false, window = w }))`));
}
const refocusPrev = () => {
  const p = state.prev;
  return p ? lua(`for _,w in ipairs(hl.get_windows({ class = ${luaStr(p.class)}, title = ${luaStr(p.title)} })) do hl.dispatch(hl.dsp.focus({ window = w })) end`).catch(() => {}) : null;
};

// The orb itself is a layer-shell surface: clickable, never takes keyboard focus. Two skins:
// companion.py (default: Orbi, a little anime companion who follows the pointer and stays out of
// your way) or orb.py (ORBIT_BABY_SKIN=orb: the docked orb).
const SKIN = process.env.ORBIT_BABY_SKIN === 'orb' ? 'orb.py' : 'companion.py';
let orbProc = null;
function ensureOrb() {
  if (orbProc && orbProc.exitCode === null) return;
  orbProc = spawn('python3', ['-I', join(HERE, SKIN)], {
    env: { ...process.env, ORBIT_BABY_PORT: String(PORT), ...(LAYER_SHELL_LIB ? { LD_PRELOAD: LAYER_SHELL_LIB } : {}) },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  orbProc.on('exit', (code) => { console.error(`${SKIN} exited (${code})`); });
}
process.on('exit', () => { try { orbProc?.kill(); } catch {} });
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));

// The typing panel is a Chromium app window that waits, parked, on a hidden workspace.
async function ensureWindow() {
  ensureOrb();
  if (await pillWindow()) return;
  const g = await geometry(WIN_W, PILL_H);
  await lua(`hl.window_rule({ name = "orbit-baby", match = { class = ${luaStr(CLASS_RE.source)} }, float = true, pin = false, no_focus = false, no_initial_focus = true, no_shadow = true, border_size = 0, rounding = 32, size = "${g.w} ${g.h}", move = "${g.x} ${g.y}", workspace = ${luaStr(PARK + ' silent')} })`);
  mkdirSync(PROFILE, { recursive: true }); chmodSync(PROFILE, 0o700);
  const cmd = `chromium --user-data-dir=${PROFILE} --app=http://${HOST}:${PORT}/ --no-first-run --no-default-browser-check --disable-extensions`;
  await lua(`hl.dispatch(hl.dsp.exec_cmd(${luaStr(cmd)}))`);
  // The rule opens it parked; still verify, since a move sent before the window maps is lost.
  for (let i = 0; i < 80; i++) {
    const w = await pillWindow();
    if (w && w.workspace?.name === PARK) break;
    if (w) { if (w.pinned) await unstick(); await park(); }
    await new Promise((r) => setTimeout(r, 100));
  }
  state.mode = 'idle';
}

// The window you were looking at: most recently focused visible window that is not the pill.
export function pickTarget(clients, monitors) {
  const visible = new Set(monitors.map((m) => m.activeWorkspace?.id));
  return clients
    .filter((c) => !CLASS_RE.test(c.class) && c.mapped !== false && !c.hidden && visible.has(c.workspace?.id))
    .sort((a, b) => (a.focusHistoryID ?? 99) - (b.focusHistoryID ?? 99))[0] || null;
}

function grimJPEG(x, y, w, h) {
  const scale = Math.min(1, CAPTURE_MAX_W / w);
  return new Promise((resolve, reject) => {
    execFile('grim', ['-g', `${x},${y} ${w}x${h}`, '-s', scale.toFixed(3), '-t', 'jpeg', '-q', '72', '-'],
      { encoding: 'buffer', maxBuffer: 16 << 20, timeout: 4000 },
      (err, out) => (err ? reject(err) : resolve(out)));
  });
}

async function captureTarget() {
  const [clients, monitors] = await Promise.all([hyprJSON('clients'), hyprJSON('monitors')]);
  const t = pickTarget(clients, monitors);
  state.prev = t ? { class: t.class, title: t.title } : null;
  state.capture = null;
  if (!t) return;
  try {
    const [x, y] = t.at, [w, h] = t.size;
    state.capture = { jpeg: await grimJPEG(x, y, w, h), title: t.title, class: t.class, at: Date.now(), w, h };
  } catch (e) { console.error('capture failed:', e.message); }
}

async function open() {
  await ensureWindow();
  if (state.mode !== 'open') {
    await captureTarget();          // look first, while your window is still the one in focus
    state.mode = 'open';
    broadcast();
    await unpark();
    await place(WIN_W, PILL_H);
  }
  // Focus can be lost if sent while the window is still arriving from the parked workspace: confirm.
  for (let i = 0; i < 10; i++) {
    await lua(forPill('hl.dispatch(hl.dsp.focus({ window = w }))'));
    const a = await hyprJSON('activewindow').catch(() => ({}));
    if (CLASS_RE.test(a.class || '')) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  return publicState();
}

async function close(reason) {
  const pw = await pillWindow(); if (pw?.pinned) await unstick();
  if (state.mode === 'idle' || state.mode === 'working') return publicState();
  state.mode = 'idle';
  broadcast();
  await park();
  if (reason !== 'blur') await refocusPrev();   // clicked away: leave focus where the user put it
  return publicState();
}

async function toggle() {
  await ensureWindow();
  if (state.mode === 'working') return publicState();
  return state.mode === 'open' ? close() : open();
}

// ---- Do: run a goal through fastagent, pill shrinks to a status bar while it works ----
const human = (d) => d.replace(/^browser_/, '').replace(/^atspi_/, '').replace(/^vk_/, '').replace(/_/g, ' ');

export function parseFastagentLine(line, task) {
  let m;
  if ((m = line.match(/^\[fastagent[\w-]*\] \[(\d+)\] (\S+) ok \(([\d.]+)s\)/))) {
    task.steps.push({ i: Number(m[1]) + 1, do: m[2], label: human(m[2]), s: Number(m[3]) });
    task.status = 'running';
  } else if (/^RUN PASS/.test(line)) task.status = 'done';
  else if ((m = line.match(/^(?:STREAM RUN FAILED|RUN FAILED):\s*(.*)$/))) { task.status = 'failed'; task.error = m[1].slice(0, 300); }
  else if ((m = line.match(/total_s=([\d.]+)/))) task.total_s = Number(m[1]);
  else if ((m = line.match(/^(\w*Error|AssertionError): (.*)$/))) { task.error ??= `${m[1]}: ${m[2]}`.slice(0, 300); }
  else if (/\] FAILED/.test(line)) task.status = 'failing';
}

const bridge = createBridge({ ORBIT_BABY_CDP_BASE: CDP_BASE });
process.on('exit', () => bridge.close());

async function runTask(goal) {
  if (state.proc) throw new Error('a task is already running');
  const t0 = Date.now();
  const ctrl = new AbortController();
  state.proc = ctrl;
  state.task = { goal, status: 'planning', steps: [], log: [], error: null, summary: null, total_s: null };
  // Get out of the way: status capsule, hand focus back to the window you were on.
  state.mode = 'working'; broadcast();
  await park();
  await refocusPrev();

  const t = state.task;
  const onStep = (st) => {
    const prev = t.steps.findIndex((x) => x.i === st.i);
    if (prev >= 0) t.steps[prev] = st; else t.steps.push(st);
    t.status = 'running';
    if (!st.running) t.log.push(`${st.ok ? '✓' : '✗'} ${st.label}  [${st.tool}${st.ms != null ? ` ${st.ms}ms` : ''}]${st.result ? `\n    ${st.result.replace(/\n/g, '\n    ')}` : ''}`);
    broadcast();
  };
  let out;
  try {
    out = await runAgent({ goal, bridge, llm: makeLLM({ ...agentConfig(), onWait: (sec) => { t.waiting = sec ? Math.round(sec) : 0; broadcast(); } }), capture: state.capture, signal: ctrl.signal, onStep });
  } catch (e) {
    out = ctrl.signal.aborted ? { status: 'stopped', error: 'Stopped.' } : { status: 'failed', error: e.message };
  }
  state.proc = null;
  Object.assign(t, out);
  t.total_s = Math.round((Date.now() - t0) / 100) / 10;
  broadcast();
  if (t.status === 'done') setTimeout(() => { if (state.mode === 'working' && !state.proc) finishTask(); }, 5000);
  return publicState();
}

async function stopTask() {
  if (state.proc) { state.proc.abort(); return publicState(); }
  return finishTask();
}

// Leave the status bar: back to idle (or open with the log if the user clicked a failure).
async function finishTask(show = false) {
  if (state.proc) return publicState();
  if (show) { state.mode = 'idle'; return open(); }
  state.mode = 'idle'; broadcast();
  return publicState();
}

async function setHeight(h) {
  if (state.mode !== 'open') return { ok: false, reason: 'idle' };
  h = Math.max(PILL_H, Math.min(MAX_H, Math.round(h)));
  return { ok: true, ...(await place(WIN_W, h)) };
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
      if (url.pathname === '/api/health') { const a = agentConfig(); return json(res, 200, { ok: true, model: MODEL, base: BASE_URL, key: Boolean(apiKey()), agent: { model: a.model, base: a.baseUrl, key: Boolean(a.key) } }); }
      if (url.pathname === '/api/ask' && req.method === 'POST') return await ask(req, res);
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(publicState())}\n\n`);
        listeners.add(res); req.on('close', () => listeners.delete(res));
        return;
      }
      if (url.pathname === '/api/capture.jpg') {
        if (!state.capture) return json(res, 404, { error: 'no capture' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(state.capture.jpeg);
      }
      if (url.pathname === '/api/start') { await ensureWindow(); return json(res, 200, publicState()); }
      if (url.pathname === '/api/toggle' || url.pathname === '/api/summon') return json(res, 200, await toggle());
      if (url.pathname === '/api/open' && req.method === 'POST') {
        if (state.mode === 'working') return json(res, 200, await (state.proc ? stopTask() : finishTask(state.task?.status !== 'done')));
        return json(res, 200, await open());
      }
      if (url.pathname === '/api/do' && req.method === 'POST') {
        const { goal } = JSON.parse(await readBody(req) || '{}');
        if (!String(goal || '').trim()) return json(res, 400, { error: 'empty goal' });
        runTask(String(goal).trim().slice(0, 1000)).catch((e) => console.error('task:', e.message));
        return json(res, 200, { started: true });
      }
      if (url.pathname === '/api/stop' && req.method === 'POST') return json(res, 200, await stopTask());
      if (url.pathname === '/api/peek' && req.method === 'POST') return await peek(req, res);
      if ((url.pathname === '/api/close' || url.pathname === '/api/hide') && req.method === 'POST') {
        const { reason } = JSON.parse(await readBody(req) || '{}');
        return json(res, 200, await close(reason));
      }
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
