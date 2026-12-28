import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLog, summary } from '../dev/reference/harness/log.mjs';

const temp = (t) => { const home = mkdtempSync(join(tmpdir(), 'orbit-baby-log-')); t.after(() => rmSync(home, { recursive: true, force: true })); return home; };
const at = () => new Date('2026-12-25T10:00:00.000Z');
const fileIn = (home, env = {}) => join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'orbit-baby', 'activity.jsonl');
const step = (what, by = 'you', mode = 'ask') => ({ agent: 'codex', mode, what, by });

test('add writes one cleaned JSON line at the state path, with 0700/0600', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at }), f = fileIn(home);
  assert.equal(log.add({ agent: '  codex\n x ', mode: 'ask', what: 'ran  a\tstep\u0001 here', by: 'you' }), true);
  const rows = readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows, [{ at: '2026-12-25T10:00:00.000Z', agent: 'codex x', mode: 'ask', what: 'ran a step\\u{1} here', by: 'you' }]);
  assert.equal(statSync(dirname(f)).mode & 0o777, 0o700);
  assert.equal(statSync(f).mode & 0o777, 0o600);
});

test('XDG_STATE_HOME wins over ~/.local/state', (t) => {
  const home = temp(t), state = join(temp(t), 'state'), log = createLog({ env: { XDG_STATE_HOME: state }, home, now: at });
  assert.equal(log.add(step('hi')), true);
  assert.ok(existsSync(join(state, 'orbit-baby', 'activity.jsonl')));
  assert.ok(!existsSync(fileIn(home)));
});

test('strings are cut to 500 characters with an ellipsis', (t) => {
  const log = createLog({ env: {}, home: temp(t), now: at });
  log.add(step('x'.repeat(600)));
  const [row] = log.recent(1);
  assert.equal(row.what.length, 500);
  assert.ok(row.what.endsWith('…'));
  assert.equal(row.what, `${'x'.repeat(499)}…`);
});

test('bad mode or by throws, and nothing is written', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at });
  assert.throws(() => log.add(step('hi', 'nobody')), /by/);
  assert.throws(() => log.add(step('hi', 'you', 'sometimes')), /mode/);
  assert.throws(() => log.add(step('hi', '')), /by/);
  assert.throws(() => log.add(), /mode/);
  assert.ok(!existsSync(fileIn(home)));
});

test('secrets are hidden however they arrive', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at });
  const secrets = ['sk-abc123XYZ_-9', 'gsk_AbC123xyz', 'ghp_AbC123xyz', 'Bearer tok123secret', 'password=hunter2', 'password = hunter2', 'token=tok123', 'api_key=key123', '--password hunter2', '--password=hunter2'];
  for (const s of secrets) assert.equal(log.add({ agent: s, mode: 'auto', what: `used ${s} here`, by: 'rule' }), true);
  const text = readFileSync(fileIn(home), 'utf8');
  for (const s of ['sk-abc123', 'gsk_AbC', 'ghp_AbC', 'tok123secret', 'hunter2', 'tok123', 'key123']) assert.ok(!text.includes(s), s);
  assert.ok(text.includes('[hidden]'));
  const rows = log.recent(10);
  assert.equal(rows[0].agent, '[hidden]');
  assert.equal(rows[0].what, 'used [hidden] here');
  assert.equal(rows.find((r) => r.what.includes('Bearer')).what, 'used Bearer [hidden] here');
});

test('rotation renames to .1, replaces the old .1, and recent reads across both', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at, max: 200 }), f = fileIn(home);
  for (let i = 0; i < 10; i++) assert.equal(log.add(step(`step-${i}`)), true);
  assert.ok(existsSync(`${f}.1`));
  assert.ok(statSync(f).size <= 200);
  const text = `${readFileSync(`${f}.1`, 'utf8')}${readFileSync(f, 'utf8')}`;
  assert.ok(!text.includes('step-0'), 'first rotation was replaced');
  const all = log.recent(50), whats = all.map((e) => e.what);
  assert.ok(whats.length >= 2 && whats.length < 10);
  assert.equal(whats.at(-1), 'step-9');
  assert.deepEqual(whats, [...whats].sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1])));
  assert.deepEqual(log.recent(2).map((e) => e.what), ['step-8', 'step-9']);
});

test('recent is [] when empty, skips broken lines, and honours n', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at }), f = fileIn(home);
  assert.deepEqual(log.recent(), []);
  log.add(step('one')); log.add(step('two'));
  appendFileSync(f, 'not json\n\n{"broken":\n123\n');
  log.add(step('three'));
  assert.deepEqual(log.recent().map((e) => e.what), ['one', 'two', 'three']);
  assert.deepEqual(log.recent(2).map((e) => e.what), ['two', 'three']);
  assert.deepEqual(log.recent(0), []);
});

test('recent reads .1 first when the current file is not enough', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at }), f = fileIn(home);
  log.add(step('new'));
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(`${f}.1`, `${JSON.stringify({ ...step('old'), at: '2026-12-25T09:00:00.000Z' })}\nbroken\n`);
  assert.deepEqual(log.recent(2).map((e) => e.what), ['old', 'new']);
  assert.deepEqual(log.recent(1).map((e) => e.what), ['new']);
});

test('a symlink at the file path is not followed', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at }), f = fileIn(home), victim = join(home, 'victim.txt');
  writeFileSync(victim, 'keep me\n');
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  symlinkSync(victim, f);
  assert.equal(log.add(step('nope')), false);
  assert.equal(readFileSync(victim, 'utf8'), 'keep me\n');
  assert.ok(lstatSync(f).isSymbolicLink());
});

test('disk errors return false instead of throwing', (t) => {
  const home = temp(t), blocker = join(home, 'blocker');
  writeFileSync(blocker, 'a file, not a folder');
  const log = createLog({ env: { XDG_STATE_HOME: blocker }, home, now: at });
  assert.equal(log.add(step('hi')), false);
  assert.deepEqual(log.recent(), []);
});

test('a directory at the file path returns false instead of throwing', (t) => {
  const home = temp(t), log = createLog({ env: {}, home, now: at }), f = fileIn(home);
  mkdirSync(f, { recursive: true });
  assert.equal(log.add(step('hi')), false);
});

test('summary counts ran, without asking, and refused', () => {
  assert.equal(summary([]), '');
  assert.equal(summary(undefined), '');
  assert.equal(summary([{ by: 'you' }]), 'Ran 1 step, 0 without asking');
  assert.equal(summary([{ by: 'you' }, { by: 'rule' }, { by: 'auto' }, { by: 'auto' }]), 'Ran 4 steps, 3 without asking');
  assert.equal(summary([{ by: 'you' }, { by: 'rule' }, { by: 'auto' }, { by: 'auto' }, { by: 'refused' }]), 'Ran 4 steps, 3 without asking, 1 refused');
  assert.equal(summary([{ by: 'refused' }, { by: 'refused' }]), 'Ran 0 steps, 0 without asking, 2 refused');
});

test('how a step went is kept when known, and a line that ends a turn stays out of the plain list', (t) => {
  const log = createLog({ env: {}, home: temp(t), now: at });
  assert.equal(log.add({ ...step('click', 'rule'), turn: 'ab', step: 1, tool: 'click', model: 'm/1', ok: false, error: 'token=abc gone', ms: 12.4, waited: undefined, think: 900, junk: 'x' }), true);
  assert.equal(log.add({ kind: 'turn', agent: 'codex', mode: 'ask', what: 'stopped', turn: 'ab', steps: 1, bad: 1, ms: 2000 }), true);
  assert.deepEqual(log.recent(), [{ at: '2026-12-25T10:00:00.000Z', agent: 'codex', mode: 'ask', what: 'click', by: 'rule', turn: 'ab', tool: 'click', model: 'm/1', error: 'token=[hidden] gone', ok: false, step: 1, ms: 12, think: 900 }]);
  assert.deepEqual(log.recent(9, { all: true }).map((e) => e.kind), [undefined, 'turn']);
});
