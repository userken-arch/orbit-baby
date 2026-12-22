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
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { createBridge, runAgent, makeLLM, perceiveMode } from './agent.mjs';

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
const ownAgent = () => ({ baseUrl: (process.env.ORBIT_BABY_AGENT_BASE_URL || BASE_URL).replace(/\/$/, ''), model: process.env.ORBIT_BABY_AGENT_MODEL || MODEL,
  key: (process.env.ORBIT_BABY_AGENT_API_KEY || '').trim() || apiKey() });
// Ember's free tier ended (OpenRouter now answers 404 for the :free slug, and the paid one needs
// credits): if OpenRouter refuses, the agent falls back to the Groq model instead of failing.
const agentConfig = () => useOpenRouter()
  ? { baseUrl: 'https://openrouter.ai/api/v1', model: process.env.ORBIT_BABY_AGENT_MODEL || 'meta/muse-ember-1.1:free', key: readKey(OPENROUTER_KEY_FILE),
      fallback: { baseUrl: BASE_URL, model: MODEL, key: apiKey() } }
  : ownAgent();
// ORBIT_BABY_PERCEIVE=clip asks for video clips of each action; it stays text until clips can be
// recorded and the agent model takes video (see perceiveMode in agent.mjs).
const perception = () => {
  const a = agentConfig();
  const p = perceiveMode(process.env.ORBIT_BABY_PERCEIVE, { modelTakesVideo: /openrouter\.ai/.test(a.baseUrl) && /muse-ember/.test(a.model), canRecord: false });
  if (p.why) console.error(`perceive: clip asked for, using text (${p.why})`);
  return p;
};
// How long a "may I?" waits for an answer before it counts as no.
const CONFIRM_MS = Number(process.env.ORBIT_BABY_CONFIRM_S || 60) * 1000;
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

// Wikipedia's official search API: keyless, never bot-checks. The fallback when the main provider fails.
const UA = 'orbit-baby/0.1 (desktop assistant)';
export const wikiURL = (title) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
async function wikiSearch(q, signal) {
  const u = new URL('https://en.wikipedia.org/w/api.php');
  for (const [k, v] of Object.entries({ action: 'query', list: 'search', srsearch: q, srlimit: '3', format: 'json', utf8: '1' })) u.searchParams.set(k, v);
  const r = await fetch(u, { signal, headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`wikipedia HTTP ${r.status}`);
  const hits = norm(onTopic(((await r.json()).query?.search || []), q).map((x) => ({ title: x.title, url: wikiURL(x.title), snippet: x.snippet })));
  // Full-text search ranks pages that mention every word ("Shenseea current life" → other artists):
  // retry with just the name the query leads with.
  const name = entityOf(q);
  return hits.length || !name || name === q ? hits : wikiSearch(name, signal);
}
// The leading proper name of a planned query: "Shenseea current life 2026" → "Shenseea".
export function entityOf(q) {
  const m = String(q).trim().replace(/^(?:(?:who|what|when|where|why|how|is|are|was|the|a|an|latest|recent|news|about)\b'?s?\s+)+/i, '').match(/^(?:\p{Lu}[\p{L}\p{N}.'&-]*)(?:\s+(?:\p{Lu}[\p{L}\p{N}.'&-]*|of|the|de|da|van|von))*/u);
  return m ? m[0].replace(/\s+(?:of|the|de|da|van|von)$/, '') : '';
}
// Wikipedia full-text search matches any page that merely mentions a word: keep only articles whose
// title shares a distinctive word (4+ letters) with the query.
export function onTopic(results, q) {
  const words = new Set(String(q).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []);
  return results.filter((x) => (String(x.title).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).some((w) => words.has(w)));
}

// News: Google News' public RSS (keyless, current to the hour). Wikipedia can't answer "what's
// in the news", and DuckDuckGo bot-checks this machine. Generic asks ("world headlines", "news
// today") get the top-stories feed; anything with a topic left gets a news search of the last week.
const NEWS_RE = /\b(?:news|headlines?|breaking|latest|today'?s|this week|current events|happening|top stories)\b/i;
const NEWS_FILLER = /\b(?:world|global|international|news|headlines?|breaking|latest|top|today'?s?|current|events?|stories|this|week|what'?s|whats|happening|right|now|the|in|on|of|and|for|me|some|any|give|show|tell|up|yes|yeah|yep|ok|okay|sure|please|pls|just|all|about|get|whats?)\b/gi;
// Dates the planner adds ("December 15 2026", "Tuesday") don't make a headlines ask a topic.
const DATE_WORDS = /\b(?:\d{1,4}(?:st|nd|rd|th)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|yesterday|morning|evening)\b/gi;
export const newsy = (q) => NEWS_RE.test(String(q));
const NEWS_EDITION = (process.env.ORBIT_BABY_NEWS_EDITION || 'US:en').split(':');   // e.g. KE:en, GB:en
export function newsURL(q, recent = true) {
  const [gl, lang] = NEWS_EDITION, tail = `hl=${lang}-${gl}&gl=${gl}&ceid=${gl}:${lang}`;
  const topic = String(q).replace(NEWS_FILLER, ' ').replace(DATE_WORDS, ' ').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
  if (!topic) return /\b(?:world|global|international)\b/i.test(q)
    ? `https://news.google.com/rss/headlines/section/topic/WORLD?${tail}` : `https://news.google.com/rss?${tail}`;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(recent ? `${q} when:7d` : String(q))}&${tail}`;
}
export function parseNewsRSS(xml, max = 8) {
  const out = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const tag = (t) => (m[1].match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || '';
    const source = cleanHTML(tag('source')), when = tag('pubDate'), url = tag('link').trim();
    let title = cleanHTML(tag('title'));
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    if (!/^https?:/.test(url) || !title) continue;
    out.push({ title, url, domain: source || 'news', snippet: [source, when && new Date(when).toUTCString().slice(0, 22)].filter(Boolean).join(' · '), news: true });
    if (out.length >= max) break;
  }
  return out;
}
// Past week first; a quiet week (or a person rather than a story) falls back to any date.
async function newsSearch(q, signal, recent = true) {
  const r = await fetch(newsURL(q, recent), { signal, headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`google news HTTP ${r.status}`);
  const out = parseNewsRSS(await r.text());
  return out.length || !recent || !newsURL(q).includes('/search?') ? out : newsSearch(q, signal, false);
}

async function searchAny(q, signal) {
  if (newsy(q)) {
    try { const r = await newsSearch(q, signal); if (r.length) return r; }
    catch (e) { if (signal?.aborted) throw e; }
  }
  try {
    const r = await webSearch(q, signal);
    if (r.length) return r;
  } catch (e) { if (signal?.aborted) throw e; }
  // No web search engine here: Wikipedia for background, news for anything current about the person or topic.
  const [wiki, news] = await Promise.allSettled([wikiSearch(q, signal), newsy(q) ? [] : newsSearch(q, signal, false)]);
  if (signal?.aborted) throw new Error('aborted');
  return mergeResults([wiki.value || [], (news.value || []).slice(0, 4)], 6);
}

// ------------------------------------------------------------------ research
// "who is this guy?", "research looze canone": plan real search queries (names resolved from the
// screenshot and the conversation, typos fixed), search them in parallel, read the best pages,
// then answer from them with [n] citations.
const RESEARCH = /^(?:(?:hey|ok|okay)[,\s]+)?(?:(?:can|could|would) you\s+|please\s+)*(?:do (?:some |a )?)?(?:research|find out|look into|dig into|investigate|background on|tell me (?:more )?about|(?:what|who) (?:is|are|was|were)\b(?! \d)|who'?s|what'?s (?:the )?(?:latest|news)|any news|learn about|more (?:info|information|about))\b/i;
export function wantsResearch(q) { return RESEARCH.test(String(q).trim()); }

export const PLAN_SYSTEM = `You plan web research for a desktop assistant. Given the user's question, the recent conversation and (if attached) a screenshot of their screen, write 1 to 3 short web search queries that together would answer it.
- Replace "this", "he", "she", "this guy", "that song" with the real names visible on screen or in the conversation.
- Fix misspellings using names on screen (e.g. "looze canone" when the screen shows "Looze Cannon" → "Looze Cannon").
- Vary the queries: the entity itself, plus what the user wants to know (who they are, background, latest news).
- If a web search cannot help (maths, rewriting text, a question only about what is on screen), return no queries.
Reply with only JSON: {"queries": ["…"]}`;

export function parseQueries(text) {
  const m = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const qs = JSON.parse(m[0]).queries;
    if (!Array.isArray(qs)) return null;
    const seen = new Set();
    return qs.map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 120))
      .filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).slice(0, 3);
  } catch { return null; }
}

export async function planQueries(q, history, cap, key, signal) {
  const user = [{ type: 'text', text: `Question: ${q}` }];
  if (cap) user.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${cap.jpeg.toString('base64')}` } });
  const convo = history.filter((t) => typeof t.content === 'string').slice(-4)
    .map((t) => `${t.role}: ${t.content.slice(0, 500)}`).join('\n');
  const sys = PLAN_SYSTEM + `\n\nToday is ${new Date().toDateString()}. Never put an older year in a query about someone's current or latest news.` + (cap ? `\n\nThe screenshot is of "${cap.title}" (app: ${cap.class}).` : '') + (convo ? `\n\nRecent conversation:\n${convo}` : '');
  const payload = { model: MODEL, temperature: 0, max_tokens: 300, messages: [{ role: 'system', content: sys }, { role: 'user', content: cap ? user : user[0].text }] };
  if (/groq\.com/.test(BASE_URL) && /qwen/i.test(MODEL)) payload.reasoning_format = 'hidden';
  const r = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`planner HTTP ${r.status}`);
  return parseQueries((await r.json()).choices?.[0]?.message?.content);
}

// Merge several result lists round-robin (each query's best hit first), one entry per URL.
export function mergeResults(lists, max = 8) {
  const out = [], seen = new Set();
  for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++)
    for (const l of lists) {
      const r = l[i];
      if (!r) continue;
      const k = r.url.replace(/[#?].*$/, '').replace(/\/$/, '');
      if (!seen.has(k)) { seen.add(k); out.push(r); }
      if (out.length >= max) break;
    }
  return out;
}

// Only public http(s) pages are fetched: never this machine or the LAN.
export function fetchable(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.') && !h.includes(':')) return false;
    if (/^(?:127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    if (h.includes(':') && /^(?:::1?$|f[cd]|fe80)/.test(h)) return false;
    // JavaScript-only pages yield nothing readable
    if (/(?:^|\.)(?:youtube\.com|youtu\.be|instagram\.com|tiktok\.com|x\.com|twitter\.com|facebook\.com|open\.spotify\.com)$/.test(h)) return false;
    return true;
  } catch { return false; }
}

// Readable text of a page: main/article if present, without scripts, menus and footers.
export function pageText(html) {
  html = String(html).replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = html.match(/<(article|main)\b[\s\S]*<\/\1>/i);
  if (main && main[0].length > 500) html = main[0];
  return html.replace(/<\/?(?:p|div|br|li|tr|h[1-6]|section|blockquote|dd|dt)\b[^>]*>/gi, '\n')
    .split('\n').map((l) => cleanHTML(l)).filter((l) => l.length > 2).join('\n');
}

// The paragraphs that best match the query words, in page order, within a character budget.
export function excerpt(text, query, budget = 1600) {
  const words = [...new Set(String(query).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
  const paras = String(text).split('\n').filter((p) => p.length >= 40);
  const scored = paras.map((p, i) => {
    const low = p.toLowerCase();
    return { p, i, s: words.reduce((n, w) => n + (low.includes(w) ? 1 : 0), 0) + (i < 3 ? 0.5 : 0) };
  }).sort((a, b) => b.s - a.s || a.i - b.i);
  const keep = []; let used = 0;
  for (const x of scored) {
    if (used >= budget) break;
    if (keep.length && x.p.length > budget - used && budget - used < 200) continue;   // no useless scraps
    const p = x.p.length > budget - used ? x.p.slice(0, budget - used) + '…' : x.p;
    keep.push({ ...x, p }); used += p.length;
  }
  return keep.sort((a, b) => a.i - b.i).map((x) => x.p).join('\n');
}

async function readPage(url, signal, ms = 5000) {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop);
  const timer = setTimeout(stop, ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': UA, Accept: 'text/html' } });
    if (!r.ok || !fetchable(r.url || url) || !/html/i.test(r.headers.get('content-type') || '')) return '';
    let html = '';
    const dec = new TextDecoder();
    for await (const chunk of r.body) { html += dec.decode(chunk, { stream: true }); if (html.length > 1_500_000) break; }
    return pageText(html);
  } catch { return ''; } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

export async function research(q, queries, signal, send) {
  send({ type: 'notice', message: `Searching: ${queries.map((x) => `“${x}”`).join(', ')}` });
  const lists = (await Promise.allSettled(queries.map((x) => searchAny(x, signal))))
    .map((r) => (r.status === 'fulfilled' ? r.value : []));
  if (signal.aborted) return [];
  const sources = mergeResults(lists, 8);
  send({ type: 'sources', sources });
  const toRead = sources.filter((s) => !s.news && fetchable(s.url)).slice(0, 3);   // news links are Google redirects
  if (toRead.length) send({ type: 'notice', message: `Reading ${toRead.map((s) => s.domain).join(', ')}…` });
  const words = [q, ...queries].join(' ');
  await Promise.all(toRead.map(async (s) => { s.excerpt = excerpt(await readPage(s.url, signal), words, 1600); }));
  return sources;
}

export function sourcesPrompt(sources) {
  return sources.map((s, i) => `[${i + 1}] ${s.title} (${s.domain})\n${s.snippet}` + (s.excerpt ? `\nFrom the page:\n${s.excerpt}` : '')).join('\n\n');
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
// Longest answer asked for. Groq's on-demand tier caps output tokens per minute (1000 for this model
// now); a request above the cap is refused outright, so stay under it and shrink if told a lower one.
const MAX_ANSWER_TOKENS = Number(process.env.ORBIT_BABY_MAX_TOKENS || 950);
export function tokenCap(txt) {
  if (!/too large|reduce max_tokens|output tokens per minute/i.test(txt)) return 0;
  const m = String(txt).match(/Limit:?\s*(\d+)/i);
  return m ? Math.max(200, Math.floor(Number(m[1]) * 0.9)) : 0;
}
// A provider error, readable and without account ids.
// "this", "here", "my screen", "he/she": the question is about what's on screen.
export const aboutScreen = (q) => /\b(?:this|that|these|those|here|screen|window|page|tab|looking at|see|showing|he|she|him|her|they|them|it)\b/i.test(String(q));
// "it", "them", "that one", "more": leans on the conversation, so planning is needed to name it.
export const refersBack = (q) => /\b(?:it|its|that|this|those|these|they|them|he|she|him|her|more|again|same)\b/i.test(String(q));

export function modelError(status, txt, retryAfter) {
  let msg = String(txt);
  try { msg = JSON.parse(txt).error?.message || msg; } catch {}
  msg = msg.replace(/\b(?:org|organization|user|project)[_ ][\w-]{6,}\b/gi, '').replace(/ in organization `[^`]*`/i, '').replace(/\s+/g, ' ').trim();
  if (status === 429) return /per day|TPD|RPD/i.test(msg)
    ? `Groq's free tier is used up for today (${(msg.match(/Limit:?\s*(\d+)/i) || [])[1] || 'its'} requests a day on this key). It resets in about ${(msg.match(/try again in ((?:\d+h)?(?:\d+m)?[\d.]+s)/i) || [])[1]?.replace(/\.\d+s$/, 's') || 'a day'}.`
    : `Groq's free tier allows only so much per minute and this question went over it. Try again in ${Number(retryAfter) > 0 ? `${Math.ceil(Number(retryAfter))} s` : 'a minute'}.`;
  return `The model refused (HTTP ${status}): ${msg.slice(0, 200)}`;
}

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
  if (body.see && await recapture()) send({ type: 'capture', at: state.capture.at, title: state.capture.title });
  if (body.route !== false && route(q) === 'do') {
    send({ type: 'handoff', goal: q });
    res.end();
    runTask(q, convoFor(body.recent, shortLink)).catch((e) => console.error('task failed to start:', e.message));
    return;
  }

  const key = apiKey();
  if (!key) {
    send({ type: 'error', message: 'No API key. Set ORBIT_BABY_API_KEY or put one in ~/.config/orbit-baby/api_key' });
    return res.end();
  }

  let system = SYSTEM;
  const researching = wantsResearch(q) || /\b(?:news|headlines)\b/i.test(q);
  const searching = body.web || researching;
  // The screenshot goes along only when the question is about the screen, or for a plain question
  // (no web). A news question with the speed-test page attached got answered about the speed test,
  // and every image costs a large share of the free tier's tokens per minute.
  const cap = body.see && (aboutScreen(q) || !searching) ? state.capture : null;
  if (searching) {
    let queries = null;
    // A news ask needs no planning call (the news feed picks top stories or the topic itself):
    // one request instead of two, out of the free tier's 100 a day.
    if (newsy(q) && !refersBack(q)) queries = [q];
    else {
      send({ type: 'status', message: 'Planning the search…' });
      try { queries = await planQueries(q, history, cap, key, ctrl.signal); }
      catch (e) { if (ctrl.signal.aborted) return res.end(); }
    }
    // The planner may say no search helps; the web toggle and research questions still search the words as typed.
    if (!queries || !queries.length && body.web) queries = [q];
    try {
      const sources = queries.length ? await research(q, queries, ctrl.signal, send) : [];
      if (ctrl.signal.aborted) return res.end();
      if (sources.length) {
        system += `\n\nToday is ${new Date().toDateString()}. You searched the web for: ${queries.join('; ')}. ` +
          `Answer from these results like a good researcher: lead with the direct answer, then the key facts (who/what, background, notable work, recent activity) as a short list. ` +
          `Cite inline as [1], [2]… and only cite numbers that exist. Prefer the page excerpts over snippets. ` +
          `If the sources do not settle something, say what is still unknown instead of guessing; never say you lack training data when sources are given.\n\n` +
          sourcesPrompt(sources);
      } else if (queries.length) {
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

  const payload = { model: MODEL, messages, stream: true, temperature: 0.4, max_tokens: researching || body.web ? MAX_ANSWER_TOKENS : Math.min(900, MAX_ANSWER_TOKENS) };
  if (/groq\.com/.test(BASE_URL) && /qwen/i.test(MODEL)) payload.reasoning_format = 'hidden';

  const t0 = Date.now();
  try {
    // One retry on a network blip or a busy model (before anything has streamed), so a dropped
    // connection doesn't end the answer with a bare "fetch failed".
    let r;
    for (let attempt = 0; ; attempt++) {
      try {
        r = await fetch(`${BASE_URL}/chat/completions`, {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify(payload),
        });
        if (r.status === 429 && attempt < 3) {
          // "Request too large … Limit 1000, Requested 1600": the account's per-minute output cap is
          // below what we asked for. Ask for less instead of failing (once per limit seen).
          const txt = await r.text(), cap = tokenCap(txt);
          console.error(`ask: model HTTP 429 ${txt.slice(0, 300)}`);
          if (cap && cap < payload.max_tokens) { payload.max_tokens = cap; continue; }
          r = new Response(txt, { status: 429, headers: r.headers });
          // Out of requests for the day: a retry only spends nothing and waits for nothing.
          if (attempt === 0 && !/per day|RPD|TPD/i.test(txt)) throw new Error('HTTP 429');
        } else if (attempt === 0 && r.status >= 500) { await r.body?.cancel(); throw new Error(`HTTP ${r.status}`); }
        break;
      } catch (e) {
        if (ctrl.signal.aborted) throw e;
        if (attempt >= 1) throw new Error(`Couldn't reach the model (${e.cause?.code || e.message}). Check the connection and try again.`);
        await new Promise((ok) => setTimeout(ok, 800));
      }
    }
    if (!r.ok) {
      const txt = await r.text();
      if (r.status !== 429) console.error(`ask: model HTTP ${r.status} ${txt.slice(0, 300)}`);
      send({ type: 'error', message: modelError(r.status, txt, r.headers.get('retry-after')) });
      return res.end();
    }
    // The free tier allows 100 requests a day: say so before they run out, not after.
    const left = Number(r.headers.get('x-ratelimit-remaining-requests'));
    if (r.headers.has('x-ratelimit-remaining-requests') && left < 15) {
      const reset = r.headers.get('x-ratelimit-reset-requests') || '';
      send({ type: 'notice', message: `${left} model request${left === 1 ? '' : 's'} left today (Groq free tier: ${r.headers.get('x-ratelimit-limit-requests') || '?'} a day${reset ? `, resets in ${reset.replace(/\.\d+s$/, 's')}` : ''}).` });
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
export const state = { mode: 'idle', prev: null, capture: null, task: null, proc: null, answer: null };
const listeners = new Set();
function broadcast() {
  const msg = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const r of listeners) r.write(msg);
}
function publicState() {
  const c = state.capture;
  const t = state.task;
  return { mode: state.mode, capture: c ? { title: c.title, class: c.class, at: c.at, w: c.w, h: c.h } : null,
           task: t ? { goal: t.goal, waiting: t.waiting || 0, status: t.status, steps: t.steps.map(({ result, target, ...x }) => x), error: t.error, summary: t.summary, total_s: t.total_s, log: t.log.slice(-40),
                      confirm: t.confirm || null, target: t.target || null } : null };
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

// The orb itself is a layer-shell surface: clickable, never takes keyboard focus. Three skins:
// dancer.py (default: Moonie, a moonwalking dancer who roams the screen on his own),
// companion.py (ORBIT_BABY_SKIN=companion: Orbi, who follows the pointer) or
// orb.py (ORBIT_BABY_SKIN=orb: the docked orb).
const SKIN = { orb: 'orb.py', companion: 'companion.py' }[process.env.ORBIT_BABY_SKIN] || 'dancer.py';
let orbProc = null;
function ensureOrb() {
  if (orbProc && orbProc.exitCode === null && orbProc.signalCode === null) return;   // killed by a signal: exitCode stays null
  // The dancer draws in 3D with numpy + PyOpenGL from the project's .venv when it is there.
  const venvPy = join(HERE, '.venv', 'bin', 'python');
  const py = SKIN === 'dancer.py' && existsSync(venvPy) ? venvPy : 'python3';
  orbProc = spawn(py, ['-I', join(HERE, SKIN)], {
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

function grim(where, w) {
  const scale = Math.min(1, CAPTURE_MAX_W / w);
  return new Promise((resolve, reject) => {
    execFile('grim', [...where, '-s', scale.toFixed(3), '-t', 'jpeg', '-q', '72', '-'],
      { encoding: 'buffer', maxBuffer: 16 << 20, timeout: 4000 },
      (err, out) => (err ? reject(err) : resolve(out)));
  });
}
// Just that window's own pixels (ext-foreign-toplevel capture: the pill and the orb drawn on
// top of it are left out, so it can be retaken while the pill is open); else its screen region.
async function grabWindow(t) {
  const [x, y] = t.at, [w, h] = t.size;
  if (t.stableId) { try { return await grim(['-T', t.stableId], w); } catch {} }
  return grim(['-g', `${x},${y} ${w}x${h}`], w);
}

async function captureTarget() {
  const [clients, monitors] = await Promise.all([hyprJSON('clients'), hyprJSON('monitors')]);
  const t = pickTarget(clients, monitors);
  state.prev = t ? { class: t.class, title: t.title, id: t.stableId } : null;
  state.capture = null;
  if (!t) return;
  try {
    state.capture = { jpeg: await grabWindow(t), title: t.title, class: t.class, at: Date.now(), w: t.size[0], h: t.size[1] };
  } catch (e) { console.error('capture failed:', e.message); }
}

// Retake the screenshot of the same window when a question is sent: a playing video or a
// scrolling page has moved on since the pill opened. Keeps the old frame if that fails.
async function recapture() {
  const id = state.prev?.id;
  if (!state.capture || !id) return false;
  try {
    const t = (await hyprJSON('clients')).find((c) => c.stableId === id);
    if (!t) return false;
    state.capture = { jpeg: await grabWindow(t), title: t.title, class: t.class, at: Date.now(), w: t.size[0], h: t.size[1] };
    return true;
  } catch (e) { console.error('recapture failed:', e.message); return false; }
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

// The chat a "do" request came from, so the agent can resolve "open all of them": recent
// questions and answers, plus the sources' real URLs (answers only carry [n] markers).
// Source links handed to the agent are short aliases (/go/N → 302 to the exact URL): a model
// copying a 150-character Google News article id by hand got it wrong and opened a 400 page.
const goLinks = new Map();   // id → url, recent ones only
let goNext = 1;
export function shortLink(url) {
  for (const [id, u] of goLinks) if (u === url) return `http://${HOST}:${PORT}/go/${id}`;
  const id = goNext++; goLinks.set(id, url);
  if (goLinks.size > 200) goLinks.delete(goLinks.keys().next().value);
  return `http://${HOST}:${PORT}/go/${id}`;
}
export const goTarget = (id) => goLinks.get(Number(id)) || null;

export function convoFor(recent, link = (u) => u) {
  return (Array.isArray(recent) ? recent : []).slice(-3).map((t) => {
    const src = (Array.isArray(t?.sources) ? t.sources : []).slice(0, 10)
      .filter((s) => /^https?:\/\//.test(s?.url || ''))
      .map((s, i) => `  [${i + 1}] ${String(s.title || s.domain || '').slice(0, 120)} — ${link(s.url)}`);
    return `User: ${String(t?.q || '').slice(0, 300)}\nAssistant: ${String(t?.a || '').slice(0, 1200)}` + (src.length ? `\nSources:\n${src.join('\n')}` : '');
  }).join('\n\n').slice(0, 6000);
}

async function runTask(goal, convo = '') {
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
    t.target = st.running ? st.target || null : null;     // the skins highlight it while the step runs
    if (!st.running) t.log.push(`${st.ok ? '✓' : '✗'} ${st.label}  [${st.tool}${st.ms != null ? ` ${st.ms}ms` : ''}]${st.result ? `\n    ${st.result.replace(/\n/g, '\n    ')}` : ''}`);
    broadcast();
  };
  let out;
  try {
    out = await runAgent({ goal, bridge, llm: makeLLM({ ...agentConfig(), onWait: (sec) => { t.waiting = sec ? Math.round(sec) : 0; broadcast(); } }), capture: state.capture, signal: ctrl.signal, onStep, convo,
      confirm: (ask) => askUser(t, ctrl.signal, ask), perceive: perception() });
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

// The capsule pauses on "Allow: Clicking “Send”?" until the user answers (/api/allow), stops the
// task, or CONFIRM_MS passes (which counts as no).
export function askUser(t, signal, { label, reason, target }, ms = CONFIRM_MS, notify = broadcast) {
  return new Promise((resolve) => {
    const done = (yes) => {
      clearTimeout(timer); signal.removeEventListener('abort', onAbort);
      if (state.answer === done) state.answer = null;
      t.confirm = null; t.status = 'running'; notify();
      resolve(Boolean(yes));
    };
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    signal.addEventListener('abort', onAbort, { once: true });
    state.answer = done;
    t.confirm = { label, reason }; t.target = target || t.target; t.status = 'confirm'; notify();
  });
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

// ---- Save the conversation as a Markdown note (one file per save, never overwritten) ----
const NOTES_DIR = process.env.ORBIT_BABY_NOTES_DIR || join(homedir(), 'Documents', 'Orbit Notes');
const pad = (n) => String(n).padStart(2, '0');
export function noteName(turns, d = new Date()) {
  const topic = String(turns[0]?.q || 'conversation').replace(/[^\p{L}\p{N} '-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 50).trim();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())} ${topic || 'conversation'}.md`;
}
export function noteMarkdown(turns, d = new Date()) {
  const out = [`# ${String(turns[0]?.q || 'Orbit conversation').slice(0, 120)}`, '', `*Saved from Orbit Baby, ${d.toLocaleString()}*`, ''];
  for (const t of turns) {
    out.push(`## ${String(t.q)}`, '', String(t.a), '');
    const src = Array.isArray(t.sources) ? t.sources : [];
    if (src.length) { out.push('Sources:', ...src.map((s, i) => `${i + 1}. [${s.title || s.domain || s.url}](${s.url})`), ''); }
  }
  return out.join('\n');
}
function saveNote(turns) {
  turns = (Array.isArray(turns) ? turns : []).filter((t) => t && t.q && t.a).slice(-50);
  if (!turns.length) throw new Error('nothing to save');
  mkdirSync(NOTES_DIR, { recursive: true });
  const d = new Date(), file = join(NOTES_DIR, noteName(turns, d));
  writeFileSync(file, noteMarkdown(turns, d), { flag: 'wx' });
  return file;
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
      const go = url.pathname.match(/^\/go\/(\d+)$/);
      if (go && req.method === 'GET') {
        const to = goTarget(go[1]);
        if (!to) return json(res, 404, { error: 'unknown link' });
        res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); return res.end();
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
      if (url.pathname === '/api/allow' && req.method === 'POST') {
        const { allow } = JSON.parse(await readBody(req) || '{}');
        if (!state.answer) return json(res, 409, { error: 'nothing is waiting for an answer' });
        state.answer(allow === true);
        return json(res, 200, publicState());
      }
      if (url.pathname === '/api/peek' && req.method === 'POST') return await peek(req, res);
      if ((url.pathname === '/api/close' || url.pathname === '/api/hide') && req.method === 'POST') {
        const { reason } = JSON.parse(await readBody(req) || '{}');
        return json(res, 200, await close(reason));
      }
      if (url.pathname === '/api/notes' && req.method === 'POST') {
        const { turns } = JSON.parse(await readBody(req) || '{}');
        const file = saveNote(turns);
        return json(res, 200, { ok: true, file, shown: file.replace(homedir(), '~') });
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
