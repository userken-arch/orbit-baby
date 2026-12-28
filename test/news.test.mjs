import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newsy, newsURL, parseNewsRSS } from '../dev/reference/server.mjs';

test('newsy spots news questions only', () => {
  for (const q of ['world news headlines today', 'yes world headlines', 'latest on the Kenya finance bill', "what's happening today"]) assert.ok(newsy(q), q);
  for (const q of ['who is this singer', 'convert 5 miles to km']) assert.ok(!newsy(q), q);
});

test('generic asks get a top-stories feed; topics get a recent news search', () => {
  assert.match(newsURL('yes world headlines'), /\/rss\/headlines\/section\/topic\/WORLD\?/);
  assert.match(newsURL("what's the news today"), /news\.google\.com\/rss\?hl=/);
  const u = newsURL('latest Kenya finance bill news');
  assert.match(u, /\/rss\/search\?q=/);
  assert.match(decodeURIComponent(u), /Kenya finance bill news when:7d/);
});

test('parseNewsRSS takes headline, publisher and date, drops the " - Publisher" suffix', () => {
  const xml = `<rss><channel><item><title>Big storm hits coast - Reuters</title><link>https://news.google.com/rss/articles/abc?oc=5</link>
    <pubDate>Tue, 15 Dec 2026 14:00:00 GMT</pubDate><source url="https://reuters.com">Reuters</source></item>
    <item><title>No link</title></item></channel></rss>`;
  const [r, ...rest] = parseNewsRSS(xml);
  assert.equal(rest.length, 0);
  assert.equal(r.title, 'Big storm hits coast');
  assert.equal(r.domain, 'Reuters');
  assert.match(r.snippet, /^Reuters · Tue, 15 Dec 2026 14:00/);
  assert.equal(r.news, true);
});

test('entityOf picks the leading proper name of a planned query', async () => {
  const { entityOf } = await import('../dev/reference/server.mjs');
  assert.equal(entityOf('Shenseea current life 2026'), 'Shenseea');
  assert.equal(entityOf('Bank of Kenya interest rates'), 'Bank of Kenya');
  assert.equal(entityOf('Looze Cannon biography'), 'Looze Cannon');
  assert.equal(entityOf('how tall is everest'), '');
});

test('entityOf skips a leading question word', async () => {
  const { entityOf } = await import('../dev/reference/server.mjs');
  assert.equal(entityOf('Who is Shenseea'), 'Shenseea');
  assert.equal(entityOf("What's Tyla doing now"), 'Tyla');
});

test('a planner date does not turn a headlines ask into a topic search', () => {
  assert.match(newsURL('top news today December 15 2026'), /news\.google\.com\/rss\?hl=/);
  assert.match(newsURL('breaking news Tuesday Dec 15th'), /news\.google\.com\/rss\?hl=/);
  assert.match(newsURL('Kenya news December 2026'), /\/rss\/search\?q=/);
});
