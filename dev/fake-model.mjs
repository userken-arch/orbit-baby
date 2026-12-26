// A stand-in for a model with a key: a server that speaks as OpenAI's do. It is not an AI: it knows two of the benchmark's tasks (read, shop).
//   node dev/fake-model.mjs [port]     then: ORBIT_BENCH_URL=http://127.0.0.1:PORT/v1 node dev/bench/run.mjs own:stand-in --tasks read,shop
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

function next(messages) {
  const goal = messages.find((m) => m.role === 'user').content, last = messages.filter((m) => m.role === 'tool').at(-1)?.content;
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
