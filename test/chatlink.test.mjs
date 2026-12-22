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
    srv.send({ type: 'ask', id: '1', text: 'run ls?' });
    await until(() => got.length === 4);
    assert.deepEqual(got.slice(0, 3), [{ type: 'status', text: 'reading' }, { type: 'reply', text: 'hi' }, { type: 'reply', text: '✓' }]);
    assert.equal(got[3].type, 'status'); assert.match(got[3].text, /run ls\?.*answer it in Claude Code/);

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
