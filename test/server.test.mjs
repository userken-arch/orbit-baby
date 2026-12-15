import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDDG, unwrapDDG, cleanHTML, thinkStripper, createApp } from '../server.mjs';

test('parseDDG extracts title, unwrapped url, domain, snippet', () => {
  const html = `
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.com%2Fa&amp;rut=x">Example <b>A</b></a>
    <a class="result__snippet" href="#">First &amp; best</a>
    <a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a>
    <a class="result__snippet" href="#">ad</a>
    <a class="result__a" href="https://b.org/x">B</a>
    <div class="result__snippet">Second</div>`;
  const r = parseDDG(html);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { title: 'Example A', url: 'https://www.example.com/a', domain: 'example.com', snippet: 'First & best' });
  assert.equal(r[1].url, 'https://b.org/x');
});

test('unwrapDDG and cleanHTML', () => {
  assert.equal(unwrapDDG('https://x.com/?q=1'), 'https://x.com/?q=1');
  assert.equal(cleanHTML('<b>a</b>&#39;s &#x27;b&#x27;  c'), "a's 'b' c");
});

test('thinkStripper removes reasoning even when tags are split across chunks', () => {
  const s = thinkStripper();
  const out = ['Hi <thi', 'nk>secret', ' stuff</th', 'ink> there', ' <', 'b>'].map((c) => s(c)).join('') + s('', true);
  assert.equal(out, 'Hi  there <b>');
});

test('server rejects foreign Host and Origin (rebinding/CSRF guard)', async () => {
  const srv = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  try {
    // createApp checks against ORBIT_BABY_PORT (7474), so any other host:port is refused
    const r = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(r.status, 403);
  } finally { srv.close(); }
});

test('searchProvider picks configured backends before DuckDuckGo', async () => {
  const { searchProvider } = await import('../server.mjs');
  assert.equal(searchProvider({}), 'duckduckgo');
  assert.equal(searchProvider({ ORBIT_BABY_TAVILY_KEY: 'k' }), 'tavily');
  assert.equal(searchProvider({ ORBIT_BABY_BRAVE_KEY: 'k', ORBIT_BABY_TAVILY_KEY: 'k' }), 'brave');
  assert.equal(searchProvider({ ORBIT_BABY_SEARXNG_URL: 'http://s', ORBIT_BABY_BRAVE_KEY: 'k' }), 'searxng');
});
