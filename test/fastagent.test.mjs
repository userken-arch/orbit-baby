// Finding fastagent's program: only temporary folders, nothing is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fastagentServer, findFastagent } from '../dev/reference/fastagent.mjs';
import { createMcp } from '../dev/reference/mcp.mjs';

const EXE = process.platform === 'win32' ? 'fa.exe' : 'fa';
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'orbit-fa-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (...p) => { const f = join(root, ...p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ''); chmodSync(f, 0o755); return f; };
  const said = [], find = (env = {}, beside = 'none') => findFastagent({ env, beside: join(root, beside), warn: (m) => said.push(m) });
  return { root, file, said, find, build: (dir) => file(dir, 'rust', 'fa', 'target', 'release', EXE) };
}

test('the setting wins over PATH, and PATH over the checkout next door', (t) => {
  const { root, file, find, build } = setup(t);
  const own = file('own', 'my-fa'), onPath = file('bin', EXE), next = build('next'), other = build('other');
  const PATH = ['', '.', join(root, 'empty'), join(root, 'bin')].join(delimiter);
  assert.deepEqual(find({ ORBIT_BABY_FASTAGENT: own, PATH }, 'next'), { command: own, args: ['mcp'], from: 'ORBIT_BABY_FASTAGENT' });
  assert.equal(find({ ORBIT_BABY_FASTAGENT: join(root, 'other'), PATH }, 'next').command, other);
  assert.equal(find({ PATH }, 'next').command, onPath);
  assert.equal(find({}, 'next').command, next);
});
test('a setting that points at nothing is an error, not another copy', (t) => {
  const { root, find, build } = setup(t); build('next');
  assert.throws(() => find({ ORBIT_BABY_FASTAGENT: join(root, 'gone') }, 'next'), /ORBIT_BABY_FASTAGENT is .*gone/);
});
test('a file that cannot run, or a folder called fa, is passed over', { skip: process.platform === 'win32' }, (t) => {
  const { root, file, find } = setup(t);
  chmodSync(file('a', EXE), 0o644); mkdirSync(join(root, 'b', EXE), { recursive: true });
  const good = file('c', EXE);
  assert.equal(find({ PATH: ['a', 'b', 'c'].map((d) => join(root, d)).join(delimiter) }).command, good);
});
test('no built fa: the checkout\'s mcp-server.mjs, and it says so', (t) => {
  const { file, find, said } = setup(t); const old = file('next', 'mcp-server.mjs');
  assert.deepEqual(find({}, 'next').args, [old]);
  assert.equal(said.length, 1); assert.match(said[0], /no built fa in .*cargo build/);
});
test('nothing anywhere: the task fails with words that say what to do', async (t) => {
  const { find } = setup(t);
  await assert.rejects(createMcp({ command: () => find() }).connect(), /isn't installed.*PATH.*ORBIT_BABY_FASTAGENT/);
});
test('Orbit\'s copy never takes the chat socket', () => {
  assert.deepEqual(fastagentServer('http://x').env, { CDP_BASE: 'http://x', FASTAGENT_CHAT: '0', FASTAGENT_RISK: undefined, FASTAGENT_FILE_PICKERS: undefined });
});

test("the browser: Orbit's setting, then the person's fastagent setting, then the usual port", async () => {
  const { browserBase } = await import('../dev/reference/fastagent.mjs'); const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'orbit-br-')), of = (env) => browserBase(env, home, 'linux');
  assert.equal(of({}), 'http://127.0.0.1:9222'); mkdirSync(join(home, '.config/fastagent'), { recursive: true }); writeFileSync(join(home, '.config/fastagent/settings.json'), '{"browser":null}'); assert.equal(of({}), 'http://127.0.0.1:9222');
  writeFileSync(join(home, '.config/fastagent/settings.json'), '{"browser":"http://127.0.0.1:9223"}'); assert.equal(of({}), 'http://127.0.0.1:9223');
  assert.equal(of({ CDP_BASE: 'http://c' }), 'http://c'); assert.equal(of({ CDP_BASE: 'http://c', ORBIT_BABY_CDP_BASE: 'http://o' }), 'http://o'); rmSync(home, { recursive: true, force: true });
});
