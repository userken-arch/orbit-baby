// The bridge against a stand-in Telegram and a stand-in Orbit server: nothing leaves this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { phoneFor, serveHands } from '../dev/reference/harness/index.mjs';
import { pair, pieces, startTelegram } from '../dev/reference/telegram.mjs';

const listen = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)));
const body = async (req) => { let b = ''; for await (const d of req) b += d; return JSON.parse(b || '{}'); };
async function until(f) { for (let i = 0; i < 300; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } assert.fail('it never happened'); }

async function fakeTelegram(t) {
  const queue = [], calls = []; let id = 0, update = 0;
  const server = createServer(async (req, res) => {
    const method = req.url.split('/').pop(), b = await body(req);
    let result = true;
    if (method === 'getUpdates') { if (!queue.length) await new Promise((r) => setTimeout(r, 20)); result = queue.splice(0); }
    else calls.push({ method, ...b });
    if (method === 'sendMessage') result = { message_id: ++id };
    res.end(JSON.stringify({ ok: true, result }));
  });
  const url = await listen(server); t.after(() => { server.closeAllConnections(); server.close(); });
  return { url, calls, sent: () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.text),
    write: (text, from = 7, date = Date.now() / 1000) => queue.push({ update_id: ++update, message: { text, date, chat: { id: from, type: 'private' }, from: { id: from } } }),
    press: (data, from = 7) => queue.push({ update_id: ++update, callback_query: { id: String(update), data, from: { id: from }, message: { chat: { id: from } } } }) };
}
async function fakeOrbit(t) {
  const asked = [], answers = []; let open = null;
  const server = createServer(async (req, res) => {
    const b = await body(req);
    if (req.url === '/api/task/answer') { answers.push(b); res.end('{}'); open?.write('{"type":"question","question":null}\n{"type":"delta","text":"all done"}\n{"type":"done"}\n'); return open?.end(); }
    asked.push(b);
    if (b.q === 'long change') { open = res; return res.write('{"type":"question","question":{"id":"brain:1","text":"PART 1 OF 2","who":"Claude Code","more":true}}\n'); }
    if (b.q === 'risky') { open = res; return res.write('{"type":"question","question":{"id":"brain:1","text":"Delete it?","who":"Claude Code"}}\n'); }
    if (b.q === 'slow') return res.write('{"type":"step","label":"Looking"}\n');
    res.end('{"type":"delta","text":"hi "}\n{"type":"delta","text":"there"}\n{"type":"done"}\n');
  });
  const url = await listen(server); t.after(() => { server.closeAllConnections(); server.close(); });
  return { url, asked, answers };
}
async function bridge(t) {
  const tg = await fakeTelegram(t), orbit = await fakeOrbit(t);
  const b = startTelegram({ token: 't', chat: 7, base: orbit.url, secret: 's', api: tg.url, log: () => {}, retryMs: 10 }); t.after(() => b.stop());
  return { tg, orbit };
}

test('a message is asked and the answer comes back; strangers and old messages are not carried out', async (t) => {
  const { tg, orbit } = await bridge(t);
  tg.write('rm everything', 8); tg.write('from last night', 7, 1); tg.write('hello');
  await until(() => tg.sent().includes('hi there'));
  assert.deepEqual(orbit.asked.map((a) => a.q), ['hello']);
  assert.equal(orbit.asked[0].act, true);
  assert.match(tg.sent()[0], /I was off/);
  assert.ok(tg.calls.every((c) => c.chat_id === undefined || c.chat_id === 7));
});

test("a question gets buttons; only the paired person's press answers it, once", async (t) => {
  const { tg, orbit } = await bridge(t);
  tg.write('risky');
  const q = await until(() => tg.calls.find((c) => c.reply_markup));
  const [allow] = q.reply_markup.inline_keyboard[0];
  tg.press(allow.callback_data, 8); tg.press('a:nothing');
  await until(() => tg.calls.some((c) => c.method === 'answerCallbackQuery'));
  assert.equal(orbit.answers.length, 0);
  tg.press(allow.callback_data);
  await until(() => tg.sent().includes('all done'));
  tg.press(allow.callback_data);
  await until(() => tg.calls.filter((c) => c.method === 'answerCallbackQuery').length === 3);
  assert.deepEqual(orbit.answers, [{ id: 'brain:1', allow: true }]);
});

test('a part of a long change says Next part, not Allow', async (t) => {
  const { tg, orbit } = await bridge(t); tg.write('long change');
  const q = await until(() => tg.calls.find((c) => c.reply_markup)); assert.deepEqual(q.reply_markup.inline_keyboard[0].map((b) => b.text), ['Next part', "Don't"]);
  tg.press(q.reply_markup.inline_keyboard[0][0].callback_data); await until(() => orbit.answers.length);
  await until(() => tg.calls.some((c) => c.method === 'editMessageText' && /The next part is below/.test(c.text)));
});

test('/stop cuts the line, and one thing runs at a time', async (t) => {
  const { tg, orbit } = await bridge(t);
  tg.write('slow');
  await until(() => tg.sent().includes('… Looking'));
  tg.write('another');
  await until(() => tg.sent().some((s) => s.startsWith('Still on')));
  tg.write('/stop');
  await until(() => tg.sent().includes('Stopped.'));
  assert.equal(orbit.asked.length, 1);
});

test('the real server, started as the app starts it, reads the pairing and takes the requests', async (t) => {
  const tg = await fakeTelegram(t), home = mkdtempSync(join(tmpdir(), 'orbit-tg-'));
  mkdirSync(join(home, 'orbit-baby'));
  writeFileSync(join(home, 'orbit-baby', 'telegram.json'), JSON.stringify({ token: 't', chat: 7, api: tg.url }));
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, ORBIT_BABY_PORT: '0', ORBIT_BABY_INSIDE: '1' };
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dev/reference/server.mjs', import.meta.url))], { env, stdio: ['pipe', 'ignore', 'inherit'] });
  t.after(() => { child.kill(); rmSync(home, { recursive: true, force: true }); });
  child.stdin.write('secret\n');
  tg.write('hello');
  const said = await until(() => tg.sent()[0]);
  assert.match(said, /No API key/);
});

test('pairing needs the code, from a private chat', async (t) => {
  const tg = await fakeTelegram(t);
  tg.write('000000', 8); tg.write('123456', 7);
  assert.equal(await pair({ token: 't', code: '123456', api: tg.url }), 7);
});

test('long answers go in pieces', () => {
  const p = pieces('a'.repeat(9000));
  assert.deepEqual(p.map((x) => x.length), [4000, 4000, 1000]);
});

test('a screenshot goes to the paired chat, and only the words of it go back to the agent', async (t) => {
  const got = [], server = createServer(async (req, res) => { let b = ''; for await (const d of req) b += d; if (!req.url.endsWith('getUpdates')) got.push([req.url.split('/').pop(), b]); else await new Promise((r) => setTimeout(r, 20)); res.end(JSON.stringify({ ok: true, result: [] })); });
  const url = await listen(server); t.after(() => { server.closeAllConnections(); server.close(); });
  const b = startTelegram({ token: 't', chat: 7, base: url, secret: 's', api: url, log: () => {} }); t.after(() => b.stop());
  const line = new PassThrough(), said = []; line.write = (l) => { said.push(JSON.parse(l)); return true; };
  const asked = [], hands = { connect: async () => ({ tools: [{ name: 'screenshot' }] }), call: async (name, args) => { asked.push([name, args]); return { ok: true, text: '', images: [{ data: Buffer.from('PNG!').toString('base64'), mimeType: 'image/png' }] }; } };
  serveHands(line, hands, { allowed: () => true }); phoneFor(b.photo); t.after(() => phoneFor(null));
  line.emit('data', '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"send_screenshot_to_phone","arguments":{}}}\n');
  await until(() => said.length === 2);
  assert.ok(said.find((m) => m.id === 1).result.tools.some((x) => x.name === 'send_screenshot_to_phone'));
  assert.deepEqual(said.find((m) => m.id === 2).result.content, [{ type: 'text', text: "Sent to the person's phone." }]);
  assert.deepEqual(asked, [['screenshot', {}]]);
  assert.equal(got[0][0], 'sendPhoto'); assert.match(got[0][1], /name="chat_id"\r\n\r\n7\r\n/); assert.match(got[0][1], /PNG!/);
});

test('an unknown tool is told the real names, and fastagent is never called', async (t) => {
  const line = new PassThrough(), said = []; line.write = (l) => { said.push(JSON.parse(l)); return true; };
  const asked = []; let names = ['look', 'click', 'screenshot'];
  const hands = { connect: async () => ({ tools: names.map((name) => ({ name })) }), call: async (name, args) => { asked.push([name, args]); return { ok: true, text: '', images: [] }; } };
  serveHands(line, hands, { allowed: () => true }); t.after(() => phoneFor(null));
  const reply = async (id) => until(() => said.find((m) => m.id === id));
  const call = (id) => line.emit('data', JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'nope', arguments: {} } }) + '\n');
  call(1); let m = await reply(1); const text1 = m.result.content[0].text;
  assert.equal(m.result.isError, true); assert.match(text1, /There is no such tool/); assert.match(text1, /look, click, screenshot/); assert.doesNotMatch(text1, /send_screenshot_to_phone/);
  phoneFor(async () => {}); call(2); m = await reply(2); assert.match(m.result.content[0].text, /look, click, screenshot, send_screenshot_to_phone/);
  names = ['look', 'click']; call(3); m = await reply(3); assert.doesNotMatch(m.result.content[0].text, /send_screenshot_to_phone/);
  assert.deepEqual(asked, []);
});

test('a call outside a turn is refused with a next step, and fastagent is never reached', async (t) => {
  const line = new PassThrough(), said = []; line.write = (l) => { said.push(JSON.parse(l)); return true; };
  let connects = 0; const asked = [];
  const hands = { connect: async () => { connects++; return { tools: [{ name: 'look' }] }; }, call: async (name, args) => { asked.push([name, args]); return { ok: true, text: '', images: [] }; } };
  serveHands(line, hands, { allowed: () => false }); t.after(() => phoneFor(null));
  line.emit('data', '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look","arguments":{}}}\n');
  const m = await until(() => said.find((x) => x.id === 1)), text = m.result.content[0].text;
  assert.equal(m.result.isError, true); assert.equal(m.result.structuredContent.outcome, 'cancelled');
  assert.match(text, /Not done: the person has stopped this/); assert.match(text, /Stop here and wait for the person to ask again; do not retry\./);
  assert.deepEqual([connects, asked], [0, []]);
});

test('an unknown method names the real methods, and fastagent is never reached', async (t) => {
  const line = new PassThrough(), said = []; line.write = (l) => { said.push(JSON.parse(l)); return true; };
  let connects = 0; const asked = [];
  const hands = { connect: async () => { connects++; return { tools: [{ name: 'look' }] }; }, call: async (name, args) => { asked.push([name, args]); return { ok: true, text: '', images: [] }; } };
  serveHands(line, hands, { allowed: () => true }); t.after(() => phoneFor(null));
  line.emit('data', '{"jsonrpc":"2.0","id":1,"method":"bogus"}\n');
  const m = await until(() => said.find((x) => x.id === 1));
  assert.equal(m.error.code, -32601); assert.match(m.error.message, /Method not found\. Use initialize, ping, tools\/list, or tools\/call\./);
  assert.deepEqual([connects, asked], [0, []]);
});

test('a turn stopped before the call is refused with a next step, and no tool is called', async (t) => {
  const line = new PassThrough(), said = []; line.write = (l) => { said.push(JSON.parse(l)); return true; };
  const asked = []; let open = true;
  const hands = { connect: async () => { open = false; return { tools: [{ name: 'look' }] }; }, call: async (name, args) => { asked.push([name, args]); return { ok: true, text: '', images: [] }; } };
  serveHands(line, hands, { allowed: () => open }); t.after(() => phoneFor(null));
  line.emit('data', '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look","arguments":{}}}\n');
  const m = await until(() => said.find((x) => x.id === 1)), text = m.result.content[0].text;
  assert.equal(m.result.isError, true); assert.equal(m.result.structuredContent.outcome, 'cancelled');
  assert.match(text, /Stopped\. Do not try again in this turn; wait for the person to ask again\./);
  assert.deepEqual(asked, []);
});

test('a picture that cannot be taken names the next step, and is tried only once per call', async (t) => {
  const line = new PassThrough(), said = []; line.write = (l) => { said.push(JSON.parse(l)); return true; };
  const asked = []; let failure = { ok: false, text: '', images: [], outcome: 'person_denied' };
  const hands = { connect: async () => ({ tools: [{ name: 'screenshot' }] }), call: async (name, args) => { asked.push([name, args]); return failure; } };
  serveHands(line, hands, { allowed: () => true }); phoneFor(async () => {}); t.after(() => phoneFor(null));
  const call = (id) => line.emit('data', JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'send_screenshot_to_phone', arguments: {} } }) + '\n');
  call(1); let m = await until(() => said.find((x) => x.id === 1));
  assert.equal(m.result.structuredContent.outcome, 'person_denied');
  assert.match(m.result.content[0].text, /No picture could be taken\. Tell the person, and do not take another picture unless they ask again\./);
  failure = { ok: false, text: 'The person said no', images: [], outcome: 'person_denied' }; call(2); m = await until(() => said.find((x) => x.id === 2));
  assert.match(m.result.content[0].text, /The person said no\. Tell the person, and do not take another picture unless they ask again\./);
  assert.deepEqual(asked, [['screenshot', {}], ['screenshot', {}]]);
});
