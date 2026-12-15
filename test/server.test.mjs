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

test('pickTarget: most recent visible non-pill window', async () => {
  const { pickTarget } = await import('../server.mjs');
  const mons = [{ activeWorkspace: { id: 2 } }];
  const clients = [
    { class: 'chrome-127.0.0.1__-Default', focusHistoryID: 0, workspace: { id: 2 }, mapped: true },
    { class: 'foot', title: 'term', focusHistoryID: 2, workspace: { id: 2 }, mapped: true },
    { class: 'chromium', title: 'YouTube', focusHistoryID: 1, workspace: { id: 2 }, mapped: true },
    { class: 'code', title: 'other ws', focusHistoryID: 0.5, workspace: { id: 1 }, mapped: true },
  ];
  assert.equal(pickTarget(clients, mons).title, 'YouTube');
  assert.equal(pickTarget([clients[0]], mons), null);
});

test('luaStr escapes quotes, backslashes and control chars', async () => {
  const { luaStr } = await import('../server.mjs');
  assert.equal(luaStr('a"b\\c\nd'), '"a\\"b\\\\c d"');
});

test('parseFastagentLine tracks steps, pass and failure', async () => {
  const { parseFastagentLine } = await import('../server.mjs');
  const t = { steps: [], status: 'planning', error: null };
  parseFastagentLine('[fastagent-stream] streaming start (desktop snapshot lazy on first non-browser step)', t);
  parseFastagentLine('[fastagent-stream] [0] browser_pause_all_media ok (0.12s) {"x":1}', t);
  parseFastagentLine('[fastagent-stream] [1] vk_type ok (0.60s)', t);
  assert.equal(t.status, 'running');
  assert.deepEqual(t.steps.map((s) => [s.i, s.label]), [[1, 'pause all media'], [2, 'type']]);
  parseFastagentLine('STREAM BENCH ttfa_s=0.4 planner_first_step_s=0.41 total_s=2.64 steps=2 model=x', t);
  parseFastagentLine('RUN PASS (streaming)', t);
  assert.equal(t.status, 'done'); assert.equal(t.total_s, 2.64);
  const f = { steps: [], status: 'planning', error: null };
  parseFastagentLine('STREAM RUN FAILED: step 2: vk_type refused', f);
  assert.equal(f.status, 'failed'); assert.match(f.error, /refused/);
});

test('route: actions go to fastagent, questions get answers', async () => {
  const { route } = await import('../server.mjs');
  const doing = ['play me shenseea sidechick song on youtube in full screen', 'can you open my homelab repo?',
    'pause the music', 'Orbit, close this tab', 'search for burna boy on youtube', 'make it fullscreen',
    'please turn down the volume', 'hey orbit, go to github', 'open spotify and play my liked songs'];
  const asking = ['what is this error?', 'why is the sky blue', 'explain this code', 'how do I make it fullscreen?',
    'write a haiku about rain', 'is this safe to run?', 'summarise this page', 'what am I looking at'];
  for (const q of doing) assert.equal(route(q), 'do', q);
  for (const q of asking) assert.equal(route(q), 'ask', q);
});

test('describeCall writes status lines from the call', async () => {
  const { describeCall } = await import('../agent.mjs');
  const el = new Map([[16, 'Willy Paul & JZyNo - KUU KUU (Official Lyric Video)']]);
  assert.equal(describeCall('browser', { action: 'open', url: 'https://www.youtube.com/results?search_query=willy+paul' }), 'Searching youtube.com for “willy paul”');
  assert.match(describeCall('browser', { action: 'click', id: 16 }, el), /^Clicking “Willy Paul & JZyNo/);
  assert.equal(describeCall('media', { action: 'fullscreen' }), 'Going fullscreen');
  assert.equal(describeCall('desktop', { action: 'key', key: 'F11', mods: 'ctrl' }), 'Pressing ctrl+F11');
});

test('judgeDone: claims are checked against real media state', async () => {
  const { judgeDone } = await import('../agent.mjs');
  const playing = { title: 'Sauti Sol - Mziki', paused: false, fullscreen: false, page_fullscreen: false };
  const fsPlaying = { ...playing, fullscreen: true, page_fullscreen: true };
  const paused = { title: 'results', paused: true, fullscreen: false, page_fullscreen: true };
  assert.match(judgeDone('play me a sauti sol song in full screen', [paused]), /nothing is playing/);
  assert.match(judgeDone('play me a sauti sol song in full screen', [playing]), /not fullscreen/);
  assert.equal(judgeDone('play me a sauti sol song in full screen', [fsPlaying]), null);
  assert.match(judgeDone('play me a song by willy paul but first pause what\'s playing', [playing]), /does not match/);
  assert.match(judgeDone('pause the music', [playing]), /still playing/);
  assert.equal(judgeDone('pause the music', [paused]), null);
  assert.equal(judgeDone('open github', []), null);
});

test('judgeDone: what plays must match what was asked for', async () => {
  const { judgeDone, subjectWords } = await import('../agent.mjs');
  const p = (title, fs = false) => ({ title, paused: false, fullscreen: fs, page_fullscreen: fs });
  assert.deepEqual(subjectWords("play me a song by willy paul but first pause what's playing"), ['willy', 'paul']);
  assert.deepEqual(subjectWords('play some music'), []);
  assert.match(judgeDone('play me a song by willy paul', [p('Sauti Sol - Suzanna')]), /does not match/);
  assert.equal(judgeDone('play me a song by willy paul', [p('Willy Paul & JZyNo - KUU KUU')]), null);
  assert.equal(judgeDone('play me a song by shensee', [p('Shenseea - Hit & Run')]), null);
  assert.equal(judgeDone('play burnaboy low on full screen', [p('Burna Boy - On The Low', true)]), null);
  assert.equal(judgeDone('play some music', [p('Anything')]), null);
  assert.equal(judgeDone('play me a nyashinski song in full screen', [p('Sauti Sol - Short N Sweet ft Nyashinski', true)]), null);
});
