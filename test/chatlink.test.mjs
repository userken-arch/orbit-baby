// Claude mode against the stand-in socket server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatLink } from '../dev/reference/chatlink.mjs';
import { linkEvents, state } from '../dev/reference/server.mjs';
import { fakeChat } from '../dev/fake-chat.mjs';

const until = async (f, ms = 3000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); } };

test('connects when the socket appears, talks both ways, notices it going, and comes back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-chat-')), path = join(dir, 's.sock');
  const got = [], ups = [];
  const link = createChatLink({ path, retryMs: 20, onMessage: (m) => got.push(m), onChange: (u) => ups.push(u) });
  let srv;
  try {
    assert.equal(link.say('anyone?'), false, 'nothing is sent, and it says so');
    srv = fakeChat(path); await srv.ready; await until(() => link.up);
    assert.equal(link.say('line one\nline "two" ✓'), true);
    await until(() => srv.heard.length);
    assert.deepEqual(srv.heard, [{ type: 'say', text: 'line one\nline "two" ✓' }]);

    srv.send({ type: 'status', text: 'reading' }); srv.send({ type: 'reply', text: 'hi' });
    srv.raw('not json\n{"type":"reply"}\n{"type":"other","text":"x"}\n');
    const b = Buffer.from('{"type":"reply","text":"✓"}\n');           // split inside the 3-byte ✓
    srv.raw(b.subarray(0, 25)); await new Promise((r) => setTimeout(r, 30)); srv.raw(b.subarray(25));
    srv.send({ type: 'ask', id: '1', text: 'run ls?' }); srv.send({ type: 'wait', id: 'w1', text: 'read this' }); srv.send({ type: 'ask_closed', id: '1' });
    await until(() => got.length === 6);
    assert.deepEqual(got.slice(0, 3), [{ type: 'status', text: 'reading' }, { type: 'reply', text: 'hi' }, { type: 'reply', text: '✓' }]);
    assert.deepEqual(got.slice(3), [{ type: 'ask', id: '1', text: 'run ls?' }, { type: 'wait', id: 'w1', text: 'read this' }, { type: 'ask_closed', id: '1' }]);
    // the person's buttons go back on the same line
    link.send({ type: 'answer', id: '1', allow: true }); link.send({ type: 'next', id: 'w1' }); link.send({ type: 'stop' });
    await until(() => srv.heard.length >= 4);
    assert.deepEqual(srv.heard.slice(-3), [{ type: 'answer', id: '1', allow: true }, { type: 'next', id: 'w1' }, { type: 'stop' }]);

    await srv.close(); await until(() => !link.up);
    srv = fakeChat(path); await srv.ready; await until(() => link.up);
    assert.deepEqual(ups, [true, false, true]);
  } finally { link.close(); await srv?.close(); rmSync(dir, { recursive: true, force: true }); }
  assert.ok(!existsSync(dir));
});

test("Claude Code's question is kept until it is answered or taken back, and goes with the connection", () => {
  linkEvents.onChange(true); linkEvents.onMessage({ type: 'ask', id: '1', text: 'x'.repeat(500) }); assert.equal(state.claude.ask.text.length, 500, 'whole');
  linkEvents.onMessage({ type: 'ask', id: '9', text: 'x'.repeat(5000) }); assert.equal(state.claude.ask.id, '1', 'too long to show: never put to the person');
  linkEvents.onMessage({ type: 'status', text: 'reading' }); linkEvents.onMessage({ type: 'ask_closed', id: 'other' }); assert.equal(state.claude.ask.id, '1');
  linkEvents.onMessage({ type: 'ask_closed', id: '1' }); assert.equal(state.claude.ask, null);
  linkEvents.onMessage({ type: 'ask', id: '2', text: 'send?' }); linkEvents.onChange(false); assert.deepEqual(state.claude, { up: false, ask: null });
});
