import type { FocusLoopStore } from '@focusloop/persistence';

/** Only opted-in group counters leave an installation. Never forward another peer's totals. */
export type SharedGroup = 'group:douyin' | 'group:browsers';
export interface GroupUpdate {
  day: string;
  group: SharedGroup;
  ms: number;
}

const groups: readonly SharedGroup[] = ['group:douyin', 'group:browsers'];
type Counters = Readonly<Record<string, number>>;
type Grants = ReadonlyMap<string, readonly SharedGroup[]>;

export function pendingUsage(
  days: ReadonlyMap<string, Counters>,
  allowed: readonly SharedGroup[],
): GroupUpdate[] {
  const updates: GroupUpdate[] = [];
  for (const [day, counts] of days) {
    for (const group of groups) {
      const ms = counts[group];
      if (
        allowed.includes(group) &&
        ms !== undefined &&
        Number.isSafeInteger(ms) &&
        ms > 0 &&
        ms <= 172800000
      ) {
        updates.push({ day, group, ms });
      }
    }
  }
  return updates;
}

/** Peer identity comes from the authenticated transport, never from the update.
 * Local rules remain authoritative. Offline concurrent use counts on both devices.
 * Revocation removes a peer's state; pairing again must use a new identity.
 */
export class UsageLedger {
  private readonly peers = new Map<string, Map<string, Map<SharedGroup, number>>>();
  private grants: Grants = new Map();
  private days = new Set<string>();

  constructor(private readonly localId: string) {}

  configure(grants: Grants, dates: readonly string[]) {
    if (dates.length > 7) throw new RangeError('Too many usage dates');
    this.days = new Set(dates);
    this.grants = new Map([...grants].map(([peer, allowed]) => [peer, [...allowed]]));
    for (const [peer, days] of this.peers) {
      const allowed = this.grants.get(peer);
      if (!allowed) {
        this.peers.delete(peer);
        continue;
      }
      for (const [day, counts] of days) {
        if (!this.days.has(day)) {
          days.delete(day);
          continue;
        }
        for (const key of counts.keys()) if (!allowed.includes(key)) counts.delete(key);
      }
    }
  }

  receive(peer: string, value: unknown): boolean {
    const allowed = this.grants.get(peer);
    if (
      !peer ||
      peer === this.localId ||
      !allowed ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    )
      return false;
    const input = value as Partial<GroupUpdate>;
    const { day, group, ms } = input;
    if (
      Object.keys(input).length !== 3 ||
      typeof day !== 'string' ||
      !this.days.has(day) ||
      !group ||
      !groups.includes(group) ||
      !allowed.includes(group) ||
      typeof ms !== 'number' ||
      !Number.isSafeInteger(ms) ||
      ms <= 0 ||
      ms > 172800000
    )
      return false;
    const days = this.peers.get(peer) ?? new Map<string, Map<SharedGroup, number>>();
    const counts = days.get(day) ?? new Map<SharedGroup, number>();
    if (ms <= (counts.get(group) ?? 0)) return false;
    counts.set(group, ms);
    days.set(day, counts);
    this.peers.set(peer, days);
    return true;
  }

  combined(day: string, local: Counters): Record<string, number> {
    const result = { ...local };
    for (const days of this.peers.values()) {
      for (const [key, ms] of days.get(day) ?? []) result[key] = (result[key] ?? 0) + ms;
    }
    return result;
  }

  /** Local persistence only. Outbound sync must always use pendingUsage on local counters. */
  checkpoint(): string {
    const rows: [string, GroupUpdate][] = [];
    for (const [peer, days] of this.peers) {
      for (const [day, counts] of days) {
        for (const [group, ms] of counts) rows.push([peer, { day, group, ms }]);
      }
    }
    return JSON.stringify({ owner: this.localId, rows });
  }
}

type LocalStore = Pick<FocusLoopStore, 'getMeta' | 'setMeta'>;
const PEERS = 'usage-peer-counters-v1';
export function clearPeerUsage(store: LocalStore) {
  store.setMeta(PEERS, 'null');
}

/** Rebuild only with currently authorized identities. Stored data never grants access. */
export function openUsageLedger(
  store: LocalStore,
  localId: string,
  grants: Grants,
  dates: readonly string[],
) {
  if (!localId) throw new Error('Missing device identity');
  grants = new Map([...grants].map(([id, keys]) => [id, [...keys]]));
  dates = [...dates];
  function restore(raw: string | null) {
    const next = new UsageLedger(localId);
    next.configure(grants, dates);
    if (raw) {
      const data = JSON.parse(raw) as { owner?: unknown; rows?: unknown } | null;
      if (data?.owner === localId && Array.isArray(data.rows)) {
        for (const row of data.rows) {
          if (Array.isArray(row) && row.length === 2 && typeof row[0] === 'string')
            next.receive(row[0], row[1]);
        }
      }
    }
    return next;
  }
  const raw = store.getMeta(PEERS);
  let ledger = restore(raw);
  const pruned = ledger.checkpoint();
  if (raw !== pruned) store.setMeta(PEERS, pruned);
  function commit(next: UsageLedger) {
    if (store.getMeta(PEERS) !== ledger.checkpoint()) throw new Error('Stale usage ledger');
    store.setMeta(PEERS, next.checkpoint());
    ledger = next;
  }
  return {
    receive(peer: string, value: unknown) {
      const next = restore(ledger.checkpoint());
      if (!next.receive(peer, value)) return false;
      commit(next);
      return true;
    },
    configure(allowed: Grants, days: readonly string[]) {
      const next = restore(ledger.checkpoint());
      next.configure(allowed, days);
      commit(next);
      grants = new Map([...allowed].map(([id, keys]) => [id, [...keys]]));
      dates = [...days];
    },
    combined(day: string, local: Counters) {
      return ledger.combined(day, local);
    },
  };
}
