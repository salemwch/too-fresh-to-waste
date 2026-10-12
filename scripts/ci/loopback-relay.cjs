/*
 * Forwards 127.0.0.1:<port> in the job container to a service container, so
 * the job reaches MongoDB on the loopback address, the way a developer machine
 * reaches the docker compose container through its published port.
 *
 * Why not use the service alias: the migration suites and the migration CLI
 * decide "local or remote" from the parsed connection string alone, and only
 * loopback counts as local (scripts/migrations/fix-wrongly-expired-orders.ts).
 * That rule protects production and is not widened for CI. GitLab's Docker
 * executor cannot publish a service port onto the job's loopback, so this
 * relay does it. The replica set member is already registered as
 * localhost:27017 (mongo-replset-init.cjs), so the address now matches too.
 *
 * Usage: node scripts/ci/loopback-relay.cjs <port> <target-host> [<target-port>]
 */
'use strict';

const net = require('node:net');

const [portArg, targetHost, targetPortArg] = process.argv.slice(2);
const port = Number(portArg);
const targetPort = Number(targetPortArg ?? portArg);

if (!Number.isInteger(port) || !Number.isInteger(targetPort) || !targetHost) {
  console.error('Usage: node scripts/ci/loopback-relay.cjs <port> <target-host> [<target-port>]');
  process.exit(2);
}

const server = net.createServer(client => {
  const upstream = net.connect({ host: targetHost, port: targetPort });
  const closeBoth = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', closeBoth);
  upstream.on('error', closeBoth);
  client.on('close', closeBoth);
  upstream.on('close', closeBoth);
  client.pipe(upstream);
  upstream.pipe(client);
});

server.on('error', error => {
  console.error(`loopback relay failed: ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`loopback relay 127.0.0.1:${port} -> ${targetHost}:${targetPort}`);
});
