import { Component, computed, inject, signal, type OnDestroy, type OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  UsageSettings,
  UsageSnapshot,
  UsageScope,
  UsagePairRequest,
} from '@focusloop/shared-types';
import { focusLoopApi } from '../core/app-state.service';
import { I18nService, type MessageKey } from '../core/i18n/i18n.service';
import { usageSiteName } from '@focusloop/shared-types';
import {
  aliasTarget,
  repairAlias,
  douyinBreakdown,
  remainingSeconds,
  usageKey,
  usageRows,
} from '../core/usage-view';

/** Local foreground totals, browser connectivity and daily limit controls. */
@Component({
  selector: 'fl-usage-panel',
  standalone: true,
  imports: [FormsModule],
  styles: [
    `
      :host {
        display: block;
      }
      .line {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: center;
      }
      form.line {
        align-items: end;
        margin: 16px 0;
      }
      label {
        display: grid;
        gap: 4px;
        min-width: 0;
      }
      select {
        font: inherit;
        background: var(--bg);
        color: var(--text);
        padding: 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
      }
      input {
        min-width: 0;
      }
      .item {
        padding: 16px 0;
        border-top: 1px solid var(--border);
      }
      strong {
        margin-right: auto;
        overflow-wrap: anywhere;
      }
      .amount {
        font-variant-numeric: tabular-nums;
      }
      progress {
        width: 100%;
        height: 9px;
        display: block;
        margin-top: 8px;
        max-width: 32rem;
        accent-color: var(--accent);
      }
      summary {
        padding: 5px 0;
        cursor: pointer;
      }
      details {
        margin-top: 14px;
      }
      .item strong {
        flex: 1 1 160px;
      }
    `,
  ],
  template: `
    <section data-testid="usage-panel">
      <h2 class="section-title">{{ t('usage.title') }}</h2>
      <div class="card">
        <div class="line">
          <strong role="status">{{ t(status()) }}</strong>
          @if (data(); as d) {
            <button
              class="btn"
              [disabled]="busy() || d.status === 'unsupported'"
              (click)="toggle(d.settings)"
            >
              {{ t(d.settings.enabled ? 'usage.disable' : 'usage.enable') }}
            </button>
          }
        </div>
        @if (data(); as d) {
          @if (error(); as message) {
            <p role="alert">{{ t(message) }}</p>
          }
          @if (!d.settings.enabled) {
            <p class="small muted">{{ t('usage.auto') }}</p>
          } @else if (!browsers()) {
            <p class="small muted">{{ t('usage.noBrowser') }}</p>
          }
          @for (row of visibleRows(); track row.key) {
            @if (row.limit && aliasTarget(row.key); as target) {
              <div class="line item small">
                <strong
                  >{{ label(row.key) }} ·
                  {{ t('usage.limit', { min: d.settings.limits[row.key]!.toString() }) }}</strong
                >
                @if (d.settings.limits[target]) {
                  <span>{{ t('usage.duplicate', { target: label(target) }) }}</span>
                } @else {
                  <span>{{ t('usage.legacy', { target: label(target) }) }}</span>
                  <button
                    class="btn btn--small"
                    [disabled]="busy()"
                    (click)="repair(d.settings, row.key, target)"
                  >
                    {{ t('usage.repair') }}
                  </button>
                }
                <button
                  class="btn btn--small"
                  [disabled]="busy()"
                  (click)="remove(d.settings, row.key)"
                >
                  {{ t('usage.remove') }}
                </button>
              </div>
            } @else {
              <div class="line item small">
                <strong
                  >{{ label(row.key) }}
                  @if (row.key === 'group:douyin' && (row.min || row.sec)) {
                    <span class="muted" style="display:block;font-weight:400;margin-top:4px">{{
                      breakdown()
                    }}</span>
                  }
                  @if (row.limit) {
                    <progress
                      [attr.aria-label]="label(row.key)"
                      [value]="row.min * 60 + row.sec"
                      [max]="row.limit * 60"
                    ></progress>
                  }
                </strong>
                <span class="amount">
                  {{ t('usage.time', { min: row.min.toString(), sec: row.sec.toString() }) }} /
                  {{
                    row.limit ? t('usage.limit', { min: row.limit.toString() }) : t('usage.free')
                  }}
                  @let left = remaining(row);
                  @if (left !== null) {
                    <div
                      [style.color]="
                        left === 0 ? 'var(--danger)' : left <= 60 ? 'var(--warn)' : null
                      "
                    >
                      {{
                        left === 0
                          ? t('usage.exhausted')
                          : t('usage.remaining', {
                              min: floor(left / 60).toString(),
                              sec: (left % 60).toString(),
                            })
                      }}
                    </div>
                  }
                </span>
                <button
                  class="btn btn--small"
                  (click)="
                    editor.open = true;
                    edit(row.key, d.settings.limits[row.key]);
                    duration.focus();
                    duration.select()
                  "
                >
                  {{ t(row.limit ? 'usage.edit' : 'usage.save') }}
                </button>
                @if (row.limit) {
                  @if (d.settings.enabled && row.limit <= 1435 && remaining(row) === 0) {
                    <button
                      class="btn btn--small"
                      [disabled]="busy()"
                      (click)="write(undefined, row.key)"
                    >
                      {{ t('usage.extend') }}
                    </button>
                  }
                  <button
                    class="btn btn--small"
                    [disabled]="busy()"
                    (click)="remove(d.settings, row.key)"
                  >
                    {{ t('usage.remove') }}
                  </button>
                }
              </div>
            }
          }
          @if (rows().length > compact().length) {
            <button
              class="btn btn--ghost"
              [attr.aria-expanded]="expanded()"
              (click)="expanded.set(!expanded())"
            >
              {{ t(expanded() ? 'usage.less' : 'usage.all') }}
            </button>
          }
          <details #editor class="small" data-testid="usage-editor">
            <summary>{{ t('usage.custom') }}</summary>
            <p class="small">{{ t('usage.connected') }} · {{ browsers() || t('usage.none') }}</p>
            <form class="line small" (ngSubmit)="save(d.settings)">
              <label
                >{{ t('usage.target') }}
                <select name="kind" [(ngModel)]="kind" (change)="name = ''">
                  <option value="app">{{ t('usage.app') }}</option>
                  <option value="site">{{ t('usage.site') }}</option>
                  <option value="group:browsers">{{ t('usage.browsers') }}</option>
                  <option value="group:douyin">{{ t('usage.douyin') }}</option>
                </select>
              </label>
              @if (kind === 'app' || kind === 'site') {
                <label
                  >{{ t(kind === 'app' ? 'usage.app' : 'usage.site') }}
                  <input
                    name="target"
                    (ngModelChange)="error.set(null)"
                    [(ngModel)]="name"
                    [placeholder]="kind === 'app' ? 'game.exe' : 'example.com'"
                  />
                </label>
              }
              @if (groupedSite) {
                <span role="status">{{ t('usage.siteScope') }}</span>
              }
              <label
                >{{ t('usage.minutes') }}
                <input
                  #duration
                  name="minutes"
                  type="number"
                  min="1"
                  max="1440"
                  step="1"
                  [(ngModel)]="minutes"
                />
              </label>
              <button
                class="btn btn--primary"
                [disabled]="busy() || (groupedSite && name.trim().toLowerCase() !== 'douyin.com')"
              >
                {{ t('usage.save') }}
              </button>
            </form>
          </details>
        }
        @if (data()?.settings?.enabled) {
          <details class="small" data-testid="usage-pair" (toggle)="onPairToggle($event)">
            <summary>
              {{ t('usage.share') }} ·
              {{
                t(
                  data()?.peerConnected
                    ? 'usage.linked'
                    : data()?.sharing
                      ? 'usage.authorized'
                      : 'usage.offlineOnly'
                )
              }}
            </summary>
            <p>{{ t('usage.shareHint') }}</p>
            @if (data()?.sharing || invitation()) {
              @if (invitation()) {
                <label
                  >{{ t('usage.privateCode') }}
                  <input readonly type="password" [value]="invitation()" autocomplete="off" />
                </label>
                <button type="button" class="btn" (click)="copyInvitation()">
                  {{ t(copyStatus()) }}
                </button>
              }
              <button
                type="button"
                class="btn"
                [disabled]="busy()"
                (click)="pair({ action: 'revoke' })"
              >
                {{ t('usage.revoke') }}
              </button>
            } @else {
              <div class="line">
                <label
                  >{{ t('usage.localIp')
                  }}<input [(ngModel)]="host" placeholder="192.168.1.10" [disabled]="busy()"
                /></label>
                <label
                  >{{ t('usage.scope')
                  }}<select [(ngModel)]="scope" [disabled]="busy()">
                    <option value="douyin">{{ t('usage.douyin') }}</option>
                    <option value="browsers">{{ t('usage.browsers') }}</option>
                    <option value="both">{{ t('usage.both') }}</option>
                  </select></label
                >
                <button
                  type="button"
                  class="btn"
                  [disabled]="busy() || !host.trim()"
                  (click)="pair({ action: 'invite', host: host.trim(), scope })"
                >
                  {{ t('usage.invite') }}
                </button>
              </div>
              <div class="line">
                <label
                  >{{ t('usage.enterCode')
                  }}<input
                    type="password"
                    autocomplete="off"
                    [disabled]="busy()"
                    [ngModel]="code"
                    (ngModelChange)="code = $event; preview.set(null)"
                /></label>
                <button
                  type="button"
                  class="btn"
                  [disabled]="busy() || !code.trim()"
                  (click)="pair({ action: 'preview', code: code.trim() })"
                >
                  {{ t('usage.inspect') }}
                </button>
              </div>
              @if (preview(); as selected) {
                <button
                  type="button"
                  class="btn btn--primary"
                  [disabled]="busy()"
                  (click)="pair({ action: 'join', code: code.trim(), scope: selected })"
                >
                  {{ t('usage.join') }} ·
                  {{
                    t(
                      selected === 'both'
                        ? 'usage.both'
                        : selected === 'douyin'
                          ? 'usage.douyin'
                          : 'usage.browsers'
                    )
                  }}
                </button>
              }
            }
          </details>
        }
        <details class="small muted">
          <summary>{{ t('usage.details') }}</summary>
          <p>{{ t('usage.hint') }} {{ t('usage.overlap') }}</p>
          <p>{{ t('usage.retention') }}</p>
          @if (hasHistory()) {
            <button class="btn btn--danger" [disabled]="busy()" (click)="clear()">
              {{ t('usage.clear') }}
            </button>
          }
        </details>
      </div>
    </section>
  `,
})
export class UsagePanelComponent implements OnInit, OnDestroy {
  readonly aliasTarget = aliasTarget;
  repair(settings: UsageSettings, key: string, target: string) {
    const limits = repairAlias(settings.limits, key);
    if (
      limits &&
      window.confirm(
        this.t(target === 'site:douyin.com' ? 'usage.confirmSiteRepair' : 'usage.confirmRepair', {
          from: this.label(key),
          to: this.label(target),
          min: String(settings.limits[key]),
        }),
      )
    )
      void this.write({ ...settings, limits });
  }
  readonly remaining = remainingSeconds;
  readonly floor = Math.floor;
  readonly t = inject(I18nService).t;
  readonly data = signal<UsageSnapshot | null>(null);
  readonly busy = signal(false);
  readonly error = signal<MessageKey | null>(null);
  readonly rows = computed(() => {
    const d = this.data();
    return d ? usageRows(d) : [];
  });
  readonly breakdown = computed(() => {
    const { app, web, remote } = douyinBreakdown(this.data()?.usedMs ?? {});
    const duration = (ms: number) =>
      this.t('usage.time', {
        min: String(Math.floor(ms / 60000)),
        sec: String(Math.floor(ms / 1000) % 60),
      });
    const local = this.t('usage.split', { app: duration(app), web: duration(web) });
    return remote ? local + ' · ' + this.t('usage.remoteTime', { time: duration(remote) }) : local;
  });
  readonly expanded = signal(false);
  readonly compact = computed(() => {
    const rows = this.rows();
    const limited = rows.filter((row) => row.limit);
    const top = rows
      .filter(
        (row) =>
          !row.limit &&
          (row.min || row.sec) &&
          !['app:douyin.exe', 'site:douyin.com', 'group:browsers'].includes(row.key),
      )
      .slice(0, 3);
    return [...limited, ...top];
  });
  readonly visibleRows = computed(() => (this.expanded() ? this.rows() : this.compact()));
  readonly browsers = computed(() =>
    Array.from(new Set(this.data()?.connectedBrowsers))
      .map((b) => (b === 'chrome' ? 'Chrome' : b === 'edge' ? 'Edge' : b))
      .join(', '),
  );
  readonly status = computed<MessageKey>(() => {
    switch (this.data()?.status) {
      case 'running':
        return 'usage.running';
      case 'idle':
        return 'usage.idle';
      case 'denied':
        return 'usage.denied';
      case 'unidentified':
        return 'usage.unidentified';
      case 'disabled':
        return 'usage.disabled';
      case 'unsupported':
        return 'usage.unsupported';
      default:
        return 'usage.unavailable';
    }
  });
  readonly hasHistory = computed(() => this.data()?.hasHistory ?? false);
  kind = 'group:douyin';
  name = '';
  minutes = 30;
  host = '';
  scope: UsageScope = 'douyin';
  code = '';
  readonly preview = signal<UsageScope | null>(null);
  readonly invitation = signal('');
  readonly copyStatus = signal<MessageKey>('usage.copy');
  async copyInvitation() {
    const value = this.invitation();
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (this.invitation() === value) this.copyStatus.set('usage.copied');
    } catch {
      if (this.invitation() === value) this.copyStatus.set('usage.copyFailed');
    }
  }
  private pairRevision = 0;
  onPairToggle(event: Event): void {
    if (!(event.target as HTMLDetailsElement).open) this.forgetCode();
  }
  private forgetCode(): void {
    this.pairRevision++;
    this.copyStatus.set('usage.copy');
    this.code = '';
    this.preview.set(null);
    this.invitation.set('');
  }
  async pair(request: UsagePairRequest): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.revision++;
    const epoch = this.pairRevision;
    try {
      const result = await focusLoopApi().usagePair(request);
      if (epoch === this.pairRevision) {
        this.forgetCode();
        if (request.action === 'invite') this.invitation.set(result);
        if (
          request.action === 'preview' &&
          (result === 'douyin' || result === 'browsers' || result === 'both')
        ) {
          this.preview.set(result);
          this.code = request.code;
        }
      }
    } catch {
      this.forgetCode();
      this.error.set('usage.pairFailed');
    } finally {
      this.busy.set(false);
      await this.refresh();
    }
  }
  private timer?: number;
  private revision = 0;
  private reading = false;

  ngOnInit(): void {
    void this.refresh();
    this.timer = window.setInterval(() => void this.refresh(), 3000);
  }

  ngOnDestroy(): void {
    this.forgetCode();
    window.clearInterval(this.timer);
    this.revision++;
  }

  private async refresh(): Promise<void> {
    if (this.busy() || this.reading) return;
    this.reading = true;
    const revision = this.revision;
    try {
      const result = await focusLoopApi().getUsage();
      if (revision === this.revision) this.data.set(result);
    } catch {
      if (revision === this.revision) this.data.set(null);
    } finally {
      this.reading = false;
    }
  }

  label(key: string): string {
    if (key === 'group:browsers') return this.t('usage.browsers');
    if (key === 'group:douyin') return this.t('usage.douyin');
    return (
      this.t(key.startsWith('app:') ? 'usage.app' : 'usage.site') +
      ' · ' +
      key.slice(key.indexOf(':') + 1)
    );
  }

  edit(key: string, limit?: number): void {
    const split = key.indexOf(':');
    this.kind = key.startsWith('group:') ? key : key.slice(0, split);
    this.name = key.slice(split + 1);
    this.minutes = limit ?? 30;
  }

  toggle(settings: UsageSettings): void {
    void this.write({ ...settings, enabled: !settings.enabled });
  }

  get groupedSite() {
    return this.kind === 'site' && usageSiteName(this.name) === 'douyin.com';
  }
  save(settings: UsageSettings): void {
    const key = usageKey(this.kind, this.name, this.minutes);
    if (!key) return this.error.set(this.groupedSite ? 'usage.siteScope' : 'usage.invalid');
    void this.write({ ...settings, limits: { ...settings.limits, [key]: this.minutes } });
  }

  remove(settings: UsageSettings, key: string): void {
    const limits = { ...settings.limits };
    delete limits[key];
    void this.write({ ...settings, limits });
  }

  clear(): void {
    if (window.confirm(this.t('usage.confirm'))) void this.write();
  }

  protected async write(settings?: UsageSettings, extension?: string): Promise<void> {
    if (this.busy()) return;
    if (!settings?.enabled && !extension) this.forgetCode();
    this.busy.set(true);
    this.error.set(null);
    this.revision++;
    try {
      const api = focusLoopApi();
      this.data.set(
        await (extension !== undefined
          ? api.extendUsage(extension)
          : settings
            ? api.setUsage(settings)
            : api.clearUsage()),
      );
    } catch {
      this.error.set('usage.failed');
    } finally {
      this.busy.set(false);
    }
  }
}
