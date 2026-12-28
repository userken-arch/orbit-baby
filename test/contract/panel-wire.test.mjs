// Black-box panel contract: this client speaks only HTTP and NDJSON. The child is the real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const serverFile = fileURLToPath(new URL('../../dev/reference/server.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const token = 'wire-test-token';
const posix = { skip: process.platform === 'win32' };

async function startServer(t, env) {
  const alternate = process.env.ORBIT_WIRE_SERVER;
  const child = spawn(alternate || process.execPath, alternate ? [] : [serverFile], {
    env: { ...env, ORBIT_BABY_INSIDE: '1', ORBIT_BABY_PORT: '0', ORBIT_ROUTER: 'off' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => {
    child.once('close', resolve);
  });
  t.after(async () => {
    child.stdin.end();
    await Promise.race([exited, delay(1000, null, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    await rm(env.HOME, { recursive: true, force: true });
  });
  let output = '', errors = '';
  child.stderr.setEncoding('utf8').on('data', (s) => { errors += s; });
  const port = await new Promise((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not publish a port. ${errors}`)), 5000);
    child.once('close', () => {
      clearTimeout(timer);
      reject(new Error(`Server exited before publishing a port. ${errors}`));
    });
    child.once('error', reject);
    child.stdin.once('error', reject);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      const match = /^orbit-baby on http:\/\/127\.0\.0\.1:(\d+)\r?\n/m.exec(output);
      if (match) {
        clearTimeout(timer);
        resolvePort(Number(match[1]));
      }
    });
    child.stdin.write(`${token}\n`);
  });
  return `http://127.0.0.1:${port}`;
}

function fixtureEnv(dir, bin = dirname(process.execPath)) {
  return {
    HOME: dir, PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    XDG_CONFIG_HOME: join(dir, 'config'), XDG_RUNTIME_DIR: join(dir, 'runtime'), TMPDIR: dir, LANG: 'C.UTF-8',
    ORBIT_BABY_FASTAGENT: join(REPO, 'dev/fake-fa.mjs'),
  };
}

async function ask(base, body, onEvent = () => {}) {
  const response = await fetch(`${base}/api/ask`, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'content-type': 'application/json', 'x-orbit-token': token }, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/x-ndjson\b/);
  const events = [];
  let carry = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const rows = (carry + chunk).split('\n');
    carry = rows.pop();
    for (const row of rows) {
      const event = JSON.parse(row);
      events.push(event);
      await onEvent(event);
    }
  }
  assert.equal(carry, '', 'Every NDJSON event ends with a newline');
  return events;
}

async function allowOnce(base, id) {
  const answer = () => fetch(`${base}/api/task/answer`, {
    signal: AbortSignal.timeout(2000), method: 'POST',
    headers: { 'content-type': 'application/json', 'x-orbit-token': token },
    body: JSON.stringify({ id, allow: true }),
  });
  const accepted = await answer();
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { ok: true });
  const repeated = await answer();
  assert.equal(repeated.status, 409);
  assert.deepEqual(await repeated.json(), { error: 'nothing to answer' });
}

function fixtureProvider() {
  const seen = [];
  const server = createServer(async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    seen.push(JSON.parse(data));
    const payload = seen.at(-1), step = payload.messages.filter((m) => m.role === 'tool').length;
    const call = step === 0 ? { id: 'call-1', name: 'open', arguments: '{"url":"http://127.0.0.1:1/fixture"}' }
      : { id: 'call-2', name: 'done', arguments: '{"summary":"Opened the fixture page."}' };
    const result = { choices: [{ message: { tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }] } }] };
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result));
  });
  return { server, seen };
}

test('own-key panel task exposes goal, question and answer over HTTP NDJSON', posix, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orbit-panel-own-'));
  const provider = fixtureProvider(); provider.server.listen(0, '127.0.0.1'); await once(provider.server, 'listening');
  t.after(() => provider.server.close());
  const baseUrl = `http://127.0.0.1:${provider.server.address().port}/v1`;
  const base = await startServer(t, { ...fixtureEnv(dir), ORBIT_BABY_BASE_URL: baseUrl, ORBIT_BABY_API_KEY: 'local-test-key', ORBIT_BABY_MODEL: 'fixture-model' });
  let answered = false;
  const q = 'open http://127.0.0.1:1/fixture';
  const events = await ask(base, { q, act: true }, async (event) => {
    if (event.type === 'question' && event.question && !answered) {
      await allowOnce(base, event.question.id);
      answered = true;
    }
  });
  assert.equal(events[0].type, 'handoff'); assert.equal(events[0].goal, q);
  assert.ok(events.some((e) => e.type === 'question' && /May I open this address/.test(e.question?.text || '')));
  assert.ok(answered);
  assert.ok(events.some((e) => e.type === 'step'));
  assert.deepEqual(events.slice(-2).map((e) => e.type), ['delta', 'done']);
  assert.equal(events.at(-2).text, 'Opened the fixture page.');
  assert.equal(events.at(-1).type, 'done'); assert.equal(events.at(-1).model, 'fixture-model');
  assert.equal(provider.seen.length, 2);
  assert.ok(provider.seen[0].messages.at(-1).content.includes(q));
});

test('installed-agent panel task exposes goal, question and answer over HTTP NDJSON', posix, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orbit-panel-agent-'));
  const bin = join(dir, 'bin'), config = join(dir, 'config', 'orbit-baby'), work = join(dir, 'work');
  await Promise.all([mkdir(bin), mkdir(config, { recursive: true }), mkdir(work)]);
  const opencode = join(bin, 'opencode');
  await writeFile(opencode, `#!/usr/bin/env node\nprocess.env.FAKE_LOG=${JSON.stringify(join(dir, 'acp.log'))}; await import(${JSON.stringify(join(REPO, 'dev/fake-acp.mjs'))});\n`);
  await chmod(opencode, 0o755);
  await writeFile(join(config, 'brain.json'), JSON.stringify({ use: 'opencode', folder: work }));
  const base = await startServer(t, fixtureEnv(dir, bin));
  let answered = false;
  const events = await ask(base, { q: 'folder please', act: true }, async (event) => {
    if (event.type === 'question' && event.question && !answered) {
      assert.match(event.question.text, /\bls\b/);
      await allowOnce(base, event.question.id);
      answered = true;
    }
  });
  assert.ok(answered, 'the task must ask before the stand-in action');
  assert.equal(events[0].type, 'handoff'); assert.equal(events[0].goal, 'folder please');
  assert.deepEqual(events.slice(-2).map((e) => e.type), ['delta', 'done']);
  assert.equal(events.at(-2).text, 'Done.');
});

async function scripted(t, respond) {
  const dir = await mkdtemp(join(tmpdir(), 'orbit-provider-'));
  const seen = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    seen.push(req.method === 'GET' ? { search: req.url } : JSON.parse(data));
    respond(res, seen.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = await startServer(t, {
    ...fixtureEnv(dir), ORBIT_BABY_MODEL: 'fixture', ORBIT_BABY_API_KEY: 'local-test-key',
    ORBIT_BABY_SEARXNG_URL: 'http://127.0.0.1:' + server.address().port,
    ORBIT_BABY_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
  });
  return { base, seen };
}
function tool(res, name, args) {
  res.end(JSON.stringify({ choices: [{ message: { tool_calls: [{
    id: 'call-' + name, type: 'function', function: { name, arguments: JSON.stringify(args) },
  }] } }] }));
}

test('a refusal ends an own-key task before another model or tool call', posix, async (t) => {
  const { base, seen } = await scripted(t, (r) => tool(r, 'click', { target: 'Send' }));
  const events = await ask(base, { q: 'send it', act: true }, async (e) => {
    if (!e.question) return;
    const result = await fetch(base + '/api/task/answer', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-orbit-token': token },
      body: JSON.stringify({ id: e.question.id, allow: false }),
    });
    assert.equal(result.status, 200);
  });
  assert.ok(events.some((e) => e.question?.text.includes('Send')));
  assert.equal(events.at(-1).type, 'undone');
  assert.equal(seen.length, 1);
});

test('the model sees the page after opening it and cannot claim stopped media is playing', posix, async (t) => {
  const { base, seen } = await scripted(t, (r, n) => {
    if (n === 1) return tool(r, 'open', { url: 'https://example.org/' });
    if (n === 2) return tool(r, 'done', { summary: 'Playing.' });
    tool(r, 'give_up', { reason: 'No media found.' });
  });
  const events = await ask(base, { q: 'play the song', act: true }, async (e) => {
    if (e.question) await allowOnce(base, e.question.id);
  });
  assert.equal(seen.length, 3);
  assert.match(seen[1].messages.at(-1).content, /Example Domain/);
  assert.match(seen[2].messages.at(-1).content, /NOT DONE.*playing/);
  assert.equal(events.at(-1).type, 'undone');
});

test('a media check after a possible send cannot cause another action', posix, async (t) => {
  const { base, seen } = await scripted(t, (r, n) => n === 1
    ? tool(r, 'type', { target: 1, text: 'fixture', submit: true })
    : tool(r, 'done', { summary: 'Sent.' }));
  const events = await ask(base, { q: 'send the link and play the song', act: true });
  assert.equal(seen.length, 2);
  assert.equal(events.at(-1).type, 'done');
  assert.match(events.at(-2).text, /couldn.t confirm/);
});

test('a provider output-token limit shrinks only the model request', posix, async (t) => {
  const { base, seen } = await scripted(t, (r, n) => {
    if (n === 1) {
      r.writeHead(429);
      r.end('Request too large. Output tokens per minute: Limit 500. Reduce max_tokens.');
    } else r.end('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n');
  });
  const events = await ask(base, { q: 'hello' });
  assert.equal(events.at(-1).type, 'done');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].max_tokens, 450);
  assert.deepEqual(seen[1].messages, seen[0].messages);
});

test('stopping a stalled stream releases the next turn and never retries the partial answer', posix, async (t) => {
  const { base, seen } = await scripted(t, (r, n) => {
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    if (n === 1) r.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    else r.end('data: {"choices":[{"delta":{"content":"next"}}]}\n\ndata: [DONE]\n\n');
  });
  const stop = new AbortController();
  const response = await fetch(base + '/api/ask', {
    method: 'POST', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
    headers: { 'content-type': 'application/json', 'x-orbit-token': token },
    body: JSON.stringify({ q: 'first' }),
  });
  let first = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    first += chunk;
    if (first.includes('partial')) { stop.abort(); break; }
  }
  assert.ok(stop.signal.aborted);
  await delay(100);
  const events = await ask(base, { q: 'second' });
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.filter((e) => e.type === 'delta').map((e) => e.text).join(''), 'next');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].messages.at(-1).content, 'second');
});

test('a cancelled search releases the panel before search returns', posix, async (t) => {
  const { base, seen } = await scripted(t, (r, n) => {
    if (n === 1) r.end(JSON.stringify({ choices: [{ message: { content: '{"queries":["alpha"]}' } }] }));
    if (n === 2) r.write('{"results":[');
    if (n === 3) r.end('data: {"choices":[{"delta":{"content":"ready"}}]}\n\ndata: [DONE]\n\n');
  });
  const stop = new AbortController();
  await fetch(base + '/api/ask', {
    method: 'POST', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
    headers: { 'content-type': 'application/json', 'x-orbit-token': token },
    body: JSON.stringify({ q: 'alpha', web: true }),
  });
  for (let i = 0; i < 200 && seen.length < 2; i++) await delay(10);
  stop.abort();
  assert.match(seen[1]?.search, /^\/search\?.*q=alpha/);
  await delay(100);
  const events = await ask(base, { q: 'hello' });
  assert.equal(events.at(-1).type, 'done');
  assert.equal(seen.length, 3);
  assert.equal(seen[2].messages.at(-1).content, 'hello');
});
