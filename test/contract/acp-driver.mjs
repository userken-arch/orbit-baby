// Test-only NDJSON adapter around the real ACP harness. The wire controller
// never imports Orbit implementation code; this process is the swappable JS side.
import { createAcp } from '../../dev/reference/harness/acp.mjs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'orbit-brain-wire-'));
const fake = fileURLToPath(new URL('../../dev/fake-acp.mjs', import.meta.url));
const fakeLog = join(cwd, 'fake.log');
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const h = createAcp({
  agent: 'opencode', cwd, command: process.execPath, args: [fake],
  env: { PATH: process.env.PATH, HOME: cwd, LANG: 'C.UTF-8', FAKE_MODE: '', FAKE_LOG: fakeLog },
  startMs: 5000, stopMs: 1000, graceMs: 100,
  onChange(up) { emit({ type: 'up', up }); },
  onMessage(message) { emit(message); },
  log(text) { process.stderr.write(`${text}\n`); },
});

const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message?.type === 'say') emit({ type: 'accepted', accepted: h.say(message.text) });
  else if (message?.type === 'answer') emit({ type: 'accepted', accepted: h.send({ type: 'answer', id: message.id, allow: message.allow }) });
  else if (message?.type === 'stop') emit({ type: 'accepted', accepted: h.send({ type: 'stop' }) });
});

input.on('close', () => { void h.close(); });
