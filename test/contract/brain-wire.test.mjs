// Black-box brain contract. This client speaks only NDJSON; swap the child with
// ORBIT_BRAIN_WIRE to compare another implementation against the same fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const driver = fileURLToPath(new URL('./acp-driver.mjs', import.meta.url));

test('brain NDJSON: Unicode turn, refused folder permission, stop, and next turn', async (t) => {
  const alternate = process.env.ORBIT_BRAIN_WIRE;
  const home = mkdtempSync(join(tmpdir(), 'orbit-brain-wire-test-'));
  const child = spawn(alternate || process.execPath, alternate ? [] : [driver], {
    cwd: home,
    env: {
      HOME: home, USERPROFILE: home, PATH: process.env.PATH, LANG: 'C.UTF-8',
      TMPDIR: home, TMP: home, TEMP: home, XDG_CONFIG_HOME: join(home, 'config'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const events = [];
  let carry = '', errors = '', failed;
  child.on('error', (error) => { failed = error; });
  child.stdin.on('error', (error) => { failed = error; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { errors += chunk; });
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const rows = (carry + chunk).split('\n');
    carry = rows.pop();
    for (const row of rows) {
      try { events.push(JSON.parse(row)); }
      catch (error) { failed = error; }
    }
  });
  const exited = new Promise((resolve) => child.once('close', resolve));
  t.after(async () => {
    child.stdin.end();
    await Promise.race([exited, delay(1000, null, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    rmSync(home, { recursive: true, force: true });
  });
  const waitFor = async (predicate, after = 0) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      if (failed) throw failed;
      const found = events.slice(after).find(predicate);
      if (found) return found;
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(5);
    }
    assert.fail(`Expected wire event. Received ${JSON.stringify(events.slice(after))}. Driver stderr: ${errors}`);
  };
  const send = async (message, accepted = true) => {
    const mark = events.length;
    child.stdin.write(`${JSON.stringify(message)}\n`);
    assert.deepEqual(await waitFor((e) => e.type === 'accepted', mark), { type: 'accepted', accepted });
    return mark;
  };
  await waitFor((e) => e.type === 'up' && e.up === true);

  const hello = await send({ type: 'say', text: 'hello — こんにちは ✓' });
  await waitFor((e) => e.type === 'reply' && e.text === 'Hello ✓', hello);

  const folder = await send({ type: 'say', text: 'folder' });
  const question = await waitFor((e) => e.type === 'ask', folder);
  assert.equal(typeof question.id, 'string');
  assert.ok(question.id.length);
  assert.match(question.text, /\bls\b/);
  const refusal = { type: 'answer', id: question.id, allow: false };
  const answer = await send(refusal);
  await waitFor((e) => e.type === 'ask_closed' && e.id === question.id, answer);
  await send(refusal, false);
  await waitFor((e) => e.type === 'reply' && e.text === 'You said no, so it stopped there.', answer);

  const slow = await send({ type: 'say', text: 'slow' });
  await waitFor((e) => e.type === 'status' || e.type === 'progress', slow);
  const stop = await send({ type: 'stop' });
  await waitFor((e) => e.type === 'reply' && e.text.startsWith('Stopped.'), stop);
  const repliesBefore = events.filter((e) => e.type === 'reply').length;
  const nextTurn = await send({ type: 'say', text: 'hello again' });
  await waitFor((e) => e.type === 'reply' && e.text === 'Hello ✓', nextTurn);
  assert.equal(events.filter((e) => e.type === 'reply').length, repliesBefore + 1);
});
