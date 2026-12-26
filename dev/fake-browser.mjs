// A stand-in for the benchmark's private browser: it only says that it is there.
import { createServer } from 'node:http';
const port = Number(process.argv.find((a) => a.startsWith('--remote-debugging-port='))?.split('=')[1]);
createServer((q, r) => r.end('{}')).listen(port, '127.0.0.1');
