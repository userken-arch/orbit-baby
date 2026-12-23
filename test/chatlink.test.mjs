// Claude mode against the stand-in socket server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatLink } from '../chatlink.mjs';
import { chatAdd } from '../server.mjs';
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

test('the kept chat: a status is replaced by what follows; the orb gets a note only while the panel is closed', () => {
  const c = { chat: [], note: null };
  chatAdd(c, 'you', 'hello', true, 1); chatAdd(c, 'status', 'reading', false, 2);
  assert.deepEqual(c.note, { who: 'status', text: 'reading' });
  chatAdd(c, 'claude', 'done', false, 3);
  assert.deepEqual(c.chat.map((m) => m.who), ['you', 'claude']);
  assert.deepEqual(c.note, { who: 'claude', text: 'done' });
  chatAdd(c, 'claude', 'more', true, 4);
  assert.equal(c.note, null);
});
test("Claude's words while it works stay in the chat, and sit under the orb's current line", () => {
  const c = { chat: [], note: null };
  chatAdd(c, 'you', 'play it on spotify', true, 1);
  chatAdd(c, 'progress', "No Spotify app is installed, so I'm using the web player.", false, 2);
  assert.deepEqual(c.note, { who: 'status', text: "No Spotify app is installed, so I'm using the web player." });
  chatAdd(c, 'status', 'Opening open.spotify.com', false, 3);
  assert.deepEqual(c.note, { who: 'status', text: 'Opening open.spotify.com', said: "No Spotify app is installed, so I'm using the web player." });
  chatAdd(c, 'status', 'Clicking “Play”', false, 4);
  chatAdd(c, 'claude', 'Playing on Spotify.', false, 5);
  assert.deepEqual(c.chat.map((m) => m.who), ['you', 'progress', 'claude']);
  assert.deepEqual(c.note, { who: 'claude', text: 'Playing on Spotify.' });
  chatAdd(c, 'you', 'thanks', true, 6); chatAdd(c, 'status', 'Reading the page', false, 7);
  assert.deepEqual(c.note, { who: 'status', text: 'Reading the page' });       // last turn's words are gone
});
