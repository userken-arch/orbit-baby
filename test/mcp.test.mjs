import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createMcp } from '../dev/reference/mcp.mjs';
const fake = fileURLToPath(new URL('../dev/fake-mcp.mjs', import.meta.url));
const mcp = createMcp({ command: 'node', args: [fake] });
after(() => mcp.close());

test('connects once, lists tools, and matches answers to questions that overlap', async () => {
  const [a, b] = await Promise.all([mcp.connect(), mcp.connect()]);
  assert.equal(a, b);
  assert.equal(a.tools[0].name, 'echo'); assert.equal(a.instructions, 'be nice');
  const [slow, quick] = await Promise.all([mcp.call('echo', { text: 'slow', ms: 60 }), mcp.call('echo', { text: 'quick' })]);
  assert.equal(slow.text, 'slow'); assert.equal(quick.text, 'quick');
});
test('pictures come through; a tool that fails is an answer, an unknown tool an exception', async () => {
  assert.deepEqual(await mcp.call('picture'), { ok: true, outcome: null, text: '2x2', images: [{ data: 'AAAA', mimeType: 'image/png' }] });
  assert.deepEqual(await mcp.call('refuse').then(({ ok, outcome }) => ({ ok, outcome })), { ok: false, outcome: 'person_denied' });
  await assert.rejects(mcp.call('nope'), /unknown tool/);
});
test('a stopped task stops waiting; a server that dies fails its calls and is started again', async () => {
  const c = new AbortController(); setTimeout(() => c.abort(), 20);
  await assert.rejects(mcp.call('hang', {}, { signal: c.signal }), /aborted/);
  await assert.rejects(mcp.call('die'), /exited \(3\)/);
  assert.equal((await mcp.call('echo', { text: 'back' })).text, 'back');
});
test('a server that cannot start says so', async () => {
  await assert.rejects(createMcp({ command: '/no/such/thing' }).connect(), /couldn't start/);
});
