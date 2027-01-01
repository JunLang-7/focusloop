import { randomBytes } from 'node:crypto';
import { isRelayHost, parsePairing } from '@focusloop/phone-link';
import { connectRelay, type RelayStatus } from './bridge/phone-relay';
import { toDataURL } from 'qrcode';
import {
  changePreparation,
  mergePreparation,
  preparationDue,
  preparationLog,
  restorePreparation,
  type Preparation,
  type PreparationCommand,
  type PreparationView,
} from '@focusloop/shared-types';
import { listenForPhone, phoneAddress } from './bridge/phone';

const TIMER_KEY = 'preparation:v1';
const SECRET_KEY = 'preparation:phone';
interface Options {
  store: { getMeta(key: string): string | null; setMeta(key: string, value: string): void };
  now(): number;
  studying(): boolean;
  publish(view: PreparationView): void;
  notify(): void;
  dismiss(): void;
  address?: () => string | undefined;
  relayHost?: string;
}

/** Main-process ownership keeps the timer alive in the tray and independent of renderer reloads. */
export function createPreparation(options: Options) {
  const { store, now } = options;
  let { round, history } = restorePreparation(store.getMeta(TIMER_KEY));
  let notified = Number(store.getMeta('preparation:notified'));
  let link: PreparationView['link'] = 'off';
  let qr: string | null = null;
  let server: Awaited<ReturnType<typeof listenForPhone>> | null = null;
  let generation = 0;
  const relayHost = isRelayHost(options.relayHost) ? options.relayHost : undefined;
  const saved = store.getMeta(SECRET_KEY) ?? '';
  const invitation = parsePairing(saved);
  let key = invitation?.key ?? (/^[a-f0-9]{64}$/.test(saved) ? saved : '');
  let room = invitation?.relay === relayHost ? invitation?.room : undefined;
  let relay: ReturnType<typeof connectRelay> | undefined;
  let relayStatus: RelayStatus | undefined;
  let localConnected = false;
  const address = options.address ?? phoneAddress;
  let nextNetworkCheck = 0;
  let hostAtLastAttempt: string | undefined;
  const view = (): PreparationView => ({
    round,
    history,
    link,
    qr,
    relayHost,
    relayEnabled: !!room,
  });
  const publish = () => options.publish(view());
  function save() {
    store.setMeta(TIMER_KEY, JSON.stringify({ round, history }));
  }
  function update(next: Preparation, broadcast = true) {
    if (JSON.stringify(next) === JSON.stringify(round)) return round;
    if (preparationDue(next) !== preparationDue(round)) options.dismiss();
    round = next;
    history = preparationLog(history, round);
    save();
    if (broadcast) {
      server?.send(round);
      relay?.send(round);
    }
    publish();
    return round;
  }
  function disconnect() {
    generation++;
    server?.close();
    server = null;
    relay?.close();
    relay = undefined;
    relayStatus = undefined;
    localConnected = false;
    qr = null;
    link = 'off';
  }
  function refreshLink() {
    if (localConnected) link = 'connected';
    else if (relayStatus === 'connected') link = 'relay';
    else if (relayStatus === 'reconnecting') link = 'reconnecting';
    else link = qr ? 'waiting' : 'unavailable';
    publish();
  }
  function invitationText(host?: string) {
    if (room && relayHost) return ['focusloop-v2', host ?? '-', relayHost, room, key].join(':');
    return 'focusloop-v1:' + host + ':' + key;
  }
  async function connect() {
    disconnect();
    const attempt = generation;
    const host = address();
    hostAtLastAttempt = host;
    nextNetworkCheck = now() + 15_000;
    link = 'unavailable';
    if (room && relayHost) {
      relayStatus = 'reconnecting';
      relay = connectRelay({
        relay: relayHost,
        room,
        key,
        merge(peer) {
          const merged = update(mergePreparation(round, peer), false);
          server?.send(merged);
          return merged;
        },
        status(state) {
          if (attempt !== generation) return;
          relayStatus = state;
          refreshLink();
        },
      });
    }
    if (host) {
      try {
        const listener = await listenForPhone({
          host,
          key,
          merge(peer) {
            if (attempt !== generation) throw new Error('Pairing revoked');
            const merged = update(mergePreparation(round, peer), false);
            relay?.send(merged);
            return merged;
          },
          status(connected) {
            if (attempt !== generation) return;
            localConnected = connected;
            refreshLink();
          },
        });
        if (attempt !== generation) {
          listener.close();
          return;
        }
        server = listener;
      } catch {
        // A failed LAN listener can still use a relay-only invitation.
      }
    }
    if (attempt !== generation) return;
    if (server || relay) {
      const image = await toDataURL(invitationText(server?.host), {
        margin: 3,
        width: 320,
      });
      if (attempt !== generation) return;
      qr = image;
    }
    refreshLink();
  }
  function open() {
    if (!options.studying()) update(changePreparation(round, 'open', now()));
  }
  if (options.studying() && preparationDue(round) !== null)
    round = changePreparation(round, 'close', now());
  save();
  if (/^[a-f0-9]{64}$/.test(key)) void connect();
  return {
    view,
    open,
    async command(action: PreparationCommand) {
      if (action === 'pair' || action === 'pair-relay') {
        if (action === 'pair-relay' && !relayHost) throw new Error('Relay unavailable');
        if (!key) key = randomBytes(32).toString('hex');
        if (action === 'pair-relay') room ??= randomBytes(16).toString('hex');
        store.setMeta(SECRET_KEY, room ? invitationText() : key);
        await connect();
      } else if (action === 'unpair') {
        disconnect();
        key = '';
        room = undefined;
        store.setMeta(SECRET_KEY, '');
        publish();
      } else if (action === 'open' || action === 'restart') {
        if (!options.studying()) update(changePreparation(round, action, now()));
      } else update(changePreparation(round, action, now()));
      return view();
    },
    tick() {
      if (key && now() >= nextNetworkCheck) {
        nextNetworkCheck = now() + 15_000;
        if (hostAtLastAttempt !== address() || (!relay && !server && hostAtLastAttempt))
          void connect();
      }
      const due = preparationDue(round);
      if (due === null || now() < due || notified === round.openedAt || options.studying()) return;
      notified = round.openedAt;
      store.setMeta('preparation:notified', String(notified));
      options.notify();
    },
    reset() {
      disconnect();
      key = '';
      room = undefined;
      notified = 0;
      options.dismiss();
      ({ round, history } = restorePreparation(null));
      publish();
    },
    dispose() {
      disconnect();
      options.dismiss();
    },
  };
}

export type PreparationController = ReturnType<typeof createPreparation>;
