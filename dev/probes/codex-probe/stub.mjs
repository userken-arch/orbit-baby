// A stand-in for OpenAI's Responses API: plays the script in SCRIPT (array of turns' output items) and saves what tools it was offered.
import { createServer } from 'node:http'; import { writeFileSync, readFileSync } from 'node:fs';
let n = 0;
createServer((q, s) => { let b=''; q.on('data', d => b += d); q.on('end', () => {
  if (q.method !== 'POST') { s.writeHead(404); return s.end(); }
  const script = JSON.parse(readFileSync(process.argv[2])); writeFileSync(`req-${n}.json`, b);
  const items = script[n++] ?? [{ say: 'end of script' }];
  s.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const ev = (o) => s.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  ev({ type: 'response.created', response: { id: `r${n}` } });
  const slow = items.find((i) => i.wait)?.wait || 0;
  setTimeout(() => {
  items.filter((i) => !i.wait).forEach((i, k) => { const item = i.say !== undefined ? { type: 'message', role: 'assistant', id: `m${n}${k}`, ...(i.phase ? { phase: i.phase } : {}), content: [{ type: 'output_text', text: i.say }] } : { type: 'function_call', id: `f${n}${k}`, call_id: `c${n}${k}`, ...(i.ns ? { namespace: i.ns } : {}), name: i.call, arguments: JSON.stringify(i.args) };
    ev({ type: 'response.output_item.added', output_index: k, item }); ev({ type: 'response.output_item.done', output_index: k, item }); });
  ev({ type: 'response.completed', response: { id: `r${n}`, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: null, output_tokens_details: null } } }); s.end(); }, slow); }); }).listen(7599, '127.0.0.1');
