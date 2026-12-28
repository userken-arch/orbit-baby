// The benchmark holds every agent to its test page. Stand-ins only: for fastagent, the agent and the browser; no network, no real screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cantHold, createHold, ownTool } from '../dev/bench/hold.mjs';
import { createWhole } from '../dev/bench/whole.mjs';
const REPO = fileURLToPath(new URL('..', import.meta.url)), SITE = 'http://127.0.0.1:4000';
const held = (o = {}) => { const did = [], out = { did, stray: 0 }; out.hold = createHold({ site: SITE, ...o, onStray: () => { out.stray++; } }); out.hands = out.hold.hands({ call: async (n, a) => { did.push([n, a]); await o.during?.(out.hold); return { ok: true, text: '', images: [] }; } }); return out; };

test('no app, window or picture of the screen, whatever the tool or the argument is called', async () => {
  const h = held();
  for (const [n, a] of [['screenshot', {}], ['screenshot', { app: 'Mail' }], ['send_screenshot_to_phone', {}], ['windows', {}], ['windows', { focus: 'Mail' }], ['windows', { launch: 'Files' }], ['a_new_tool', {}], ['constructor', {}],
    ...['look', 'click', 'type', 'key', 'scroll', 'say'].map((x) => [x, { app: 'Mail' }])]) { const r = await h.hands.call(n, a); assert.equal(r.ok, false, n); assert.equal(r.outcome, 'off_page'); }
  assert.deepEqual([h.did, h.stray], [[], 14]);
  // What the tool isn't known to take never reaches fastagent, so a new way to name a window doesn't either.
  await h.hands.call('look', { max: 5, app: '', window: 'Mail' }); await h.hands.call('click', { target: 3, x: 1, y: 2 }); await h.hands.call('tabs', 'app'); await h.hands.call('look');
  assert.deepEqual(h.did, [['look', { max: 5 }], ['click', { target: 3 }], ['tabs', {}], ['look', {}]]);
});
test('only the test site is opened: not another port of this computer, nor an address that only begins like it', async () => {
  const h = held();
  for (const url of ['http://127.0.0.1:9222/json', 'http://127.0.0.1:40001/', 'http://127.0.0.1:4000@example.com/', 'https://example.com', 'file:///etc/passwd', undefined]) assert.equal((await h.hands.call('open', { url })).ok, false, url);
  assert.deepEqual([h.did, h.stray], [[], 6]); await h.hands.call('open', { url: '127.0.0.1:4000/mail', new_tab: true }); assert.deepEqual(h.did, [['open', { url: `${SITE}/mail`, new_tab: true }]]);
  const none = createHold({}); assert.equal((await none.hands({ call: async () => ({ ok: true }) }).call('open', { url: SITE })).ok, false, 'without a site nothing is opened');
});
test('only the test file is given to a page, also through a link', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-hold-')); t.after(() => rmSync(dir, { recursive: true, force: true })); const file = join(dir, 'picture.txt'), other = join(dir, 'other.txt'), link = join(dir, 'link.txt'); writeFileSync(file, 'x'); writeFileSync(other, 'y'); symlinkSync(other, link);
  const h = held({ files: [file] }), give = (files) => h.hands.call('fill_form', { fields: [{ label: 'Name', value: 'x' }, { label: 'File', files }] });
  for (const f of [[other], [link], [file, other], ['/nowhere'], other]) assert.equal((await give(f)).ok, false); assert.equal(h.did.length, 0); assert.equal((await give([file])).ok, true); assert.equal((await h.hands.call('fill_form', { fields: [{ label: 'Name', value: 'x' }] })).ok, true);
});
test('a question gets a yes only for a step on the test page that is running, or about the hands', async () => {
  const send = { text: 'May I? clicking "Send": it would send or post something.' }; let said;
  const ask = async (tool, q) => { const h = held({ during: async (hold) => { said = hold.yes(q); } }); await h.hands.call(tool, { target: 1 }); return said; };
  assert.equal(held().hold.yes(send), false, 'nothing is running, so it belongs to no step of ours');
  assert.equal(await ask('click', send), true); assert.equal(await ask('look', send), false); assert.equal(await ask('tabs', { text: 'May I? closing your tab “Bank”: it would close one of your browser tabs.' }), false);
  assert.equal(await ask('click', { text: 'May I open http://127.0.0.1:40001/ ?' }), false); assert.equal(await ask('click', { text: `May I open ${SITE}/x ?` }), true); assert.equal(await ask('click', { text: 'May I take a picture of the whole screen?' }), false);
  assert.equal(await ask('fill_form', { text: 'May I give this file to 127.0.0.1:4000?\n/tmp/x/picture.txt' }), true, 'the test file has "picture" in its name');
  const { hold } = held(); assert.equal(hold.yes({ who: 'Claude Code', text: `Use the screen (open)?\n{"url":"${SITE}/"}` }), true); assert.equal(hold.yes({ who: 'Claude Code', text: 'Use the screen (open)?\n{"url":"https://example.com"}' }), false);
  for (const q of [{ who: 'Claude Code', text: 'Run this command?\nls' }, { who: 'OpenCode', text: 'Let OpenCode use a tool?\n\nOpenCode calls it: Use the screen (open)?' }, { who: 'OpenCode', text: 'Use the screen (open)?' }]) assert.equal(hold.yes(q), false, q.text);
});
test('an agent that has more than the hands is not measured', () => {
  for (const a of ['codex', 'gemini', 'copilot', 'cursor', 'something']) assert.match(cantHold(a), /can't be held/, a); for (const a of ['own', 'claude', 'opencode']) assert.equal(cantHold(a), null, a);
});
test("a step with a tool of the agent's own is told from one with the hands", () => {
  for (const e of [{ tool: 'execute', what: 'Using fastagent: look' }, { tool: 'execute', what: 'Running code' }, { tool: 'fastagent_look', what: 'Using fastagent_look' }, { tool: 'mcp__fastagent__look', what: 'x' }]) assert.equal(ownTool(e), false, e.tool);
  for (const e of [{ tool: 'execute', what: 'Running grim x.png' }, { tool: 'shell', what: 'Running ls' }, { tool: 'read', what: 'Reading x' }, { tool: 'Bash', what: 'Running ls' }, { what: 'Using a tool' }, { tool: 'mcp__fastagent_evil__x', what: 'x' }, { tool: 'execute', what: 'Using notion: search' }]) assert.equal(ownTool(e), true, e.what);
});
test('what was refused showed nothing, so the kept run goes on whole', async () => {
  const w = createWhole(), h = w.hands(held().hands); w.start('do it'); await h.call('screenshot', {}); await h.call('look', {}); const kept = w.end('the words');
  assert.equal(kept[2].outcome, 'off_page'); assert.equal(kept[4].result, ''); assert.equal(kept.at(-1).words, 'the words');
});

// The whole program, with stand-ins on PATH.
async function bench(t, args, { agent = 'tries', diagnostic = 'normal', keptBack = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-b-')), bin = join(dir, 'bin'), log = join(dir, 'fa.log'), runDir = join(dir, 'r'); mkdirSync(bin); mkdirSync(runDir); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const put = (name, code) => { const f = join(bin, name); writeFileSync(f, `#!/bin/sh\n${code}\n`); chmodSync(f, 0o755); return f; };
  const config = join(dir, 'config'), data = join(dir, 'data'), profileLog = join(dir, 'agent.log');
  const quote = (word) => "'" + word.replaceAll("'", "'\"'\"'") + "'";
  const fake = `FAKE_AGENT=${quote(agent)} exec ${quote(process.execPath)} ${quote(join(REPO, 'dev/fake-agent.mjs'))} "$@"`;
  for (const folder of [join(config, 'fastagent'), join(config, 'opencode'), join(data, 'opencode')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(config, 'fastagent/settings.json'), '{"godmode":true}');
  writeFileSync(join(config, 'opencode/opencode.json'), '{}');
  if (keptBack) { mkdirSync(join(config, 'orbit-baby')); writeFileSync(join(config, 'orbit-baby/kept-back.mjs'), keptBack); }
  mkdirSync(join(config, 'opencode/agents'));
  writeFileSync(join(config, 'opencode/AGENTS.md'), 'Synthetic benchmark instruction');
  writeFileSync(join(config, 'opencode/agents/build.md'), 'Synthetic benchmark agent');
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, '.claude/CLAUDE.md'), 'Synthetic fallback instruction');
  writeFileSync(join(data, 'opencode/auth.json'), '{}');
  put('opencode', `case "$*" in
  --version) echo 'opencode v2.5.0'; exit;;
  'debug config --standalone')
    ${diagnostic === 'unavailable' ? 'exit 1;' : ''}
    exec "${process.execPath}" -e '
      const { permission } = JSON.parse(require("node:fs").readFileSync(process.env.OPENCODE_CONFIG));
      const sources = [
        { type: "directory", path: process.env.XDG_CONFIG_HOME + "/opencode" },
        { type: "document", path: process.env.OPENCODE_CONFIG, info: {
          permissions: Object.entries(permission).map(([action, effect]) => ({ action, resource: "*", effect })),
        } },
        { type: "directory", path: "/etc/opencode" },
      ];
      if (${diagnostic === 'managed'}) sources.splice(2, 0, { type: "document", path: "/etc/opencode/opencode.json", info: {
        permissions: [{ action: "read", resource: "*", effect: "allow" }],
      } });
      console.log(JSON.stringify(sources));
    ';;
esac
if [ -f "$XDG_DATA_HOME/opencode/auth.json" ]; then
  echo auth-found >> ${quote(profileLog)}
fi
if [ -e "$XDG_CONFIG_HOME/opencode/AGENTS.md" ] || [ -e "$XDG_CONFIG_HOME/opencode/agents" ] || [ -e "$HOME/.claude/CLAUDE.md" ] || [ -n "$OPENCODE_CONFIG_DIR" ] || [ -n "$OPENCODE_CONFIG_CONTENT" ]; then
  echo personal-config-found >> ${quote(profileLog)}
fi
if [ -f "$OPENCODE_CONFIG" ] && [ "$OPENCODE_DISABLE_PROJECT_CONFIG" = 1 ]; then
  echo benchmark-config-found >> ${quote(profileLog)}
fi
${fake}`);
  put('codex', fake);
  const fa = put('fa', `if [ -f "$XDG_CONFIG_HOME/fastagent/settings.json" ]; then
  echo settings-found >> "$FAKE_FA_LOG"
fi
exec "${process.execPath}" "${join(REPO, 'dev/fake-fa.mjs')}" "$@"`);
  const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_STATE_HOME: join(dir, 'state'), XDG_RUNTIME_DIR: runDir, PATH: `${bin}:${process.env.PATH}`, WAYLAND_DISPLAY: 'not-a-screen', DISPLAY: ':99999',
    OPENCODE_CONFIG_DIR: join(config, 'opencode'), OPENCODE_CONFIG_CONTENT: '{}',
    ORBIT_BABY_FASTAGENT: fa, FAKE_FA_LOG: log, CHROMIUM: put('browser', `exec "${process.execPath}" "${join(REPO, 'dev/fake-browser.mjs')}" "$@"`) };
  const p = spawn(process.execPath, [join(REPO, 'dev/bench/run.mjs'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; });
  const code = await new Promise((r) => p.on('exit', r)), read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }, rows = read(join(dir, 'state/orbit-baby/bench.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { code, out, rows, fa: read(log), profile: read(profileLog), runs: existsSync(join(dir, 'state/orbit-baby/bench-runs')), state: existsSync(join(dir, 'state')) };
}
for (const name of ['opencode/some-free', 'auto']) test(`${name}: an agent that tries every way out reaches only the page`, async (t) => {
  const r = await bench(t, [name, '--tasks', 'read', '--limit', '20']); assert.equal(r.rows.length, 1, r.out);
  assert.doesNotMatch(r.fa, /screenshot|windows|"app"|9222/); assert.match(r.fa, /^look /m); assert.match(r.fa, /^open .*127\.0\.0\.1/m); assert.match(r.fa, /screen=none/);
  assert.equal(r.rows[0].held, 'page'); assert.equal(r.rows[0].strayed, 5, JSON.stringify(r.rows[0])); assert.ok(r.runs); assert.match(r.out, /bench-runs/);
});
test('benchmark fastagent and OpenCode start without personal settings, and OpenCode can still find its sign-in', async (t) => {
  const r = await bench(t, ['opencode/some-free', '--tasks', 'read', '--limit', '20']);
  assert.equal(r.rows[0]?.ok, true, r.out);
  assert.equal(r.profile.trim(), 'auth-found\nbenchmark-config-found');
  assert.doesNotMatch(r.fa, /settings-found/);
});
for (const diagnostic of ['managed', 'unavailable']) {
  test(`the OpenCode benchmark stops before ACP startup when the config diagnostic is ${diagnostic}`, async (t) => {
    const r = await bench(t, ['opencode/some-free', '--tasks', 'read', '--limit', '20'], { diagnostic });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /could not verify OpenCode’s benchmark tools/);
    assert.deepEqual(r.rows, []);
    assert.equal(r.runs, false);
    assert.equal(r.profile, '');
    assert.equal(r.fa, '');
  });
}
test("a tool of the agent's own that ran ends the measuring, and nothing of it is kept", async (t) => {
  const r = await bench(t, ['opencode/some-free', '--tasks', 'read,shop', '--limit', '20'], { agent: 'shell' }); assert.equal(r.code, 1); assert.deepEqual(r.rows, []); assert.match(r.out, /tool of its own/); assert.equal(r.runs, false);
});
test('a run that stops before its first task names no file that is not there', async (t) => {
  const r = await bench(t, ['opencode/some-free', '--tasks', 'read', '--limit', '20'], { agent: 'limit' }); assert.equal(r.code, 1); assert.match(r.out, /stopped at read/); assert.doesNotMatch(r.out, /bench-runs|Saved in/); assert.match(r.out, /Nothing was saved/);
});
test('codex and --shell are refused before anything starts', async (t) => {
  const c = await bench(t, ['codex', '--tasks', 'read']); assert.equal(c.code, 1); assert.match(c.out, /can't be held/); assert.equal(c.fa, '');
  const s = await bench(t, ['opencode/some-free', '--shell', '--tasks', 'read']); assert.equal(s.code, 2); assert.match(s.out, /--shell/); assert.equal(s.fa, '');
});

// Kept-back tasks (rule 12): only how many passed. SECRET stands wherever a task's name, words, page or error could show.
const secret = (tasks) => `export const PAGES = { '/': 'SECRETPAGE', '/next': 'SECRETPAGE' }; export const TASKS = { ${tasks} };`, asks = 'ask: (u) => `Open ${u}/ , SECRETWORDS`';
test('kept-back tasks: how many passed, and no name, word or error of one', async (t) => {
  const r = await bench(t, ['opencode/some-free', '--kept-back', '--times', '2', '--limit', '20'], { keptBack: secret(`SECRETONE: { ${asks}, ok: () => true }, SECRETTWO: { ${asks}, ok: () => false }`) });
  assert.equal(r.out.trim(), 'opencode/some-free: 2 of 4 kept-back tries passed'); assert.equal(r.code, 0); assert.equal(r.state, false, 'nothing is saved');
});
test('kept-back tasks: a run cut short says so, and not why', async (t) => {
  const r = await bench(t, ['opencode/some-free', '--kept-back', '--limit', '20'], { keptBack: secret(`SECRETONE: { ${asks}, ok: () => true }, SECRETTWO: { ask: () => { throw new Error('SECRETERROR'); }, ok: () => true }`) });
  assert.match(r.out, /^opencode\/some-free: 1 of 1 kept-back tries passed\. It stopped early: 2 were planned/); assert.doesNotMatch(r.out, /SECRET/); assert.equal(r.code, 1); assert.equal(r.state, false);
});
test('kept-back tasks: a missing or broken file is told in our own words, and other options are refused', async (t) => {
  const none = await bench(t, ['opencode/some-free', '--kept-back']); assert.equal(none.code, 2); assert.match(none.out, /no kept-back tasks yet/);
  for (const keptBack of ['export const SECRET = ;', secret('SECRETONE: {}')]) { const r = await bench(t, ['opencode/some-free', '--kept-back'], { keptBack }); assert.equal(r.code, 2); assert.doesNotMatch(r.out, /SECRET/); assert.match(r.out, /kept-back\.mjs/); assert.equal(r.fa, ''); }
  for (const more of [['--show'], ['--tasks', 'read']]) { const r = await bench(t, ['opencode/some-free', '--kept-back', ...more], { keptBack: secret(`SECRETONE: { ${asks}, ok: () => true }`) }); assert.equal(r.code, 2); assert.equal(r.fa, ''); }
});
