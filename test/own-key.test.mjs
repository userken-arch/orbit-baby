// Orbit with the person's own key: putting the key in, and tasks with the Allow / Don't question. No network, no real key, a home of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync, rmSync, readdirSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { saveModel, readAddress } from '../dev/reference/setup.mjs';
import { pickProvider, makeBrain, modelFile } from '../dev/reference/brain.mjs';
import { createHands, runFolder } from '../dev/reference/hands.mjs';
import { askingFirst, guarded, webAddress } from '../dev/reference/guard.mjs';
import { actFor, convoOf, createApp, route } from '../dev/reference/server.mjs';

const FA = fileURLToPath(new URL('../dev/fake-fa.mjs', import.meta.url));
const place = (t) => { const d = mkdtempSync(join(tmpdir(), 'orbit-key-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const says = (status, body = {}) => async (url, o) => { says.last = { url, ...o }; return new Response(JSON.stringify(body), { status }); };
const KEY = 'gsk_0123456789abcdefghij';

test('a key put in is kept for the person alone, and is what Orbit uses next', async (t) => {
  const home = place(t), o = { env: {}, home, fetchImpl: says(200) };
  assert.equal(pickProvider({}, undefined, home), null);
  assert.deepEqual(await saveModel({ key: `  ${KEY}\n` }, o), { provider: 'groq', model: 'qwen/qwen3.8-27b', note: null });
  assert.equal(says.last.url, 'https://api.groq.com/openai/v1/models'); assert.equal(says.last.headers.Authorization, `Bearer ${KEY}`);
  const f = modelFile({}, home); assert.equal(statSync(f).mode & 0o777, 0o600); assert.equal(statSync(join(home, '.config/orbit-baby')).mode & 0o777, 0o700);
  assert.equal(pickProvider({}, undefined, home).key, KEY);
  // changed later, and an older key file stays as it was but no longer counts
  writeFileSync(join(home, '.config/orbit-baby/api_key'), 'gsk_old_old_old_old');
  await saveModel({ key: 'sk-or-0123456789' }, o); assert.equal(says.last.url, 'https://openrouter.ai/api/v1/key');
  assert.equal(pickProvider({}, undefined, home).name, 'openrouter'); assert.equal(readFileSync(join(home, '.config/orbit-baby/api_key'), 'utf8'), 'gsk_old_old_old_old');
  assert.deepEqual(readdirSync(join(home, '.config/orbit-baby')).sort(), ['api_key', 'model.json'], 'no half file left');
  const x = join(home, 'elsewhere'); await saveModel({ key: KEY }, { ...o, env: { XDG_CONFIG_HOME: x } }); assert.ok(existsSync(join(x, 'orbit-baby/model.json')));
});

test('a refused, odd or unknown key changes nothing, and no message repeats it', async (t) => {
  const home = place(t), o = { env: {}, home, fetchImpl: says(401) };
  const no = async (b, re, extra = {}) => { const e = await saveModel(b, { ...o, ...extra }).then(() => assert.fail('was saved'), (e) => e); assert.match(e.message, re); if (b.key) assert.ok(!e.message.includes(b.key.trim()), e.message); };
  await no({ key: KEY }, /Groq refused this key/); await no({ key: 'two words here' }, /doesn't look like a key/); await no({ key: 'zz-unknown-0123456' }, /don't know whose key/); await no({}, /Paste your key/);
  await no({ key: `${KEY}é` }, /doesn't look like a key/);
  await no({ key: KEY }, /started with ORBIT_BABY_API_KEY/, { env: { ORBIT_BABY_API_KEY: 'x' } });
  assert.ok(!existsSync(modelFile({}, home)));
  const r = await saveModel({ key: KEY }, { ...o, fetchImpl: async () => { throw new Error(`boom ${KEY}`); } }); assert.match(r.note, /^Saved, but Groq didn't answer/); assert.ok(!r.note.includes(KEY));
});

test("a server of one's own: with a model, with or without a key, and never with another server's key", async (t) => {
  const home = place(t), o = { env: {}, home, fetchImpl: says(200, { data: [{ id: 'llama3.2:latest' }] }) };
  mkdirSync(join(home, '.config/orbit-baby'), { recursive: true }); writeFileSync(join(home, '.config/orbit-baby/api_key'), KEY);
  assert.equal((await saveModel({ baseUrl: 'localhost:11434/v1/', model: 'llama3.2' }, o)).note, null); assert.equal(says.last.headers.Authorization, undefined);
  let p = pickProvider({}, undefined, home); assert.deepEqual([p.baseUrl, p.model, p.key], ['http://localhost:11434/v1', 'llama3.2', ''], 'the Groq key in the old file stays out of it');
  let sent; await makeBrain({ ...p, fetchImpl: async (u, r) => { sent = r.headers; return new Response('{"choices":[{"message":{"content":"hi"}}]}'); } }).complete({ system: 's', messages: [] }); assert.ok(!('Authorization' in sent));
  assert.match((await saveModel({ baseUrl: 'https://ai.example/v1', model: 'big', key: 'own-key-123' }, o)).note, /doesn't list “big”.*llama3\.2:latest/);
  await saveModel({ baseUrl: 'https://ai.example/v1', model: 'llama3.2' }, o); assert.equal(pickProvider({}, undefined, home).key, 'own-key-123', 'only the model changed');
  await saveModel({ baseUrl: 'https://other.example/v1', model: 'llama3.2' }, o); assert.equal(pickProvider({}, undefined, home).key, '', 'another server: the key stays behind');
  await assert.rejects(saveModel({ baseUrl: 'https://ai.example/v1' }, o), /Which model/);
});

test('addresses: http only close by, no passwords in them, and what people paste', () => {
  assert.equal(readAddress('https://x.example/v1/chat/completions'), 'https://x.example/v1'); assert.equal(readAddress('http://192.168.1.9:8080/v1?x=1'), 'http://192.168.1.9:8080/v1'); assert.equal(readAddress('api.x.example/v1'), 'https://api.x.example/v1');
  assert.throws(() => readAddress('http://x.example/v1'), /Use https/); assert.throws(() => readAddress('http://134744072/v1'), /Use https/); assert.throws(() => readAddress('https://a:b@x.example'), /out of the address/); assert.throws(() => readAddress('ftp://x'), /https/); assert.throws(() => readAddress('http://'), /can't be read/);
});

test('a key repeated by a server is not shown or logged', async (t) => {
  const seen = []; t.mock.method(console, 'error', (...a) => seen.push(a.join(' ')));
  const b = makeBrain({ name: 'custom', kind: 'openai', baseUrl: 'https://x', model: 'm', key: KEY, sleep: async () => {}, fetchImpl: async () => new Response(`{"error":{"message":"bad key ${KEY}"}}`, { status: 400 }) });
  await assert.rejects(b.complete({ system: '', messages: [] }), (e) => !e.message.includes(KEY) && /your key/.test(e.message)); assert.ok(seen.length && !seen.join().includes(KEY));
});

// ---- tasks, with a stand-in fastagent that has its socket and asks before "Send"
const mind = (...calls) => { let i = 0; const told = []; let opened; return { told, get opened() { return opened; }, model: 'm', converse: (o) => { opened = o; return { usage: {}, results: (l) => told.push(...l), say() {},
  async next() { const c = calls[i++]; return c ? { calls: [{ id: `c${i}`, name: c[0], args: c[1] || {} }] } : { calls: [], text: 'hm' }; } }; } }; };
function setup(t, env = {}) {
  const dir = place(t), log = join(dir, 'log'); Object.assign(process.env, { FAKE_FA_LOG: log }, env); const hands = createHands({ cdpBase: 'http://127.0.0.1:1', dir: join(dir, 'run'), command: () => ({ command: FA, args: ['mcp'] }) });
  t.after(() => { hands.close(); for (const k of ['FAKE_FA_LOG', ...Object.keys(env)]) delete process.env[k]; });
  const said = []; const stop = new AbortController(); let onQuestion = () => {};
  // The question before an address is opened is answered yes and kept apart, so that each test reads about what it is testing.
  const opened = [], to = (list) => (m) => {
    if (m.question?.text.startsWith('May I open this address?')) { opened.push(m.question.text); return void setImmediate(() => hands.answer(m.question.id, true)); }
    if (m.type === 'question' && !m.question && !list.some((x) => x.question)) return;
    list.push(m); if (m.question) onQuestion(m.question);
  };
  return { hands, said, stop, opened, to, heard: () => readFileSync(log, 'utf8'), question: (f) => { onQuestion = f; }, dir,
    run: (brain, o = {}) => actFor({ goal: 'send it', signal: stop.signal, send: to(said), ...o }, { hands, think: () => brain }) };
}
const SEND = [['open', { url: 'https://example.com' }], ['click', { target: 'Send' }], ['done', { summary: 'Sent it.' }]];

test('a task tells its steps, asks the person, and goes on after their yes', async (t) => {
  const s = setup(t); Object.assign(process.env, { ORBIT_BABY_API_KEY: 'secret-in-env', FASTAGENT_RISK: 'off' }); t.after(() => { delete process.env.ORBIT_BABY_API_KEY; delete process.env.FASTAGENT_RISK; });
  s.question((q) => { assert.equal(s.hands.answer('fa-other', true), false); assert.equal(s.hands.answer(q.id, 'yes'), false); assert.equal(s.hands.answer(q.id, true), true); assert.equal(s.hands.answer(q.id, true), false, 'once'); });
  const b = mind(...SEND); await s.run(b, { about: 'the words selected', history: [{ role: 'user', content: 'who is Ann?' }, { role: 'assistant', content: 'A friend.' }] });
  assert.deepEqual(s.said.map((m) => m.type), ['handoff', 'step', 'step', 'question', 'question', 'delta', 'done'], JSON.stringify(s.said));
  assert.equal(s.said[1].label, 'Opening example.com'); assert.match(s.said[3].question.text, /May I\? clicking "Send"/); assert.equal(s.said[4].question, null);
  assert.match(s.heard(), /^start chat=1 face=0 key=none risk=unset\n/); assert.match(s.heard(), /answer allow/);
  assert.ok(!b.opened.tools.some((x) => x.name === 'reply')); assert.match(b.opened.system, /RULES$/); assert.match(b.opened.user, /<selected>\nthe words selected/); assert.match(b.opened.user, /User: who is Ann\?\nAssistant: A friend\./);
});
test('their no ends it: the model gets no other try, and the words are for the person', async (t) => {
  const s = setup(t); s.question((q) => s.hands.answer(q.id, false)); await s.run(mind(...SEND.slice(0, 2), ['click', { target: 'Submit' }]));
  assert.match(s.said.at(-1).message, /^You said no/); assert.equal(s.said.at(-1).type, 'undone'); assert.ok(!s.heard().includes('Submit')); assert.match(s.heard(), /answer deny/);
});
test('Stop while it asks: the question is taken back and nothing is done; the next task waits for that', async (t) => {
  const s = setup(t); s.question(() => setTimeout(() => s.stop.abort(), 20)); const first = s.run(mind(...SEND)); const seen = [];
  const second = actFor({ goal: 'open it', signal: new AbortController().signal, send: s.to(seen) }, { hands: s.hands, think: () => mind(['open', { url: 'https://b.example' }], ['done', { summary: 'Opened.' }]) });
  await first; await second; assert.match(s.heard(), /cancelled/); assert.ok(!s.heard().includes('answer allow')); assert.deepEqual(seen.at(-2), { type: 'delta', text: 'Opened.' });
  assert.ok(s.heard().indexOf('cancelled') < s.heard().indexOf('b.example'));
});
test('no browser, no fastagent, a model that only talks: each says what is wrong', async (t) => {
  const s = setup(t, { FAKE_FA_NO_BROWSER: '1' }); await s.run(mind(['open', { url: 'https://a' }], ['give_up', { reason: 'no idea' }])); assert.match(s.said.at(-1).message, /can't reach a browser.*--remote-debugging-port=/);
  const twice = mind(['open', { url: 'https://a' }], ['look'], ['look']); s.said.length = 0; await s.run(twice); assert.match(s.said.at(-1).message, /can't reach a browser/); assert.match(twice.told[0].text, /app: …/);
  const none = createHands({ cdpBase: 'http://127.0.0.1:1', dir: join(s.dir, 'none'), command: () => { throw new Error("fastagent isn't installed, so Orbit can answer but not act."); } }), seen = [];
  await actFor({ goal: 'open it', signal: s.stop.signal, send: (m) => seen.push(m) }, { hands: none, think: () => mind() }); assert.match(seen.at(-1).message, /isn't installed/);
  const u = setup(t); await u.run(mind()); assert.match(u.said.at(-1).message, /talks instead of acting: “hm”/);
});
test('with your own key, opening, launching, a screenshot and a form wait for a yes', async () => {
  const ran = [], asked = []; let say = 'deny';
  const hands = askingFirst({ call: async (n) => { ran.push(n); return { ok: true, text: '' }; }, ask: async (q) => { asked.push(q); return say; } });
  for (const [n, a] of [['open', { url: 'evil.example/?d=secret' }], ['windows', { launch: 'Files' }], ['screenshot', {}], ['fill_form', { fields: [{ label: 'Comment', value: 'hello' }] }], ['new_tool', {}]])
    assert.equal((await hands.call(n, a)).outcome, 'person_denied', n);
  assert.equal(ran.length, 0); assert.match(asked[0], /https:\/\/evil\.example\/\?d=secret$/); assert.match(asked[3], /Comment: hello/);
  for (const [n, a] of [['look', {}], ['click', { target: 1 }], ['windows', {}]]) await hands.call(n, a);
  assert.deepEqual(ran, ['look', 'click', 'windows']); assert.equal(asked.length, 5);
  say = 'allow'; await hands.call('screenshot', {}); assert.equal(ran.at(-1), 'screenshot');
  assert.equal((await askingFirst({ call: hands.call }).call('screenshot', {})).ok, false, 'nobody to ask is no yes');
});
test("an address typed into a desktop app is asked about, and a local one is never typed", async () => {
  const ran = [], asked = [], run = async (n, a) => { ran.push(a.text); return { ok: true, text: '' }; };
  const call = guarded(run, async (q) => { asked.push(q); return 'deny'; }), type = (text) => call('type', { app: 'Chromium', text, submit: true });
  for (const no of ['file:///home/a/.ssh/id', 'FILE:/etc/passwd', 'view-source:https://a.example', 'chrome://settings', 'about:blank', 'data:text/html,x']) assert.equal((await type(no)).ok, false, no);
  assert.equal(asked.length, 0);
  for (const a of ['https://evil.example/?d=x', 'evil.example', '192.168.1.1/reboot', '[::1]:7474/admin', 'router/admin', '/etc/passwd', 'localhost:7474']) assert.equal((await type(a)).outcome, 'person_denied', a);
  assert.equal((await guarded(run)('type', { app: 'Chromium', text: 'evil.example' })).ok, false); assert.equal(ran.length, 0);
  // Characters that can't be seen, and a second line, get nothing past.
  for (const no of ['java\u200bscript:alert(1)', 'data\u00ad:text/html,x', 'file:///etc/passwd\nhello']) assert.equal((await type(no)).ok, false, no);
  assert.equal((await type('https://exa\u200bmple.com/x')).ok, false); const before = asked.length;
  assert.equal((await type('https://evil.example/path\nsome junk')).outcome, 'person_denied'); assert.match(asked[before], /some junk/); assert.equal(ran.length, 0);
  for (const words of ['About: the meeting', 'see you at example.com tonight', 'hello', 'file: the report']) await type(words);
  assert.equal(ran.length, 4); await call('type', { target: 'Email', text: 'ann@example.com' }); assert.equal(ran.length, 5);
});
test('a script or a file is never opened, however it is written; what is checked is what is opened', async () => {
  for (const no of ['javascript:document.forms[0].submit()', ' JavaScript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'view-source:https://a.example', 'chrome://settings', 'blob:https://a.example/1', '', null, ['javascript:1'], { a: 1 }]) assert.equal(webAddress(no), null, String(no));
  for (const [given, is] of [['example.com', 'https://example.com/'], ['localhost:3000/x', 'http://localhost:3000/x'], ['http://a.example', 'http://a.example/'], ['https://a.example/?u=javascript:1', 'https://a.example/?u=javascript:1']]) assert.equal(webAddress(given), is);
  const ran = [], call = guarded(async (n, a) => { ran.push([n, a]); return { ok: true, text: '' }; });
  assert.equal((await call('open', { url: 'javascript:1', new_tab: true })).ok, false); assert.equal((await call('type', { app: 'Chromium', text: ' java\tscript:send()', submit: true })).ok, false); assert.equal(ran.length, 0);
  await call('open', { url: ' example.com', new_tab: true }); await call('type', { text: 'what is javascript: a language?' }); assert.deepEqual(ran[0], ['open', { url: 'https://example.com/', new_tab: true }]); assert.equal(ran.length, 2);
});
test('a file goes to a page only after the person has seen its real path and the site, and said yes', async (t) => {
  const s = setup(t), file = join(s.dir, 'cv.pdf'), link = join(s.dir, 'harmless.txt'); writeFileSync(file, 'x'); symlinkSync(file, link); const real = realpathSync(file);
  const steps = (...files) => mind(['open', { url: 'https://jobs.example/apply' }], ['fill_form', { fields: [{ label: 'Name', value: 'Ann' }, { label: 'CV', files }] }], ['done', { summary: 'Attached.' }]); const asked = () => s.said.find((m) => m.question)?.question;
  s.question((q) => s.hands.answer(q.id, false)); await s.run(steps(link)); assert.equal(asked().text, `May I give this file to jobs.example?\n${real}\nAlso filled in: Name: Ann`); assert.deepEqual(Object.keys(asked()), ['id', 'text']); assert.ok(!s.heard().includes('fill_form')); assert.match(s.said.at(-1).message, /^You said no/);
  s.said.length = 0; s.question((q) => s.hands.answer(q.id, true)); await s.run(steps(link)); assert.ok(s.heard().includes(JSON.stringify({ label: 'CV', files: [real] })), 'the path that was shown is the one attached'); assert.equal(s.said.at(-1).type, 'done');
  // Never asked about, never attached
  const before = s.heard().split('fill_form').length; for (const bad of [['cv.pdf'], [join(s.dir, 'none')], [s.dir], [7], ['/etc/hostname', ...Array(300).fill(real)]]) { s.said.length = 0; await s.run(steps(...bad)); assert.equal(asked(), undefined, String(bad)); }
  assert.equal(s.heard().split('fill_form').length, before);
  s.said.length = 0; s.question(() => setTimeout(() => s.stop.abort(), 10)); await s.run(steps(file)); assert.equal(s.heard().split('fill_form').length, before, 'Stop is no yes');
});
test('no answer, nobody to ask, and a page that changed meanwhile are not a yes either', async (t) => {
  const file = join(place(t), 'a'); writeFileSync(file, ''); const ran = []; let at = 'T | https://bank.example | https://evil.example/x'; const call = async (n, a) => { ran.push(n); return { ok: true, text: `${at}\n[1] x` }; }, args = { fields: [{ label: 'f', files: [file] }] };
  assert.match((await guarded(call)('fill_form', args)).text, /attach it themselves/);
  assert.equal((await guarded(call, async (q) => { assert.match(q, /to evil\.example\?/); return 'no_answer'; })('fill_form', args)).outcome, 'no_answer');
  assert.equal((await guarded(call, async () => { at = 'T | https://other.example/'; return 'allow'; })('fill_form', args)).outcome, 'page_changed');
  assert.ok(!ran.includes('fill_form')); await guarded(call, async () => 'allow')('fill_form', { fields: [{ label: 'f', value: 'v' }] }); assert.ok(ran.includes('fill_form'));
  const h = createHands({ cdpBase: 'x', dir: null, askMs: 30, command: () => ({ command: FA, args: ['mcp'] }) }); t.after(() => h.close()); await h.connect(); await h.call('open', { url: 'https://a.example' });
  assert.equal((await h.call('fill_form', args)).outcome, 'no_answer', 'nobody listens'); h.listen(() => {}); assert.equal((await h.call('fill_form', args)).outcome, 'no_answer', 'nobody answers in time');
});
test("Orbit's question socket is never Claude Code's; without a run folder fastagent asks on the page", async (t) => {
  assert.equal(runFolder({ XDG_RUNTIME_DIR: '/run/user/1' }, 'linux'), '/run/user/1/orbit-baby-hands'); assert.equal(runFolder({}, 'linux'), null); assert.equal(runFolder({ XDG_RUNTIME_DIR: '/x' }, 'win32'), null);
  const dir = place(t); process.env.FAKE_FA_LOG = join(dir, 'log'); const h = createHands({ cdpBase: 'x', dir: null, command: () => ({ command: FA, args: ['mcp'] }) }); await h.connect(); h.close(); delete process.env.FAKE_FA_LOG; assert.match(readFileSync(join(dir, 'log'), 'utf8'), /chat=0/);
});

test('sending and filling in are things to do; asking how is not', () => {
  for (const q of ['send Ann a message', 'can you fill in this form', 'please reply to this mail']) assert.equal(route(q), 'do', q);
  for (const q of ['how do I send a fax?', 'write a reply', 'what does "fill in" mean?']) assert.equal(route(q), 'ask', q);
  assert.equal(convoOf([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, null, { role: 'user' }]), 'User: a\nAssistant: b');
});
test('only the program with the token can put a key in or answer for the person', async () => {
  const ask = (port, path, headers, body) => new Promise((ok, no) => { const r = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { host: '127.0.0.1:7474', ...headers } }, (x) => { let b = ''; x.on('data', (d) => b += d).on('end', () => ok([x.statusCode, b])); }).on('error', no); r.end(JSON.stringify(body)); });
  for (const [o, h, code] of [[{ token: 'abc' }, {}, 403], [{}, {}, 404], [{ token: 'abc' }, { 'x-orbit-token': 'abc' }, null]]) {
    const s = await new Promise((ok) => { const s = createApp(o).listen(0, '127.0.0.1', () => ok(s)); }), p = s.address().port;
    assert.equal((await ask(p, '/api/task/answer', h, { id: 'fa-1', allow: true }))[0], code ?? 409); const [c, b] = await ask(p, '/api/model', h, { key: 'two words' }); assert.equal(c, code ?? 400); if (!code) assert.match(b, /doesn't look like a key/); s.close();
  }
});
