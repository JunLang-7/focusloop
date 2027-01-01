// Run behind a WebSocket-capable HTTPS proxy on the same host, with Node 24.
import { startRelay } from '../electron/bridge/relay-server.ts';

const relay = startRelay(Number(process.env.PORT || 47900));
relay.on('error', () => {
  console.error('Cannot start the preparation relay. Check PORT and the loopback listener.');
  process.exitCode = 1;
});
function stop() {
  relay.close();
  for (const peer of relay.clients) peer.terminate();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
