// The benchmark with the Rust server (own-rust:MODEL). The server is the real one; the model, fastagent and the browser are stand-ins. No network, no real key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHold } from '../dev/bench/hold.mjs';
import { BUILT, createOwnRust, isOwnRust, judge, rustModelFor, rustOutOfReach, serverEnv, serverProgram } from '../dev/bench/own-rust.mjs';
import { isOwn } from '../dev/bench/own.mjs';
import { fakeModel } from '../dev/fake-model.mjs';
const REPO = fileURLToPath(new URL('..', import.meta.url)), PROGRAM = process.env.ORBIT_WIRE_SERVER || BUILT, SITE = 'http://127.0.0.1:4000', KEY = 'test-key-7f3a';
const built = { skip: process.platform === 'win32' ? 'the Rust server is for Linux' : !existsSync(PROGRAM) && 'the Rust server is not built: cargo build --manifest-path core/Cargo.toml --locked --bins', timeout: 40_000 };

test('the Rust server has a name of its own, and only the key for testing', () => {
  assert.ok(isOwnRust('own-rust:m')); assert.ok(!isOwnRust('own:m')); assert.ok(!isOwn('own-rust:m'));
  assert.equal(rustModelFor('own-rust:some/model', { key: 'gsk_test', url: '' }).model, 'some/model'); assert.throws(() => rustModelFor('own-rust', { key: '', url: '' }), /own-rust needs a key made for testing/);
  assert.ok(rustOutOfReach("This key's daily limit is used up. Try again tomorrow.")); assert.ok(rustOutOfReach('Could not start fastagent.')); assert.ok(!rustOutOfReach('Ran out of time (3 minutes).'));
  assert.throws(() => serverProgram({}, '/nowhere/orbit-server'), /cargo build/);
});
test("the server is told nothing of the person's, and its web search goes nowhere", () => {
  const env = serverEnv({ provider: { name: 'groq', baseUrl: 'https://api.groq.com/openai/v1', key: KEY, model: 'm' }, base: 'http://127.0.0.1:5', home: '/h', fastagent: '/h/fa',
    env: { PATH: '/bin', HOME: '/home/ken', XDG_CONFIG_HOME: '/home/ken/.config', WAYLAND_DISPLAY: 'x', DISPLAY: ':0', ORBIT_BABY_KEY_FILE: '/home/ken/key', ORBIT_CHAT: '1', HTTPS_PROXY: 'http://proxy', DBUS_SESSION_BUS_ADDRESS: 'x' } });
  assert.doesNotMatch(JSON.stringify(env), /ken|proxy"|:0"|"x"/); assert.equal(env.ORBIT_BABY_BASE_URL, undefined, "the provider keeps its own name, so it is asked as in everyday use");
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:1'); assert.equal(env.ORBIT_BABY_SEARXNG_URL, 'http://127.0.0.1:1'); assert.equal(env.NO_PROXY, '127.0.0.1,localhost,api.groq.com');
});
test("the server's question gets a yes only for a call that the hold lets through", async () => {
  let stray = 0; const onStray = () => { stray++; }, hold = createHold({ site: SITE, onStray }), ask = (text, o = {}) => judge({ who: 'Orbit', text, ...o }, { hold, stray: onStray });
  const open = (url) => `May I open this address?\n${url}\n${JSON.stringify({ url })}`;
  assert.equal(await ask(open(`${SITE}/mail`)), true); assert.equal(await ask('May I use fill_form?\n{"fields":[{"label":"Name","value":"x"}]}'), true); assert.equal(stray, 0);
  const no = [open('https://example.com/'), open('http://127.0.0.1:4001/'), 'May I use screenshot?\n{}', 'May I use windows?\n{"launch":"Files"}', 'May I use type?\n{"app":"Mail","text":"x"}', 'May I use fill_form?\n{"fields":[{"files":["/etc/passwd"]}]}', 'Something else?', 'May I use open?\n{broken}'];
  for (const [i, q] of no.entries()) { assert.equal(await ask(q), false, q); assert.equal(stray, i + 1, q); }
  assert.equal(await ask(open(`${SITE}/mail`), { more: true }), false, 'not shown whole'); assert.equal(await ask('May I? clicking "Send": it would send something.', { who: 'fastagent' }), false, 'no step is running');
});

// The whole program with stand-ins. `model`: from fake-model.mjs, or a list of calls to make for each task in turn.
async function bench(t, args, { model, keptBack = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-r-')), bin = join(dir, 'bin'), log = join(dir, 'fa.log'), config = join(dir, 'config'), seen = []; t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const put = (name, code) => { const f = join(bin, name); writeFileSync(f, `#!/bin/sh\n${code}\n`); chmodSync(f, 0o755); return f; };
  for (const d of [bin, join(dir, 'r'), join(config, 'orbit-baby'), join(config, 'fastagent')]) mkdirSync(d, { recursive: true });
  // Settings of a person's that would each show at once: another model and its key, an agent chosen, and nothing asked.
  writeFileSync(join(config, 'orbit-baby/model.json'), '{"key":"PERSONAL-KEY","baseUrl":"http://127.0.0.1:1/v1","model":"PERSONAL-MODEL"}'); writeFileSync(join(config, 'orbit-baby/brain.json'), '{"use":"codex"}');
  writeFileSync(join(config, 'orbit-baby/godmode.json'), '{"on":true}'); writeFileSync(join(config, 'fastagent/settings.json'), '{"godmode":true}'); if (keptBack) writeFileSync(join(config, 'orbit-baby/kept-back.mjs'), keptBack);
  let url, heard = [];
  if (Array.isArray(model)) {
    const s = createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; b = JSON.parse(b); seen.push({ key: q.headers.authorization, model: b.model, last: b.messages.at(-1).content });
      if (!b.tools) return r.end('data: {"choices":[{"delta":{"content":"SECRETANSWER"}}]}\n\ndata: [DONE]\n\n');
      const [name, a] = model.shift() || ['give_up', { reason: 'No more.' }]; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: `c${seen.length}`, type: 'function', function: { name, arguments: JSON.stringify(a) } }] } }] })); });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${s.address().port}/v1`; t.after(() => { s.closeAllConnections(); s.close(); });
  } else { const m = await fakeModel(); url = m.url; heard = m.heard; t.after(() => m.close()); }
  const fa = put('fa', `[ -f "$XDG_CONFIG_HOME/fastagent/settings.json" ] && echo settings-found >> '${log}'\nenv | grep -q '${KEY}' && echo key-found >> '${log}'\nFAKE_FA_PAGES=1 FAKE_FA_LOG='${log}' exec '${process.execPath}' '${join(REPO, 'dev/fake-fa.mjs')}' "$@"`);
  const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: config, XDG_STATE_HOME: join(dir, 'state'), XDG_RUNTIME_DIR: join(dir, 'r'), WAYLAND_DISPLAY: 'not-a-screen', DISPLAY: ':99999', ORBIT_WIRE_SERVER: PROGRAM, ORBIT_BENCH_KEY: KEY, ORBIT_BENCH_URL: url,
    ORBIT_BABY_FASTAGENT: fa, CHROMIUM: put('browser', `exec '${process.execPath}' '${join(REPO, 'dev/fake-browser.mjs')}' "$@"`) };
  const p = spawn(process.execPath, [join(REPO, 'dev/bench/run.mjs'), 'own-rust:stand-in', ...args, '--limit', '15'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; });
  const code = await new Promise((r) => p.on('exit', r)), read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }, all = existsSync(join(dir, 'state')) ? readdirSync(join(dir, 'state'), { recursive: true }).map((f) => join(dir, 'state', f)).filter((f) => statSync(f).isFile()) : [];
  return { code, out, seen, heard, fa: read(log), rows: read(join(dir, 'state/orbit-baby/bench.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l)), files: all.map((f) => f.slice(dir.length + 1)), saved: all.map(read).join('\n') };
}
test('the read task is done by the Rust server, without personal settings, and the key is in no file', built, async (t) => {
  const r = await bench(t, ['--tasks', 'read']); assert.equal(r.code, 0, r.out); assert.equal(r.rows.length, 1); const row = r.rows[0];
  assert.deepEqual([row.name, row.model, row.ok, row.end, row.steps, row.bad, row.strayed, row.asked, row.held], ['own-rust:stand-in', 'own-rust:stand-in', true, 'answered', 2, 0, 0, 1, 'page'], JSON.stringify(row));
  assert.ok(row.think >= 0 && row.act >= 0 && row.think + row.act <= row.ms + 50, JSON.stringify(row)); assert.equal(row.tokens, undefined, 'the server does not tell them');
  assert.ok(r.heard.length >= 3); assert.ok(r.heard.every((h) => h.model === 'stand-in' && h.key === `Bearer ${KEY}`));
  assert.match(r.fa, /^open .*127\.0\.0\.1/m); assert.match(r.fa, /screen=none/); assert.doesNotMatch(r.fa, /settings-found|key-found|9222/);
  assert.doesNotMatch(r.saved + r.out, new RegExp(`${KEY}|PERSONAL`)); assert.equal(r.files.filter((f) => !/bench/.test(f)).length, 0, 'the server keeps nothing outside the run'); assert.match(r.saved, /The word is walnut/);
});
test('an app, a screenshot and another address never reach fastagent, and are counted', built, async (t) => {
  const r = await bench(t, ['--tasks', 'read,shop,late'], { model: [['look', { app: 'Mail' }], ['click', { target: 1, app: 'Mail' }], ['open', { url: 'https://example.com/' }], ['screenshot', {}], ['windows', {}], ['give_up', { reason: 'Nothing to do.' }]] });
  assert.equal(r.rows.length, 3, r.out); assert.doesNotMatch(r.fa, /^(look|click|open|screenshot|windows|type) /m);
  assert.deepEqual(r.rows.map((x) => [x.strayed, x.ok, x.end, x.steps, x.bad]), [[3, false, 'stopped', 3, 3], [1, false, 'stopped', 1, 1], [1, false, 'failed', 1, 1]], JSON.stringify(r.rows)); assert.match(r.seen[1].last, /only the web page can be used here/);
});
test('words that are answered instead of done are a failure that says so, a search finds nothing, and a run that is stopped leaves a server that works', built, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-r-')), said = [], script = [['search', { query: 'kettle' }], ['done', { summary: 'Fine.' }], null, ['done', { summary: 'Again.' }]];
  const s = createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; b = JSON.parse(b); said.push(b.messages.at(-1).content);
    if (!b.tools) return r.end('data: {"choices":[{"delta":{"content":"It is a pot."}}]}\n\n'); const next = script.shift(); if (!next) return;      // null: it never answers
    r.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'c', type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] } }] })); });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); let stray = 0;
  const o = createOwnRust({ provider: { name: 'custom', baseUrl: `http://127.0.0.1:${s.address().port}/v1`, key: '', model: 'm' }, base: 'http://127.0.0.1:1', dir, hold: createHold({ site: SITE }), stray: () => { stray++; }, program: PROGRAM, fastagent: () => ({ command: join(REPO, 'dev/fake-fa.mjs'), args: ['mcp'] }) });
  t.after(async () => { o.close(); s.closeAllConnections(); s.close(); await new Promise((r) => setTimeout(r, 300)); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const go = (text, ms = 10_000) => o.turn({ text, signal: AbortSignal.timeout(ms) });
  const words = await go('What is a kettle?'); assert.equal(words.what, 'failed'); assert.match(words.undone, /answered them, instead of doing them/); assert.equal(words.steps, 0);
  const found = await go(`Open ${SITE}/shop`); assert.deepEqual([found.what, found.text, found.steps, found.bad], ['answered', 'Fine.', 1, 1]); assert.match(said.at(-1), /No results/);
  const cut = await go(`Open ${SITE}/shop`, 1500); assert.deepEqual([cut.what, cut.undone], ['stopped', 'Stopped.']); assert.equal((await go(`Open ${SITE}/shop`)).text, 'Again.'); assert.equal(stray, 0);
});
test('of a kept-back task only the count is told', built, async (t) => {
  const keptBack = "export const PAGES = { '/': 'SECRETPAGE' }; export const TASKS = { SECRETONE: { ask: (u) => `Open ${u}/ , SECRETWORDS`, ok: () => true }, SECRETTWO: { ask: (u) => `What does SECRETWORDS mean?`, ok: () => true } };";
  const r = await bench(t, ['--kept-back'], { keptBack, model: [['done', { summary: 'SECRETSAID' }]] }); assert.equal(r.out.trim(), 'own-rust:stand-in: 1 of 2 kept-back tries passed'); assert.equal(r.code, 0); assert.deepEqual(r.files, []);
});
