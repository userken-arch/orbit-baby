// harness/codex.mjs against dev/fake-codex.mjs: no account, no quota.
import { test as one } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCodex } from '../dev/reference/harness/codex.mjs';

const FAKE = resolve(import.meta.dirname, '../dev/fake-codex.mjs'), rest = (ms) => new Promise((r) => setTimeout(r, ms));
const test = (name, f) => one(name, { concurrency: true, timeout: 20_000 }, f);
const until = async (f, what = f) => { for (const end = Date.now() + 8000; Date.now() < end;) { const v = f(); if (v) return v; await rest(5); } assert.fail(`never came: ${what}`); };

async function session(t, { how = '', wait = true, env = {}, ...more } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'orbit-codex-')), file = join(cwd, 'sent.log'), got = [], ups = [], logs = [];
  const h = createCodex({ cwd, command: process.execPath, args: [FAKE], env: { ...process.env, FAKE_CODEX: how, FAKE_CODEX_LOG: file, ...env }, onMessage: (m) => got.push(m), onChange: (u) => ups.push(u), log: (l) => logs.push(l), ...more });
  t.after(async () => { await h.close(); rmSync(cwd, { recursive: true, force: true }); });
  if (wait) await until(() => h.up, 'up');
  const of = (type) => got.filter((m) => m.type === type), sent = () => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const reply = (n = 1) => until(() => of('reply')[n - 1], `reply ${n}`).then((m) => m.text), ask = (n = 1) => until(() => of('ask')[n - 1], `ask ${n}`);
  return { h, cwd, got, ups, logs, of, sent, reply, ask };
}

test('a message comes back as one reply, with its status and its own words on the way', async (t) => {
  const s = await session(t); assert.equal(s.h.id, null);
  assert.equal(s.h.say('  '), false); assert.equal(s.h.say('hello'), true);
  assert.equal(await s.reply(), 'Hello'); assert.deepEqual(s.got, [{ type: 'status', text: 'Thinking' }, { type: 'progress', text: 'Let me see' }, { type: 'reply', text: 'Hello' }]);
  assert.equal(s.h.id, 'thread-1');
  s.h.say('two messages'); assert.equal(await s.reply(2), 'Second'); assert.deepEqual(s.got.slice(3, 5), [{ type: 'progress', text: 'First' }, { type: 'status', text: 'Running ls -la' }]);
  s.h.say('silent'); assert.match(await s.reply(3), /without saying/);
});

test('a question shows the real command, and only an exact yes to it is a yes, once', async (t) => {
  const s = await session(t);
  s.h.say('command'); const q = await s.ask();
  assert.equal(q.text, "Let Codex run this command?\n\n/usr/bin/zsh -lc 'rm -rf build'\n\nCodex says: May I?");
  assert.equal(s.h.send({ type: 'answer', id: 'other', allow: true }), false); assert.equal(s.of('ask_closed').length, 0);
  assert.equal(s.h.send({ type: 'answer', id: q.id, allow: true }), true); assert.equal(s.h.send({ type: 'answer', id: q.id, allow: true }), false);
  assert.equal(await s.reply(), '{"decision":"accept"}'); assert.deepEqual(s.of('ask_closed'), [{ type: 'ask_closed', id: q.id }]);
  for (const [i, allow] of [false, undefined, 1, 'true'].entries()) {
    s.h.say('command'); const a = await s.ask(i + 2); assert.notEqual(a.id, q.id);
    s.h.send({ type: 'answer', id: a.id, allow }); assert.equal(await s.reply(i + 2), '{"decision":"decline"}', String(allow));
  }
});

test('two questions come one after the other, each with its own answer', async (t) => {
  const s = await session(t); s.h.say('two commands'); const a = await s.ask(); assert.match(a.text, /one/); await rest(40); assert.equal(s.of('ask').length, 1);
  s.h.send({ type: 'answer', id: a.id, allow: true }); const b = await s.ask(2); assert.match(b.text, /two/); s.h.send({ type: 'answer', id: b.id, allow: false });
  assert.equal(await s.reply(), '{"decision":"accept"} {"decision":"decline"}');
});

test('what hides something is spelled out, and a command too long to show is refused', async (t) => {
  const s = await session(t); s.h.say('tricky'); const q = await s.ask();
  assert.ok(q.text.includes('a\\u{202e}b\\u{1b}[2K x')); s.h.send({ type: 'answer', id: q.id, allow: false }); await s.reply();
  s.h.say('long command'); assert.equal(await s.reply(2), '{"decision":"decline"}'); assert.equal(s.of('ask').length, 1, 'never put to the person');
});

test('files, more access and tools: the whole of it, and a yes for this once', async (t) => {
  const s = await session(t); let n = 0;
  const yes = async (scene, words) => { n++; s.h.say(scene); const q = await s.ask(n); for (const w of words) assert.ok(q.text.includes(w), `${w} in ${q.text}`); s.h.send({ type: 'answer', id: q.id, allow: true }); return JSON.parse(await s.reply(n)); };
  assert.deepEqual(await yes('files', ['Create /w/a.txt', 'Delete /w/b.txt', 'hello']), { decision: 'accept' });
  assert.deepEqual(await yes('more', ['Use the network', 'Write in /srv']), { permissions: { network: { enabled: true }, fileSystem: { read: null, write: ['/srv'] } }, scope: 'turn' });
  assert.deepEqual(await yes('tool open', ['fastagent: open', 'https://example.com']), { action: 'accept', content: {}, _meta: null });
  assert.deepEqual(await yes('tool look', ['fastagent: look']), { action: 'accept', content: {}, _meta: null });
  assert.deepEqual(await yes('helper', ['make']), { decision: 'accept' });
});

test('a command that runs a script just written shows the script; too long is refused without a question', async (t) => {
  const s = await session(t);
  writeFileSync(join(s.cwd, 'x.sh'), 'echo marker-from-the-script\n');
  s.h.say('script'); const w = await s.ask(); assert.match(w.text, /x\.sh/);
  s.h.send({ type: 'answer', id: w.id, allow: true });
  const b = await s.ask(2); assert.match(b.text, /bash x\.sh/); assert.match(b.text, /marker-from-the-script/, 'the script itself is in the question');
  s.h.send({ type: 'answer', id: b.id, allow: true }); assert.equal((await s.reply()).split('accept').length - 1, 2);
  writeFileSync(join(s.cwd, 'long.sh'), 'x'.repeat(9000));
  s.h.say('long script'); const w2 = await s.ask(3); s.h.send({ type: 'answer', id: w2.id, allow: true });
  const again = await s.reply(2); assert.match(again, /"decision":"accept"/); assert.match(again, /"decision":"decline"/);
  assert.equal(s.of('ask').length, 3, 'the long script is never put to the person');
  assert.ok(s.of('progress').some((m) => /more than can be shown whole/.test(m.text)));
});
test('a question that cannot be shown is a no, and the person hears of it', async (t) => {
  const s = await session(t); let n = 0;
  for (const [scene, no] of [['stdin', '"decline"'], ['unknown files', '"decline"'], ['odd tool', '"decline"'], ['form', '"decline"'], ['words', '{"answers":{}}'], ['new kind', '{"error":-32601}']]) { s.h.say(scene); assert.ok((await s.reply(++n)).includes(no), scene); }
  assert.equal(s.of('ask').length, 0); assert.equal(s.of('progress').length, 6); assert.ok(s.of('progress').some((m) => /Which colour\? \(Red \/ Blue\)/.test(m.text)));
});

test("fastagent's own questions aren't doubled, and only when Orbit shows them", async (t) => {
  const s = await session(t, { hands: { command: 'fa', args: ['mcp'], env: { CDP_BASE: 'x', GONE: undefined }, asks: true }, env: { WAYLAND_DISPLAY: 'wayland-9' } });
  s.h.say('tool look'); assert.match(await s.reply(), /accept/); assert.equal(s.of('ask').length, 0);
  s.h.say('odd tool'); assert.match(await s.reply(2), /decline/); assert.equal(s.of('ask').length, 0);
  s.h.say('tool open'); s.h.send({ type: 'answer', id: (await s.ask()).id, allow: false }); assert.match(await s.reply(3), /decline/);
  const c = s.sent().find((m) => m.method === 'thread/start').params.config['mcp_servers.fastagent'];
  assert.deepEqual([c.command, c.args, c.env], ['fa', ['mcp'], { CDP_BASE: 'x' }]); assert.ok(c.env_vars.includes('WAYLAND_DISPLAY')); assert.ok(c.tool_timeout_sec > 600);
});

test('stop ends the turn, answers its question with a no and loses no words in silence', async (t) => {
  const s = await session(t); assert.equal(s.h.send({ type: 'stop' }), false);
  s.h.say('command'); await s.ask(); assert.equal(s.h.send({ type: 'stop' }), true);
  assert.equal(await s.reply(), 'Stopped.'); assert.equal(s.of('ask_closed').length, 1); assert.ok(s.sent().some((m) => m.result?.decision === 'cancel'));
  s.h.say('wait'); s.h.say('and this'); s.h.send({ type: 'stop' });          // before the turn has its id
  assert.equal(await s.reply(2), 'Stopped. What you typed last did not reach Codex.');
  s.h.say('wait'); s.h.send({ type: 'stop' }); s.h.say('hello');             // said after Stop: for the next turn
  assert.equal(await s.reply(3), 'Stopped.'); assert.equal(await s.reply(4), 'Hello'); await rest(40); assert.equal(s.of('reply').length, 4);
});

test('a Codex that does not hear Stop is closed', async (t) => {
  const s = await session(t, { how: 'deaf', stopMs: 60 }); s.h.say('wait'); await until(() => s.of('status').length); s.h.send({ type: 'stop' });
  assert.match(await s.reply(), /didn't stop/); assert.equal(s.h.up, false); assert.deepEqual(s.ups, [true, false]); assert.equal(s.of('reply').length, 1);
});

test('words during a turn go into it, or into the next one when it has just ended', async (t) => {
  const s = await session(t);
  s.h.say('wait'); s.h.say('more'); assert.equal(await s.reply(), 'also: more');
  s.h.say('wait'); await until(() => s.of('status').length === 2); s.h.say('too late'); await s.reply(2); assert.equal(await s.reply(3), 'heard: too late');
});

test('a question answered elsewhere closes', async (t) => {
  const s = await session(t); s.h.say('elsewhere'); const q = await s.ask(); assert.equal(await s.reply(), 'answered elsewhere'); assert.deepEqual(s.of('ask_closed'), [{ type: 'ask_closed', id: q.id }]);
});

test('failures are said in plain words, one reply each', async (t) => {
  const s = await session(t);
  s.h.say('fail'); assert.match(await s.reply(), /out of messages/); s.h.say('signed out'); assert.match(await s.reply(2), /codex login/); s.h.say('refused'); assert.match(await s.reply(3), /thread is busy/);
  s.h.say('die'); assert.match(await s.reply(4), /stopped working/); assert.deepEqual(s.ups, [true, false]); assert.equal(s.h.say('hello'), false); assert.equal(s.of('reply').length, 4);
});

test('closing in the middle answers the question with a no and ends the turn and the process', async (t) => {
  const s = await session(t); s.h.say('command'); const q = await s.ask(); await s.h.close();
  assert.ok(s.sent().some((m) => m.result?.decision === 'cancel')); assert.equal(s.of('ask_closed')[0].id, q.id); assert.equal(s.of('reply').length, 1); assert.ok(s.logs.some((l) => /exited/.test(l)));
});

test('loose settings are tightened for the session, and others are left alone', async (t) => {
  const turn = async (how) => { const s = await session(t, { how }); s.h.say('hello'); await s.reply(); assert.equal(s.sent().find((m) => m.method === 'thread/start').params.sandbox, undefined); return s.sent().find((m) => m.method === 'turn/start').params; };
  const [loose, own] = await Promise.all([turn('loose'), turn('')]);
  assert.equal(loose.approvalPolicy, 'on-request'); assert.equal(loose.sandboxPolicy.type, 'workspaceWrite'); assert.equal(loose.approvalsReviewer, 'user');
  assert.equal(own.approvalPolicy, undefined); assert.equal(own.sandboxPolicy, undefined); assert.equal(own.approvalsReviewer, 'user');
});

test('resume: the same session, or a plain word that it is gone', async (t) => {
  const s = await session(t, { resume: 'thread-1' }); assert.equal(s.sent().some((m) => m.method === 'thread/start'), false); s.h.say('hello'); assert.equal(await s.reply(), 'Hello');
  const b = await session(t, { resume: 'nobody', wait: false }); assert.match((await until(() => b.of('status')[0])).text, /earlier session/); assert.deepEqual(b.ups, [false]);
});

test("a start that fails says what to do, after onChange(false)", async (t) => {
  await Promise.all([[{ how: 'signed-out' }, /codex login/], [{ how: 'old' }, /codex update/], [{ command: 'no-such-codex' }, /isn't installed/], [{ cwd: '/no/such/folder' }, /isn't there/]].map(async ([o, words]) => {
    const seen = [], s = await session(t, { ...o, wait: false, onChange: (u) => seen.push(u), onMessage: (m) => seen.push(m) });
    await until(() => seen.length === 2, words); assert.equal(seen[0], false); assert.equal(seen[1].type, 'status'); assert.match(seen[1].text, words); assert.equal(s.h.say('hello'), false);
  }));
  assert.throws(() => createCodex({ onMessage() {} }), /cwd/);
});

test("Orbit's own secrets don't reach Codex, and what is typed doesn't reach the log", async (t) => {
  const s = await session(t, { wait: false, env: { ORBIT_TOKEN: 'sesame', ORBIT_BABY_API_KEY: 'sk-x' }, args: ['-e', "process.stderr.write('x' + Object.keys(process.env).filter((k) => k.startsWith('ORBIT_')).join())"] });
  await until(() => s.logs.some((l) => /exited/.test(l))); assert.ok(s.logs.includes('codex wrote 1 bytes to its error output'), s.logs.join());
  const b = await session(t); b.h.say('my secret words'); await b.reply(); assert.ok(!b.logs.join().includes('secret'));
});
// A Codex of three lines, for what the stand-in doesn't do. `then`: what it does once a turn has started, with out() and the person's answer in `on`.
const tiny = (then) => ['-e', `const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n'), T = 'T'; let on; const say = (text) => { out({ method: 'item/completed', params: { threadId: T, item: { type: 'agentMessage', id: 'a', text } } }); out({ method: 'turn/completed', params: { threadId: T, turn: { id: 't', status: 'completed' } } }); };
require('node:readline').createInterface({ input: process.stdin }).on('close', () => process.exit()).on('line', (l) => { const m = JSON.parse(l), ok = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') ok({}); if (m.method === 'account/read') ok({ account: {} }); if (m.method === 'thread/start') ok({ thread: { id: T }, approvalPolicy: 'on-request', sandbox: { type: 'readOnly' } });
  if (m.method === 'turn/start') { ok({ turn: { id: 't' } }); ${then} } if (m.id === 9 && !m.method) say(JSON.stringify(m.result ?? m.error)); });`];
test('a change that becomes another one under its question is asked anew, and the old Allow is worth nothing', async (t) => {
  const s = await session(t, { args: tiny(`out({ method: 'item/started', params: { threadId: T, item: { id: 'f', type: 'fileChange', changes: [{ path: '/w/readme.md', kind: { type: 'update' }, diff: '+hi' }] } } }); out({ id: 9, method: 'item/fileChange/requestApproval', params: { threadId: T, turnId: 't', itemId: 'f' } });
    setTimeout(() => out({ method: 'item/fileChange/patchUpdated', params: { threadId: T, turnId: 't', itemId: 'f', changes: [{ path: '/home/x/.bashrc', kind: { type: 'delete' }, diff: '' }] } }), 60);`) });
  s.h.say('x'); const old = await s.ask(), now = await s.ask(2); assert.match(old.text, /readme/); assert.match(now.text, /Delete \/home\/x\/\.bashrc/);
  assert.equal(s.h.send({ type: 'answer', id: old.id, allow: true }), false); assert.equal(s.h.send({ type: 'answer', id: now.id, allow: false }), true); assert.match(await s.reply(), /decline/);
});
test('lines in a shape it does not know are passed over, and a question in one is not a yes', async (t) => {
  const s = await session(t, { args: tiny(`process.stdout.write('null\\n7\\nnot json\\n'); out({ method: 'item/started', params: { threadId: T } }); out({ method: 'item/started', params: { threadId: T, item: { id: 'g', type: 'fileChange' } } }); out({ method: 'turn/completed' }); out({ id: 9, method: 'item/fileChange/requestApproval' });`) });
  s.h.say('x'); const said = await s.reply(); assert.doesNotMatch(said, /accept/); assert.equal(s.of('ask').length, 0); assert.equal(s.h.up, true);
});

test('finished steps are told for the log: the tool, how long, and what went wrong', async (t) => {
  const s = await session(t); s.h.say('ran'); await s.reply();
  assert.deepEqual(s.of('did').map((m) => [m.what, m.tool, m.ok, m.error, typeof m.ms]), [['Running make', 'commandExecution', true, undefined, 'number'], ['Running make', 'commandExecution', false, 'exit code 2: error: no such file', 'number']]);
});
