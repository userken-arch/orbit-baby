// A stand-in model: says what it was asked, word by word. Never leaves this computer.
import { createServer } from 'node:http'; import { writeFileSync, readFileSync, existsSync } from 'node:fs';
let n = 0;
// With tools it does a task: the next step of task.json each time (or of this one), by how many it has already been told the outcome of.
const TASK = [['open', { url: 'https://example.com' }], ['click', { target: 'Send' }], ['done', { summary: 'Sent it to **Amina**.' }]];
createServer((q, r) => { let b = ''; q.on('data', (d) => b += d).on('end', async () => { if (q.method === 'GET') return r.end('{"data":[{"id":"stub"}]}'); writeFileSync(`${process.argv[2]}/asked${++n}.json`, b);
  const all = JSON.parse(b); if (all.tools) {
    const own = `${process.argv[2]}/task.json`, steps = existsSync(own) ? JSON.parse(readFileSync(own, 'utf8')) : TASK, at = all.messages.filter((x) => x.role === 'tool').length, [name, args] = steps[Math.min(at, steps.length - 1)];
    return r.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: `c${at}`, function: { name, arguments: JSON.stringify(args) } }] } }] })); }
  const m = all.messages.at(-1).content, t = typeof m === 'string' ? m : m.map((x) => x.text || '').join('');
  const f = `${process.argv[2]}/answer.txt`, own = existsSync(f) ? readFileSync(f, 'utf8') : ''; const a = own || (t.includes('<selected>') ? '**A cliff** means you get *no shares* until you have stayed a full year.\n\n- Leave at 11 months: nothing\n- Reach 1 year: the first quarter lands at once\n- After that: a little more each month' : `You asked: ${t.slice(0, 80)}. ` + "This is a slower answer. ".repeat(10));
  r.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const w of a.split(/(?<= )/)) { r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`); await new Promise((x) => setTimeout(x, 25)); }
  r.end('data: [DONE]\n\n'); }); }).listen(Number(process.env.STUB_PORT || 7476), '127.0.0.1');
