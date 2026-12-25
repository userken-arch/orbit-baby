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

test('searchProvider: keyless either way', async () => {
  const { searchProvider } = await import('../server.mjs');
  assert.equal(searchProvider({}), 'duckduckgo');
  assert.equal(searchProvider({ ORBIT_BABY_SEARXNG_URL: 'http://s' }), 'searxng');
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

// What a review found (25 December): questions that started acting, and requests that were only answered.
test('route: names of things are not instructions, and ordinary requests are', async () => {
  const { route } = await import('../server.mjs');
  const asking = `Open source licences: which one should I pick?|open relationship meaning|Start-up costs for a small bakery?|start date of ramadan 2027|Play on words, what does it mean?|stop words in NLP, what are they|Volume of a sphere formula|volume of a cylinder with radius 3 and height 5?|Next.js or Remix, which is better?|next election in Kenya?|next public holiday in kenya when|previous president of Kenya?|Google CEO name|Google's share price today?|Focus group meaning|Move semantics in Rust, explain|Copy constructor vs assignment in C++|Type 2 diabetes symptoms|type errors in typescript how do i fix|Press freedom in Kenya|Click fraud: how does it work?|Download speed is slow, why?|Close friend is ignoring me, what do I do|send me a short poem about rain|watch battery sizes list|exit interview questions|quit smoking tips|Screenshot shortcut on Windows?|resume tips for a first job|Resume or CV, which one for Kenya?|stop snoring how|help me type a polite email to my landlord|please help me reply to this message: are you free on friday|Queue vs stack|visit visa requirements for uk|skip lists explained|Mute swan facts|delete vs truncate in sql|how do i close a tab with the keyboard|what does play it by ear mean|is it safe to turn off my pc at the plug|why wont this page open|open plan kitchen ideas|google pixel 9 camera specs`;
  const doing = `open youtube|i want to watch the news on youtube|could you please close this tab|turn the volume down|turn it down a bit|put some music on|book a table for two at 7|find the cheapest flight to Mombasa on Google Flights|write "hello" in the search box|show me my gmail|take me to gmail|kindly open my email|hi, open youtube|hey orbit open youtube|now play the next one|then click the second link|delete this email|message Amina that I am late|log in to github|Orbit, pause the music|yo play wizkid|ok open the first one|can u open gmail|close gmail|next song|pause|volume up|type "hello" in the box|screenshot|pull up my mail|switch my tab over to gmail`;
  for (const q of asking.split('|')) assert.equal(route(q), 'ask', q);
  for (const q of doing.split('|')) assert.equal(route(q), 'do', q);
});
test('playing is checked only when asked for, and nothing is done again after a send', async () => {
  const { checkDone, runAgent } = await import('../agent.mjs');
  const page = { ok: true, text: 'Inbox | https://mail.example.com/\n[1] button "Send"' }, look = { call: async () => page };
  for (const g of ['send the song lyrics to Amina', 'search for a music teacher in Nairobi', 'open my watch list on imdb', 'download the video of the meeting', 'open the video settings in Zoom', 'send the video link to Amina', 'put on your jacket', 'resume writing my essay']) assert.deepEqual(await checkDone(g, look), {}, g);
  for (const g of ['play burna boy', 'open youtube and play sauti sol', 'can you play some music', 'i want to watch the news', 'go to youtube and put some music on', 'watch the match', 'start playing burna boy', 'hit play']) assert.ok((await checkDone(g, look)).problem, g);
  // "play x and send it": the check can't pass, but the send has gone, so the task ends and doesn't go round again.
  let sends = 0, turn = 0; const steps = [['click', { target: 'Send' }], ['done', { summary: 'Sent.' }], ['click', { target: 'Send' }]];
  const hands = { connect: async () => ({ tools: [{ name: 'click' }], instructions: '' }), call: async (n) => { if (n === 'click') sends++; return page; } };
  const brain = { converse: () => ({ usage: {}, say() {}, results() {}, next: async () => ({ calls: [{ id: `${turn}`, name: steps[turn][0], args: steps[turn++][1] }] }) }) };
  const out = await runAgent({ goal: 'play the song and send it', hands, brain, signal: new AbortController().signal, onStep() {} });
  assert.equal(sends, 1); assert.equal(out.status, 'done'); assert.match(out.summary, /couldn't confirm/);
});

test('runAgent: Stop before a done is stopped, not done', async () => {
  const { runAgent } = await import('../agent.mjs'); const stop = new AbortController();
  const hands = { connect: async () => ({ tools: [], instructions: '' }), call: async () => ({ ok: true, text: '' }) };
  const brain = { converse: () => ({ usage: {}, say() {}, results() {}, next: async () => { stop.abort(); return { calls: [{ id: '1', name: 'done', args: { summary: 'Played.' } }] }; } }) };
  assert.equal((await runAgent({ goal: 'play it', hands, brain, signal: stop.signal, onStep() {} })).status, 'stopped');
});

test('describeCall writes status lines from the call', async () => {
  const { describeCall } = await import('../agent.mjs');
  const el = new Map([[16, 'Willy Paul & JZyNo - KUU KUU (Official Lyric Video)']]);
  assert.equal(describeCall('open', { url: 'https://www.youtube.com/results?search_query=willy+paul' }), 'Searching youtube.com for “willy paul”');
  assert.match(describeCall('click', { target: 16 }, el), /^Clicking “Willy Paul & JZyNo/);
  assert.equal(describeCall('click', { target: 'Save', app: 'gedit' }), 'Clicking “Save” in gedit');
  assert.equal(describeCall('key', { keys: 'ctrl+F11' }), 'Pressing ctrl+F11');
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
  // asked politely, the request is still to pause, not to play
  assert.equal(judgeDone('can you pause this song', [paused]), null);
  assert.match(judgeDone('can you pause this song', [playing]), /still playing/);
  assert.equal(judgeDone('hey could you stop the music please', [paused]), null);
  assert.equal(judgeDone('mute this video', [paused]), null);
  assert.match(judgeDone('pause this and play sauti sol', [paused]), /nothing is playing/);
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

import { judgeDone, checkDone, describeCall } from '../agent.mjs';

test('done-gate: system-media entries (fullscreen unknown) are not held to the fullscreen check', () => {
  const mpris = [{ title: 'Sauti Sol - Suzanna (Official Video)', paused: false, fullscreen: null }];
  assert.equal(judgeDone('play suzana by sauti sol in fullscreen', mpris), null);
  assert.match(judgeDone('play suzana by sauti sol fullscreen', [{ ...mpris[0], fullscreen: false }]), /not fullscreen/);
  assert.match(judgeDone('play burna boy', mpris), /does not match/);
});

test('checkDone: lets done through when it cannot measure, but marks it unverified', async () => {
  const hands = (ok, text = '') => ({ call: async () => ({ ok, text }) });
  assert.deepEqual(await checkDone('play suzana', hands(false)), { unverified: 'that it is playing' });
  assert.deepEqual(await checkDone('pause the music', hands(false)), { unverified: 'that everything is paused' });
  const playing = 'Sauti Sol - Suzanna | https://youtube.com/x\nmedia: video playing at 3s';
  assert.deepEqual(await checkDone('play suzana by sauti sol', hands(true, playing)), { unverified: null });
  assert.deepEqual(await checkDone('play suzana by sauti sol', hands(true, playing), { app: 'spotify' }), { unverified: 'that it is playing' });
  assert.ok((await checkDone('play willy paul', hands(true, playing))).problem);
  assert.ok((await checkDone('pause this song', hands(true, playing))).problem);
  assert.deepEqual(await checkDone('what is the weather', hands(false)), {});
});

test('research: intent, query plans, merging, safe fetching, page excerpts', async () => {
  const { wantsResearch, parseQueries, mergeResults, fetchable, pageText, excerpt, wikiURL, route } = await import('../server.mjs');
  for (const q of ['research about looze canone', 'who is this guy?', "who's Looze Cannon", 'can you find out who made this', 'tell me more about him', "what's the latest on Hyprland"])
    assert.ok(wantsResearch(q), q);
  for (const q of ['summarise this page', 'fix this error', 'write a haiku'])
    assert.ok(!wantsResearch(q), q);
  assert.equal(route('research about looze canone'), 'ask');

  assert.deepEqual(parseQueries('<think>x</think>```json\n{"queries": ["Looze Cannon", "looze cannon", " Looze Cannon Big Michael Michael ", "a", "b"]}\n```'),
    ['Looze Cannon', 'Looze Cannon Big Michael Michael', 'a']);
  assert.deepEqual(parseQueries('{"queries": []}'), []);
  assert.equal(parseQueries('no json here'), null);

  const r = (u) => ({ title: u, url: `https://${u}/`, domain: u, snippet: '' });
  assert.deepEqual(mergeResults([[r('a.com'), r('b.com')], [r('a.com'), r('c.com')], [r('d.com')]]).map((x) => x.domain), ['a.com', 'd.com', 'b.com', 'c.com']);

  assert.ok(fetchable('https://en.wikipedia.org/wiki/X'));
  for (const u of ['http://localhost:7474/api', 'http://127.0.0.1/', 'http://192.168.1.2/', 'http://[::1]/', 'file:///etc/passwd', 'http://router/', 'https://www.youtube.com/watch?v=1'])
    assert.ok(!fetchable(u), u);

  const html = `<html><nav>Menu Home</nav><script>var x=1</script><article><h1>Looze Cannon</h1><p>Looze Cannon is a rapper from Atlanta known for viral party anthems and comedic music videos.</p>
    <p>Unrelated paragraph about something else entirely that goes on for a while here.</p></article><footer>© 2026</footer></html>`;
  const t = pageText(html);
  assert.ok(t.includes('Looze Cannon is a rapper') && !t.includes('Menu') && !t.includes('var x'));
  assert.equal(excerpt(t, 'looze cannon rapper', 100), 'Looze Cannon is a rapper from Atlanta known for viral party anthems and comedic music videos.');
  assert.equal(wikiURL('Big Michael (song)'), 'https://en.wikipedia.org/wiki/Big_Michael_(song)');
});

test('onTopic drops Wikipedia pages that only mention a query word', async () => {
  const { onTopic } = await import('../server.mjs');
  assert.deepEqual(onTopic([{ title: 'Tracy (name)' }, { title: 'Looze Cannon' }, { title: 'Cannon' }], 'Looze Cannon rapper').map((x) => x.title), ['Looze Cannon', 'Cannon']);
});

test('runAgent: a done the check keeps refusing stops early instead of looping to the step limit', async () => {
  const { runAgent } = await import('../agent.mjs');
  let turns = 0;
  const brain = { converse: () => ({ usage: {}, next: async () => ({ calls: [{ id: `c${++turns}`, name: 'done', args: { summary: 'Played it.' } }] }), results() {}, say() {} }) };
  const hands = { connect: async () => ({ tools: [] }), call: async () => ({ ok: true, text: 'Some Song | https://y\nmedia: video paused at 0s' }) };
  const r = await runAgent({ goal: 'play some music', hands, brain, signal: new AbortController().signal, onStep: () => {} });
  assert.equal(r.status, 'failed');
  assert.match(r.error, /still isn't done: nothing is playing/);
  assert.equal(turns, 3);
});

test('withSelection: the selected text goes along, marked as text and not instructions', async () => {
  const { withSelection } = await import('../server.mjs');
  assert.equal(withSelection('why?', ''), 'why?');
  assert.match(withSelection('why?', 'a cliff'), /^why\?\n\n[^]*not instructions[^]*<selected>\na cliff\n<\/selected>$/);
});

test('the server inside the prototype answers only who knows its token, and only what the prototype asks', async () => {
  const { createApp } = await import('../server.mjs'); const http = await import('node:http');
  const get = (port, path, headers = {}) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port, path, headers: { host: '127.0.0.1:7474', ...headers } }, (r) => { r.resume(); ok(r.statusCode); }).on('error', no));
  const up = (o) => new Promise((ok) => { const s = createApp(o).listen(0, '127.0.0.1', () => ok(s)); });
  const own = await up({ token: 'abc' }), p = own.address().port, mine = { 'x-orbit-token': 'abc' };
  assert.equal(await get(p, '/api/health'), 403); assert.equal(await get(p, '/api/health', { 'x-orbit-token': 'abd' }), 403); assert.equal(await get(p, '/api/health', mine), 200);
  for (const no of ['/', '/api/toggle', '/api/start', '/api/capture.jpg']) assert.equal(await get(p, no, mine), 404, no);
  own.close();
  // Today's Orbit: a picture on a web page can't open the panel
  const old = await up(), q = old.address().port;
  for (const from of ['cross-site', 'same-site']) assert.equal(await get(q, '/api/toggle', { 'sec-fetch-site': from }), 403, from);
  assert.equal(await get(q, '/api/health', { 'sec-fetch-site': 'same-origin' }), 200); assert.equal(await get(q, '/api/health'), 200); old.close();
});
