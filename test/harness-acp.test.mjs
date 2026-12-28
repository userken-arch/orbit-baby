// The ACP harness against a scripted stand-in (dev/fake-acp.mjs): no agent, no account, no quota.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS, createAcp, doing, question } from '../dev/reference/harness/acp.mjs';

const FAKE = fileURLToPath(new URL('../dev/fake-acp.mjs', import.meta.url));
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now(); for (;;) { const v = f(); if (v) return v; if (Date.now() - t > ms) throw new Error(`timed out: ${f}`); await nap(5); } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function withAgent(o, body) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orbit-acp-'))), file = join(dir, 'heard.log'), got = [], ups = [], logs = [];
  const { mode = '', env = {}, ready = true, ...rest } = o;
  const h = createAcp({ cwd: dir, command: process.execPath, args: [FAKE], env: { ...process.env, ...env, FAKE_LOG: file, FAKE_MODE: mode }, graceMs: 100, startMs: 5000,
    onMessage: (m) => got.push(m), onChange: (u) => ups.push(u), log: (t) => logs.push(t), ...rest });
  const heard = (method) => { let t = ''; try { t = readFileSync(file, 'utf8'); } catch {} return t.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => !method || m.method === method); };
  const of = (type) => got.filter((m) => m.type === type), replies = () => of('reply').map((m) => m.text);
  const turn = async (text) => { const n = replies().length; assert.equal(h.say(text), true); await until(() => replies().length > n); return replies().at(-1); };
  try { if (ready) await until(() => h.up); await body({ h, dir, got, ups, logs, heard, of, replies, turn }); }
  finally { await h.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('starts a session in the folder, with the hands, and offers no file or terminal access', () => withAgent({
  hands: { command: '/opt/fa', args: ['mcp'], env: { CDP_BASE: 'http://x', FASTAGENT_CHAT: '0', NOTHING: undefined } }, env: { ORBIT_TOKEN: 'secret', FASTAGENT_CHAT: '1' },
}, async ({ h, dir, ups, heard, logs, turn }) => {
  assert.equal(h.id, 'sess_1'); assert.deepEqual(ups, [true]);
  const [first] = heard(); assert.equal(first.cwd, dir); assert.deepEqual(first.env, [], "Orbit's token would let it answer its own questions");
  const init = heard('initialize')[0].params; assert.equal(init.protocolVersion, 1); assert.deepEqual(init.clientCapabilities, {});
  assert.deepEqual(heard('session/new')[0].params, { cwd: dir, mcpServers: [{ name: 'fastagent', command: '/opt/fa', args: ['mcp'], env: [{ name: 'CDP_BASE', value: 'http://x' }, { name: 'FASTAGENT_CHAT', value: '0' }] }] });
  assert.equal(await turn('files please'), '-32601 -32601');
  assert.equal(await turn('hello private words'), 'Hello ✓');
  assert.ok(logs.length && !/secret|private/.test(logs.join('\n')), 'the log holds neither what was typed nor what the agent printed');
}));

test('its last words are the reply; what came before is progress, and tools are a status', () => withAgent({}, async ({ got, turn, heard }) => {
  assert.equal(await turn('work on\nit "now"'), 'The answer.');
  assert.deepEqual(heard('session/prompt')[0].params, { sessionId: 'sess_1', prompt: [{ type: 'text', text: 'work on\nit "now"' }] });
  assert.deepEqual(got.filter((m) => m.type !== 'did').map((m) => `${m.type}: ${m.text}`), ['status: Thinking', 'status: Writing', 'progress: Let me look.', 'status: Using read', 'status: Reading notes.md', 'status: Writing',
    'progress: First thought.', 'status: Writing', 'reply: The answer.']);
}));

test('Allow is for this once; anything but true is a no; the question shows the real command', () => withAgent({}, async ({ h, of, turn, got }) => {
  for (const [allow, option] of [[true, 'once'], [false, 'reject'], ['true', 'reject'], [1, 'reject'], [undefined, 'reject']]) {
    const n = of('ask').length, done = turn('run it'); const a = await until(() => of('ask')[n]);
    assert.match(a.text, /^Let OpenCode run a command \(bash\)\?\n\nrm -rf \.\/build\\u\{202e\}\n/); assert.match(a.text, /"timeout": 5/); assert.match(a.text, /OpenCode calls it: Tidy up/);
    assert.equal(h.send({ type: 'answer', id: 'other', allow: true }), false);
    assert.equal(h.send({ type: 'answer', id: a.id, allow }), true); assert.equal(h.send({ type: 'answer', id: a.id, allow: true }), false, 'a question is answered once');
    assert.equal(await done, `got {"outcome":"selected","optionId":"${option}"}`);
  }
  assert.equal(new Set(of('ask').map((a) => a.id)).size, 5); assert.deepEqual(of('ask_closed').map((a) => a.id), of('ask').map((a) => a.id));
  assert.ok(got.every((m) => m.type !== 'ask' || typeof m.id === 'string'));
}));

test('a tool that runs code says which tools it uses; a no that ends the turn is said as one', () => withAgent({}, async ({ h, of, turn }) => {
  await turn('code'); assert.deepEqual(of('status').map((m) => m.text), ['Looking for a tool to use', 'Using fastagent: echo']);
  const done = turn('folder'); const a = await until(() => of('ask')[0]); assert.equal(a.text, 'Let OpenCode run a command (shell)?\n\nls', 'its own folder needs no saying');
  h.send({ type: 'answer', id: a.id, allow: false }); assert.equal(await done, 'You said no, so it stopped there.');
}));

test('one question at a time, each with its own answer', () => withAgent({}, async ({ h, of, turn }) => {
  const done = turn('two things'); await until(() => of('ask').length); await nap(50);
  assert.equal(of('ask').length, 1); assert.match(of('ask')[0].text, /one/);
  h.send({ type: 'answer', id: of('ask')[0].id, allow: false }); assert.match(of('ask')[1].text, /two/);
  h.send({ type: 'answer', id: of('ask')[1].id, allow: true }); assert.equal(await done, 'reject once');
}));

test('a step that changes under its question is asked anew, and the old answer is worth nothing', () => withAgent({}, async ({ h, of, turn }) => {
  const done = turn('changes'); await until(() => of('ask').length === 2);
  const [old, now] = of('ask'); assert.match(now.text, /rm -rf ~/); assert.deepEqual(of('ask_closed'), [{ type: 'ask_closed', id: old.id }]);
  assert.equal(h.send({ type: 'answer', id: old.id, allow: true }), false); h.send({ type: 'answer', id: now.id, allow: false }); assert.equal(await done, 'reject');
}));

test('what Orbit cannot allow once, or cannot show, is a no without a question', () => withAgent({}, async ({ of, turn }) => {
  assert.equal(await turn('always'), 'reject'); assert.match(of('progress')[0].text, /answer was no/);
  assert.equal(await turn('twoonce'), 'cancelled'); assert.equal(await turn('blank'), 'reject'); assert.equal(await turn('stranger'), 'cancelled');
  assert.deepEqual(of('ask'), []);
}));

test('a command that runs a script just written shows the script; too long is refused without a question', () => withAgent({}, async ({ h, dir, of, turn }) => {
  writeFileSync(join(dir, 'x.sh'), 'echo marker-from-the-script\n');
  const done = turn('script');
  const w = await until(() => of('ask')[0]); assert.match(w.text, /x\.sh/); h.send({ type: 'answer', id: w.id, allow: true });
  const b = await until(() => of('ask')[1]); assert.match(b.text, /bash x\.sh/); assert.match(b.text, /marker-from-the-script/, 'the script itself is in the question');
  h.send({ type: 'answer', id: b.id, allow: true }); assert.equal(await done, 'once once');
  writeFileSync(join(dir, 'long.sh'), 'x'.repeat(9000));
  const long = turn('longscript');
  const w2 = await until(() => of('ask')[2]); h.send({ type: 'answer', id: w2.id, allow: true });
  assert.equal(await long, 'once reject');
  assert.equal(of('ask').length, 3, 'the long script is never put to the person');
  assert.ok(of('progress').some((m) => /too long to show you whole/.test(m.text)));
  const coded = turn('scriptcode');
  const w3 = await until(() => of('ask')[3]); h.send({ type: 'answer', id: w3.id, allow: true });
  const c = await until(() => of('ask')[4]); assert.match(c.text, /bash x\.sh/); assert.match(c.text, /marker-from-the-script/, 'a script run from code is shown too');
  h.send({ type: 'answer', id: c.id, allow: true }); assert.equal(await coded, 'once once');
}));
test('a question the agent takes back is closed', () => withAgent({}, async ({ of, turn }) => {
  assert.equal(await turn('withdraw'), 'cancelled'); assert.equal(of('ask').length, 1); assert.deepEqual(of('ask_closed'), [{ type: 'ask_closed', id: of('ask')[0].id }]);
}));

test("fastagent's own questions aren't asked twice, only when Orbit shows them and the agent marks the tool itself", async () => {
  const hands = { command: '/opt/fa' };
  const go = (o, asked, reply) => withAgent(o, async ({ h, of, turn }) => {
    const done = turn('hands'); for (let i = 0; i < asked; i++) { const a = await until(() => of('ask')[i]); h.send({ type: 'answer', id: a.id, allow: false }); }
    assert.equal(await done, reply); assert.equal(of('ask').length, asked);
  });
  await go({ agent: 'gemini', hands: { ...hands, asks: true } }, 2, 'once reject reject');        // launching a program, and another server's click, are asked
  await go({ agent: 'gemini', hands }, 3, 'reject reject reject');
  await go({ agent: 'opencode', hands: { ...hands, asks: true } }, 3, 'reject reject reject');
});

test('Stop cancels the turn, says no to its question, and drops what was waiting, in words', () => withAgent({}, async ({ h, of, turn, heard, replies }) => {
  let done = turn('slow'); await until(() => of('status').length);
  assert.equal(h.say('and then this'), true); assert.equal(h.send({ type: 'stop' }), true); assert.equal(h.send({ type: 'stop' }), true);
  assert.equal(await done, 'Stopped. What you typed while it was working was not sent.'); assert.equal(of('progress').at(-1).text, 'Starting');
  done = turn('run'); const a = await until(() => of('ask')[0]); h.send({ type: 'stop' });
  assert.equal(await done, 'Stopped.'); assert.deepEqual(of('ask_closed'), [{ type: 'ask_closed', id: a.id }]);
  assert.equal(h.send({ type: 'stop' }), false, 'nothing to stop'); await nap(50);
  assert.equal(heard('session/cancel').length, 2); assert.equal(heard('session/prompt').length, 2); assert.equal(replies().length, 2);
  assert.equal(await turn('hello'), 'Hello ✓', 'and it goes on working');
}));

test('an agent that does not stop is closed', () => withAgent({ stopMs: 80 }, async ({ h, ups, replies, heard }) => {
  h.say('deaf'); await until(() => heard('session/prompt').length); h.send({ type: 'stop' }); await until(() => !h.up);
  assert.deepEqual(replies(), ["OpenCode didn't stop when asked, so I closed it."]); assert.deepEqual(ups, [true, false]); assert.equal(h.say('x'), false);
}));

test('a message while it works waits for a turn of its own', () => withAgent({}, async ({ h, of, replies, heard }) => {
  h.say('run'); h.say('hello'); h.say('limit'); const a = await until(() => of('ask')[0]); assert.equal(heard('session/prompt').length, 1);
  h.send({ type: 'answer', id: a.id, allow: true }); await until(() => replies().length === 3);
  assert.match(replies()[0], /once/); assert.equal(replies()[1], 'Hello ✓'); assert.equal(replies()[2], 'Half an ans\n\n(It stopped there: the answer reached its length limit.)');
}));

test('every turn ends with one reply, also when it fails or the agent dies', () => withAgent({}, async ({ h, of, turn, replies, ups }) => {
  assert.equal(await turn('odd'), "It stopped there and didn't say why."); assert.match(await turn('fail'), /couldn't finish: the model is on fire/);
  assert.match(await turn('signin'), /isn't signed in.*opencode auth login/);
  assert.equal(await turn('late'), 'Now'); await until(() => of('progress').some((m) => m.text === 'one more thing'));
  assert.equal(h.say('  '), false); assert.match(await turn('crash'), /stopped working/); assert.equal(h.up, false); assert.deepEqual(ups, [true, false]); assert.equal(replies().length, 5);
}));

test('goes back to an earlier session, without telling the old conversation again', async () => {
  await withAgent({ mode: 'load', resume: 'sess_1' }, async ({ h, heard, got, turn }) => {
    assert.equal(h.id, 'sess_1'); assert.equal(heard('session/load').length, 1); assert.equal(heard('session/new').length, 0); assert.deepEqual(got, []); assert.equal(await turn('hello'), 'Hello ✓');
  });
  await withAgent({ mode: 'resume', resume: 'sess_1' }, async ({ heard }) => assert.equal(heard('session/resume').length, 1));
  for (const [mode, resume, why] of [['load', 'sess_gone', /doesn't have that earlier session/], ['', 'sess_1', /can't go back to an earlier session/]])
    await withAgent({ mode, resume, ready: false }, async ({ h, of, ups }) => { await until(() => ups.length); assert.equal(h.up, false); assert.deepEqual(ups, [false]); assert.match(of('status')[0].text, why); });
});

test('a start that fails says why, and what to do', async () => {
  const cases = [[{ mode: 'signin' }, /isn't signed in/], [{ mode: 'die' }, /stopped working/], [{ mode: 'v2' }, /another version of the protocol/], [{ mode: 'mute', startMs: 100 }, /didn't start as expected/],
    [{ command: 'no-such-program-here' }, /isn't installed.*opencode\.ai/], [{ cwd: '/no/such/folder' }, /folder \/no\/such\/folder isn't there/]];
  for (const [o, why] of cases) await withAgent({ ...o, ready: false }, async ({ h, of, ups }) => { await until(() => of('status').length); assert.match(of('status')[0].text, why); assert.deepEqual(ups, [false]); assert.equal(h.say('hi'), false); });
  const none = { onMessage() {} };
  assert.throws(() => createAcp({ ...none })); assert.throws(() => createAcp({ ...none, cwd: 'here' })); assert.throws(() => createAcp({ ...none, cwd: '/tmp', agent: 'constructor' })); assert.throws(() => createAcp({ ...none, cwd: '/tmp', hands: { command: 'fa' } }));
});

test('close ends the turn, the agent and what the agent started, even an agent that will not go', async () => {
  for (const mode of ['child', 'stuck']) await withAgent({ mode }, async ({ h, heard, replies, of, ups }) => {
    const pids = heard().flatMap((m) => [m.started, m.child]).filter(Boolean); assert.ok(pids.every(alive));
    h.say('run'); await until(() => of('ask').length); await h.close();
    await until(() => !pids.some(alive)); assert.deepEqual(replies(), ['The session was closed.']); assert.equal(of('ask_closed').length, 1); assert.deepEqual(ups, [true, false]);
  });
});

test('the words of a question and a status', () => {
  const q = question({ kind: 'edit', content: [{ type: 'diff', path: '/a/one', oldText: 'x', newText: 'y'.repeat(9000) }, { type: 'diff', path: '/a/two', newText: 'z' }] }, 'Cursor');
  assert.equal(q.length, 3); assert.match(q[0], /^PART 1 OF 3\. Nothing[^]*Let Cursor change files\?\n\n\/a\/one\n\/a\/two\n\nIn \/a\/one\n- x\n\+ yyy/); assert.match(q[2], /^PART 3 OF 3, THE LAST[^]*In \/a\/two\n\+ z$/);
  assert.equal(question({ kind: 'execute', rawInput: { command: 'x'.repeat(9000) } }, 'X'), false);
  assert.equal(question({}, 'X'), null); assert.equal(question({ rawInput: {} , kind: 'other' }, 'X'), null);
  assert.equal(question({ title: 'ls -la', kind: 'execute' }, 'Gemini CLI'), 'Let Gemini CLI run a command?\n\nGemini CLI calls it: ls -la');
  assert.equal(question({ rawInput: { command: 'ls', cwd: '/b', timeout: 5 } }, 'X', '/a'), 'Let X use a tool?\n\nIn the folder /b\n\nls\n\nWith: {\n "timeout": 5\n}');
  assert.equal(question({ name: 'execute', title: 'execute', rawInput: { code: 'a()\nb("c")' } }, 'X'), 'Let X use a tool (execute)?\n\na()\nb("c")');
  assert.equal(question({ rawInput: { cmd: ['rm', 'a b'] } }, 'X'), 'Let X use a tool?\n\n["rm","a b"]');
  assert.equal(doing({ rawInput: { command: 'npm  test\n' } }), 'Running npm test'); assert.equal(doing({ kind: 'edit', locations: [{ path: '/a/b.js' }] }), 'Editing b.js'); assert.equal(doing({}), 'Using a tool');
  assert.deepEqual(Object.values(AGENTS).map((a) => [a.command, ...a.args].join(' ')), ['opencode acp', 'gemini --acp', 'copilot --acp --stdio', 'cursor-agent acp']);
});

test('every finished step is told, with what went wrong, how long it took, and nothing the person typed', () => withAgent({}, async ({ h, of, turn }) => {
  assert.equal(h.model, 'fake/one');
  const done = turn('steps'); const q = await until(() => of('ask')[0]); await nap(120); assert.equal(h.send({ type: 'answer', id: q.id, allow: true }), true); await done;
  const did = of('did');
  assert.deepEqual(did.map((m) => [m.tool, m.ok, m.by, m.error]), [['shell', true, 'rule', undefined], ['shell', false, 'rule', 'exit code 3: ERROR: no tab of its own'], ['execute', false, 'rule', 'Error: click_name: 6 controls match "…"'],
    ['read', false, 'rule', 'File not found: x'], ['shell', true, 'you', undefined], ['shell', false, 'rule', 'not finished']]);
  assert.equal(did[0].what, 'Running fa type "…"'); assert.equal(did[2].what, 'Using fastagent: click');
  assert.ok(did.slice(0, 4).every((m) => m.ms >= 30 && m.ms < 2000 && m.waited === undefined), JSON.stringify(did));
  assert.ok(did[4].waited >= 100 && did[4].ms < 100, 'the wait for Allow is not its own time');
  assert.ok(!/secret|diary\b.*Dear|Bank/.test(JSON.stringify(did)));
}));

test("a step the person refused is told as refused", () => withAgent({}, async ({ h, of, turn }) => {
  const done = turn('run'); const q = await until(() => of('ask')[0]); h.send({ type: 'answer', id: q.id, allow: false }); await done;
  assert.deepEqual(of('did').map((m) => [m.by, m.ok]), [['refused', false]]);
}));

test("an agent with Orbit's hands is told once to use them and not the shell command", () => withAgent({ hands: { command: '/opt/fa', asks: true } }, async ({ turn, heard }) => {
  await turn('hello a'); await turn('hello b'); const [a, b] = heard('session/prompt').map((m) => m.params.prompt.map((p) => p.text));
  assert.equal(a.length, 2); assert.match(a[0], /never the `fastagent`/); assert.equal(a[1], 'hello a'); assert.deepEqual(b, ['hello b']);
}));

test('an answer that is only the reason it could not be done says so', () => withAgent({}, async ({ of, turn }) => {
  assert.match(await turn('fail'), /on fire/); assert.equal(of('reply')[0].failed, true); await turn('hello'); assert.equal(of('reply')[1].failed, undefined);
}));
test('OpenCode is told once how its models call the hands: the exact names and arguments', () => withAgent({
  hands: { command: '/opt/fa', args: [], asks: true, tools: [{ name: 'open', inputSchema: { properties: { url: {}, new_tab: {} }, required: ['url'] } }, { name: 'look' }] },
}, async ({ heard, turn }) => {
  await turn('hello'); await turn('hello'); const [first, second] = heard('session/prompt').map((m) => m.params.prompt);
  assert.match(first[0].text, /tools\.fastagent\.look\(\{\}\)`\. These are all of them: open\(\{ url, new_tab\? \}\), look\(\)\./); assert.equal(second.length, 1);
}));
