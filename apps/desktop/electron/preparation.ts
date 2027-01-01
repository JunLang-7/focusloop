import { randomBytes } from 'node:crypto';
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
  let key = store.getMeta(SECRET_KEY) ?? '';
  const address = options.address ?? phoneAddress;
  let nextNetworkCheck = 0;
  const view = (): PreparationView => ({ round, history, link, qr });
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
    if (broadcast) server?.send(round);
    publish();
    return round;
  }
  function disconnect() {
    generation++;
    server?.close();
    server = null;
    qr = null;
    link = 'off';
  }
  async function connect() {
    disconnect();
    const attempt = generation;
    const host = address();
    nextNetworkCheck = now() + 15_000;
    link = 'unavailable';
    if (host) {
      try {
        const image = await toDataURL('focusloop-v1:' + host + ':' + key, {
          margin: 3,
          width: 208,
        });
        if (attempt !== generation) return;
        const listener = await listenForPhone({
          host,
          key,
          merge: (peer) => update(mergePreparation(round, peer), false),
          status: (connected) => {
            link = connected ? 'connected' : 'waiting';
            publish();
          },
        });
        if (attempt !== generation) {
          listener.close();
          return;
        }
        server = listener;
        qr = image;
        link = 'waiting';
      } catch {
        /* Keep the local timer usable even on a network that refuses a listener. */
      }
    }
    if (attempt === generation) publish();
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
      if (action === 'pair') {
        if (!key) {
          key = randomBytes(32).toString('hex');
          store.setMeta(SECRET_KEY, key);
        }
        await connect();
      } else if (action === 'unpair') {
        disconnect();
        key = '';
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
        if (server?.host !== address()) void connect();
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
