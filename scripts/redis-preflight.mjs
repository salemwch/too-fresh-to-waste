// Asks the Redis the real-database suites will use (REDIS_HOST / REDIS_PORT,
// default localhost:6379) for AUTH with REDIS_PASSWORD, then PING. Exit 0 when
// both succeed; otherwise exit 1 and one line saying why.
//
// Why: on 2026-11-01 another project's password-less Valkey held port 6379, so
// the docker-compose Redis never started. Three suites failed on AUTH, their
// clients kept reconnecting, and Jest sat for an hour after the run had ended,
// while the suites that tolerated the AUTH error wrote their keys into the
// other project's database. Run by `ensure_local_redis` in local-db-env.sh. The password arrives through the environment, never argv.
import net from 'node:net';

const host = process.env.REDIS_HOST ?? 'localhost';
const port = Number(process.env.REDIS_PORT ?? '6379');
const password = process.env.REDIS_PASSWORD ?? '';
const TIMEOUT_MS = 3000;

/** A RESP array of bulk strings, the form every Redis command is sent in. */
const command = (...args) =>
  `*${args.length}\r\n${args.map(a => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;

function fail(reason) {
  process.stdout.write(`${reason}\n`);
  process.exit(1);
}

if (!Number.isInteger(port) || port <= 0)
  fail(`REDIS_PORT is not a port: ${process.env.REDIS_PORT}`);
const socket = net.connect({ host, port });
socket.setTimeout(TIMEOUT_MS, () => fail(`no answer from ${host}:${port} in ${TIMEOUT_MS} ms`));
socket.on('error', error => fail(`${host}:${port} unreachable (${error.code ?? error.message})`));
socket.on('connect', () => socket.write(command('AUTH', password) + command('PING')));

let buffered = '';
socket.on('data', chunk => {
  buffered += chunk.toString('utf8');
  const replies = buffered.split('\r\n').filter(Boolean);
  if (replies.length < 2) return;
  const [auth, ping] = replies;
  socket.destroy();
  // Redis error replies never echo the password: `<password>` in one is literal.
  if (auth !== '+OK') fail(`${host}:${port} refused the password: ${auth.slice(1)}`);
  if (ping !== '+PONG') fail(`${host}:${port} answered PING with ${ping}`);
  process.exit(0);
});
