import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  PREPARATION_MINUTES,
  preparationDue,
  type PreparationCommand,
  type PreparationView,
} from '@focusloop/shared-types';
import { AppStateService, focusLoopApi } from '../core/app-state.service';
import { I18nService } from '../core/i18n/i18n.service';
import { formatClock, formatDuration } from '../core/format';

/** Renders the main process clock. Recreating the page never starts another round. */
@Component({
  selector: 'fl-preparation',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './preparation.component.css',
  template: `
    @if (view(); as data) {
      @let round = data.round;
      @let due = deadline(round);
      @let waiting = due !== null;
      @let late = due !== null && now() >= due;
      @let focused = round.focusedAt !== null && round.closedAt === null;
      @let skipped = round.openedAt > 0 && round.closedAt !== null && round.focusedAt === null;
      @if (compact()) {
        @if (waiting) {
          <span class="small" [class.late]="late" data-testid="preparation-compact"
            >{{ t(late ? 'prep.due' : 'prep.ready') }} ·
            {{ duration(now() - round.openedAt) }}</span
          >
        }
      } @else {
        <section class="card" [class.preparing]="waiting" data-testid="preparation">
          <div class="line">
            <div class="reading">
              <strong class="time" role="timer" data-testid="preparation-time">
                {{
                  waiting || focused
                    ? duration(now() - (round.focusedAt ?? round.openedAt))
                    : round.focusedAt !== null
                      ? duration(round.focusedAt - round.openedAt)
                      : duration(0)
                }}
              </strong>
              <div>
                <strong role="status" [class.late]="late">{{
                  t(
                    late
                      ? 'prep.due'
                      : waiting
                        ? 'prep.ready'
                        : focused
                          ? 'prep.focused'
                          : round.focusedAt !== null
                            ? 'prep.closed'
                            : 'prep.idle'
                  )
                }}</strong>
                <p class="small muted">
                  @if (waiting) {
                    {{ late ? t('prep.putDown') : t('prep.when', { time: clock(due) }) }}
                  } @else if (round.focusedAt !== null) {
                    {{ t('prep.took', { duration: duration(round.focusedAt - round.openedAt) }) }}
                  } @else if (skipped) {
                    {{ t('prep.skipped') }}
                  } @else {
                    {{ t('prep.idleHint') }}
                  }
                </p>
              </div>
            </div>
            <div class="actions">
              @if (waiting) {
                <select
                  [attr.aria-label]="t('prep.delay')"
                  data-testid="preparation-minutes"
                  (change)="choose($event)"
                >
                  @for (m of minutes; track m) {
                    <option [value]="m" [selected]="round.minutes === m">
                      {{ t('prep.minutes', { count: '' + m }) }}
                    </option>
                  }
                </select>
                <button
                  class="btn btn--ghost"
                  type="button"
                  (click)="act('restart')"
                  data-testid="preparation-restart"
                >
                  {{ t('prep.restart') }}
                </button>
                <button
                  class="btn btn--ghost"
                  type="button"
                  (click)="act('close')"
                  data-testid="preparation-skip"
                >
                  {{ t('prep.skip') }}
                </button>
                <button
                  class="btn btn--primary"
                  type="button"
                  (click)="act('focus')"
                  data-testid="preparation-start"
                >
                  {{ t('prep.start') }}
                </button>
              } @else if (!studying()) {
                @if (!focused) {
                  <select
                    [attr.aria-label]="t('prep.delay')"
                    data-testid="preparation-minutes"
                    (change)="choose($event)"
                  >
                    @for (m of minutes; track m) {
                      <option [value]="m" [selected]="round.minutes === m">
                        {{ t('prep.minutes', { count: '' + m }) }}
                      </option>
                    }
                  </select>
                  <button
                    class="btn btn--primary"
                    type="button"
                    (click)="act('open')"
                    data-testid="preparation-next"
                  >
                    {{ t(round.focusedAt !== null ? 'prep.again' : 'prep.begin') }}
                  </button>
                } @else {
                  <button
                    class="btn"
                    type="button"
                    (click)="act('close')"
                    data-testid="preparation-next"
                  >
                    {{ t('prep.end') }}
                  </button>
                }
              }
            </div>
          </div>
          @if (waiting) {
            <div class="track">
              <div
                [class.due]="late"
                [style.width.%]="progress(now() - round.openedAt, round.minutes)"
              ></div>
            </div>
          }
          <div class="foot">
            <button
              type="button"
              class="text-button"
              [attr.aria-expanded]="pairing()"
              (click)="pairing.set(!pairing())"
              data-testid="preparation-phone"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <rect x="5" y="1.5" width="10" height="17" rx="2" />
                <path d="M9 15.5h2" />
              </svg>
              {{ t(linkLabel[data.link]) }}
            </button>
            <button
              type="button"
              class="text-button"
              [attr.aria-expanded]="records()"
              (click)="records.set(!records())"
              data-testid="preparation-history"
            >
              {{ t('prep.history') }} · {{ data.history.length }}
            </button>
          </div>
          @if (pairing()) {
            <div class="extra line">
              <div class="instructions">
                <strong>{{ t('prep.pair') }}</strong>
                <p class="muted small">
                  {{ t(data.relayEnabled ? 'prep.relayHint' : 'prep.pairHint') }}
                </p>
                @if (data.relayHost) {
                  <p class="small muted relay-host">
                    {{ t('prep.relayHost', { host: data.relayHost }) }}
                  </p>
                }
                @if (data.link === 'reconnecting') {
                  <p class="late small" role="status">{{ t('prep.relayRetry') }}</p>
                }
                @if (data.link === 'unavailable') {
                  <p class="late small" role="status">{{ t('prep.unavailable') }}</p>
                }
                <div class="actions">
                  @if (data.link === 'off' || data.link === 'unavailable') {
                    <button
                      type="button"
                      class="btn btn--small"
                      data-testid="preparation-pair"
                      (click)="act('pair')"
                      [disabled]="busy()"
                    >
                      {{ t(data.link === 'off' ? 'prep.enable' : 'prep.retry') }}
                    </button>
                  }
                  @if (data.relayHost && !data.relayEnabled) {
                    <button
                      type="button"
                      class="btn btn--small"
                      data-testid="preparation-relay"
                      [disabled]="busy()"
                      (click)="act('pair-relay')"
                    >
                      {{ t('prep.enableRelay') }}
                    </button>
                  }
                  @if (data.link !== 'off') {
                    <button
                      type="button"
                      class="btn btn--small"
                      data-testid="preparation-unpair"
                      (click)="act('unpair')"
                    >
                      {{ t('prep.disable') }}
                    </button>
                  }
                </div>
              </div>
              @if (data.qr) {
                <img
                  [src]="data.qr"
                  [alt]="t('prep.qr')"
                  [width]="data.relayEnabled ? 240 : 168"
                  [height]="data.relayEnabled ? 240 : 168"
                  data-testid="preparation-qr"
                />
              }
            </div>
          }
          @if (records()) {
            <div class="extra">
              <p class="muted small">{{ t('prep.help') }}</p>
              @for (record of data.history; track record.openedAt) {
                <div class="line small" data-testid="preparation-record">
                  <span
                    >{{ day(record.openedAt) }} · {{ clock(record.openedAt) }} –
                    {{ clock(record.focusedAt) }}</span
                  >
                  <strong>{{ duration(record.focusedAt - record.openedAt) }}</strong>
                </div>
              }
            </div>
          }
          @if (failed()) {
            <p class="late" role="alert">{{ t('prep.error') }}</p>
          }
        </section>
      }
    }
  `,
})
export class PreparationComponent {
  private readonly api = focusLoopApi();
  private readonly state = inject(AppStateService);
  readonly compact = input(false);
  protected readonly view = signal<PreparationView | null>(null);
  protected readonly t = inject(I18nService).t;
  protected readonly minutes = PREPARATION_MINUTES;
  protected readonly linkLabel = {
    off: 'prep.pair',
    waiting: 'prep.waiting',
    connected: 'prep.connected',
    unavailable: 'prep.offline',
    relay: 'prep.relayConnected',
    reconnecting: 'prep.reconnecting',
  } as const;
  protected readonly now = signal(Date.now());
  protected readonly pairing = signal(false);
  protected readonly records = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly duration = formatDuration;
  protected readonly deadline = preparationDue;
  constructor() {
    const off = this.api.onPreparation((data) => this.view.set(data));
    void this.api.getPreparation().then((data) => this.view.update((current) => current ?? data));
    const interval = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => {
      off();
      clearInterval(interval);
    });
  }
  protected progress(ms: number, minutes: number) {
    return Math.min(100, Math.max(0, (ms * 100) / (minutes * 60_000)));
  }
  protected clock(time: number) {
    return formatClock(new Date(time).toISOString(), this.state.clockFormat());
  }
  protected day(time: number) {
    return new Date(time).toLocaleDateString(this.state.locale());
  }
  protected studying() {
    const session = this.state.snapshot()?.session;
    return session && (session.currentTaskId || session.completedTaskIds.length > 0);
  }
  protected choose(event: Event) {
    const value = Number((event.target as HTMLSelectElement).value);
    const minutes = this.minutes.find((m) => m === value);
    if (minutes) void this.act(minutes);
  }
  protected async act(action: PreparationCommand) {
    this.failed.set(false);
    this.busy.set(true);
    try {
      await this.api.changePreparation(action);
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
