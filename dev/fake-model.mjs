// A stand-in for a model with a key: a server that speaks as OpenAI's do. It is not an AI: it knows two of the benchmark's tasks (read, shop) and the ferry of again.mjs.
//   node dev/fake-model.mjs [port]     then: ORBIT_BENCH_URL=http://127.0.0.1:PORT/v1 node dev/bench/run.mjs own:stand-in --tasks read,shop
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

// The ferry, with a wrong turn at first, as a model that sees the page for the first time might take. It was written by somebody who knows
// the page and its changes, so what it manages says nothing about any model: it only shows that the parts work together.
function ferry(goal, messages) {
  const [, job, to, day, who] = goal.match(/(book|cancel) the ferry to (\w+) for (\w+) in the name (\w+)/), calls = messages.flatMap((m) => m.tool_calls || []).map((c) => c.function.name), last = messages.filter((m) => m.role === 'tool').at(-1)?.content;
  if (!last) return /kept way/.test(goal) ? ['look', {}] : ['open', { url: goal.match(/https?:\/\/\S+/)[0], new_tab: true }];
  if (calls.at(-1) === 'type') return ['look', {}];
  const n = (label) => { const l = last.split('\n').find((x) => x.includes(`"${label}"`)); return l && Number(l.match(/\[(\d+)\]/)[1]); }, press = (...labels) => { const t = labels.map(n).find(Boolean); return t && ['click', { target: t }]; };
  if (n('Print')) return ['done', { summary: 'It is done.' }];
  return press('Insurance, $20 [x]') || press('Send booking', 'Cancel this trip') || press(to, day) || press('Choose where') || press('Choose day') || (n('Passenger') && !calls.includes('type') && ['type', { target: n('Passenger'), text: who }])
    || press('Next') || (job === 'book' ? press('New trip', 'Plan a crossing') : press('Cancel a trip')) || (calls.includes('click') || /kept way/.test(goal) ? press('My trips') : press('Book now')) || ['give_up', { reason: 'A stand-in knows only this page.' }];
}
function next(messages) {
  const goal = messages.find((m) => m.role === 'user').content; if (goal.includes('/ferry')) return ferry(goal, messages);
  const last = messages.filter((m) => m.role === 'tool').at(-1)?.content;
  if (!last) return ['open', { url: goal.match(/https?:\/\/[^\s,]+/)[0], new_tab: true }];
  const word = last.match(/word is (\w+)/i), button = last.match(/\[(\d+)\] \w+ "(?:Next page|Add Green kettle to basket)"/);
  if (word) return ['done', { summary: `The word is ${word[1]}.` }];
  if (messages.some((m) => m.tool_calls?.[0].function.name === 'click')) return ['done', { summary: 'It is in the basket.' }];
  return button ? ['click', { target: Number(button[1]) }] : ['give_up', { reason: 'A stand-in knows only two pages.' }];
}
export async function fakeModel(port = 0) {
  const heard = [], s = createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => {
    const m = JSON.parse(b); heard.push({ key: q.headers.authorization, model: m.model }); const [name, args] = next(m.messages);
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ message: { content: 'Let me see.', tool_calls: [{ id: `c${heard.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  }); });
  await new Promise((ok) => s.listen(port, '127.0.0.1', ok)); return { heard, url: `http://127.0.0.1:${s.address().port}/v1`, close: () => s.close() };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log((await fakeModel(Number(process.argv[2] || 0))).url);
