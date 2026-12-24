// harness/bridge.mjs — what a harness starts as its "fastagent": a pipe between it and Orbit, which has the real one (harness/index.mjs).
// So all harnesses share one fastagent, with Orbit's guards in front of it and its questions on the orb.
import net from 'node:net';
const s = net.createConnection(process.argv[2]);
process.stdin.pipe(s); s.pipe(process.stdout);
s.on('error', () => process.exit(1)); s.on('close', () => process.exit(0));
