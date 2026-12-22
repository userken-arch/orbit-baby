import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteName, noteMarkdown } from '../server.mjs';

const d = new Date(2026, 11, 15, 17, 8, 3);
const turns = [
  { q: 'who is this / singer?', a: 'That is **Chikune**.', sources: [{ title: 'Chikune', url: 'https://x.org/c', domain: 'x.org' }] },
  { q: 'and the song?', a: 'Pieces Remix.' },
];

test('noteName is dated, named after the first question, and safe as a filename', () => {
  assert.equal(noteName(turns, d), '2026-12-15 17.08.03 who is this singer.md');
  assert.equal(noteName([{ q: '///', a: 'x' }], d), '2026-12-15 17.08.03 conversation.md');
});

test('noteMarkdown keeps every question, answer and source', () => {
  const md = noteMarkdown(turns, d);
  assert.match(md, /^# who is this \/ singer\?/);
  assert.match(md, /## and the song\?\n\nPieces Remix\./);
  assert.match(md, /1\. \[Chikune\]\(https:\/\/x\.org\/c\)/);
});

test('convoFor gives the agent the recent chat with real source URLs', async () => {
  const { convoFor } = await import('../server.mjs');
  const c = convoFor([{ q: "what's on the news today?", a: 'G20 [1]', sources: [{ title: 'Trump courts Xi', url: 'https://news.google.com/rss/articles/x', domain: 'Reuters' }, { title: 'bad', url: 'javascript:alert(1)' }] }]);
  assert.match(c, /User: what's on the news today\?/);
  assert.match(c, /\[1\] Trump courts Xi — https:\/\/news\.google\.com\/rss\/articles\/x/);
  assert.doesNotMatch(c, /javascript:/);
  assert.equal(convoFor(undefined), '');
});

test('shortLink gives the agent a short, stable alias for a long source URL', async () => {
  const { shortLink, goTarget, convoFor } = await import('../server.mjs');
  const long = 'https://news.google.com/rss/articles/CBMisgFBVV95cUxPbWIxRHdvZHEyMktJN2hocDdqMWFv?oc=5';
  const a = shortLink(long);
  assert.match(a, /^http:\/\/127\.0\.0\.1:\d+\/go\/\d+$/);
  assert.equal(shortLink(long), a);
  assert.equal(goTarget(a.split('/').pop()), long);
  assert.equal(goTarget('99999'), null);
  assert.match(convoFor([{ q: 'news', a: 'x', sources: [{ title: 'T', url: long }] }], shortLink), /\[1\] T — http:\/\/127\.0\.0\.1:\d+\/go\/\d+/);
});

test('Groq "request too large" asks for less; errors hide account ids', async () => {
  const { tokenCap, modelError } = await import('../brain.mjs');
  const txt = JSON.stringify({ error: { message: 'Request too large for model `qwen/qwen3.8-27b` in organization `org_EXAMPLE` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Requested 1600.' } });
  assert.equal(tokenCap(txt), 900);
  assert.equal(tokenCap('{"error":{"message":"Rate limit reached, try again in 2s"}}'), 0);
  assert.doesNotMatch(modelError(400, txt), /org_EXAMPLE/);
  assert.match(modelError(429, '{"error":{"message":"Rate limit reached for requests per day (RPD): Limit 100. Please try again in 21h7m12.5s."}}'), /used up for today.*21h7m12s/);
});

test('screenshot and planning only when the question needs them', async () => {
  const { aboutScreen, refersBack } = await import('../server.mjs');
  assert.ok(aboutScreen('what is wrong on my screen?'));
  assert.ok(aboutScreen('who is this'));
  assert.ok(!aboutScreen('what was on the news today?'));
  assert.ok(!refersBack('what was on the news today?'));
  assert.ok(refersBack('any news about her?'));
});

test('a task sees the screen only when the panel sent it with the picture on', async () => {
  const { taskCapture } = await import('../server.mjs');
  const st = { capture: { title: 'terminal' } };
  assert.equal(taskCapture({ see: true }, st), st.capture);
  for (const body of [{ see: false }, {}, undefined]) assert.equal(taskCapture(body, st), null);
});

test('the orb is told when a step is taking long, and never gets the picture itself', async () => {
  const { publicState, state } = await import('../server.mjs');
  Object.assign(state, { capture: { title: 't', class: 'c', jpeg: Buffer.from('x') }, task: { goal: 'g', status: 'running', steps: [], log: [], slow: true } });
  try { const s = publicState(); assert.equal(s.task.slow, true); assert.ok(!('jpeg' in s.capture)); }
  finally { Object.assign(state, { capture: null, task: null }); }
});
