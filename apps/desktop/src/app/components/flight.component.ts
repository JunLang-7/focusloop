import { Component, input, inject } from '@angular/core';
import { I18nService } from '../core/i18n/i18n.service';
import type { FocusPhase } from '../core/focus-phase';

/** One quiet travelling companion for the home and focus screens. */
@Component({
  selector: 'fl-flight',
  standalone: true,
  styles: [
    `
      :host {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
        color: var(--text);
        font-size: 13px;
      }
      svg {
        display: block;
        width: var(--flight-width, 150px);
        max-width: 40%;
        overflow: visible;
      }
      .pilot {
        transform-origin: 40px 46px;
      }
      .wing {
        transition: transform 1s linear;
      }
      @media (prefers-reduced-motion: no-preference) {
        .pilot {
          animation: breathe 5s ease-in-out infinite;
        }
        @keyframes breathe {
          50% {
            transform: translateY(-2px);
          }
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .wing {
          transition: none;
        }
      }
    `,
  ],
  template: `
    <svg viewBox="0 0 232 76" aria-hidden="true">
      <path
        d="M52 50 Q130 -23 217 39"
        fill="none"
        stroke="var(--accent)"
        stroke-width="2"
        stroke-dasharray="3 6"
        stroke-linecap="round"
      />
      <circle
        cx="217"
        cy="39"
        r="6"
        fill="var(--bg-elevated)"
        stroke="var(--accent)"
        stroke-width="3"
      />
      <g
        class="wing"
        [attr.transform]="
          'translate(' +
          (77 + 136 * progress()) +
          ' ' +
          (32 - 102 * progress() + 109 * progress() * progress()) +
          ') rotate(' +
          (-32 + 60 * progress()) +
          ')'
        "
      >
        <path d="M-13 -3L14 0 -13 11 -7 3Z" fill="var(--accent-strong)" />
        <path d="M-7 3L14 0 -5 6Z" fill="var(--accent)" />
      </g>
      <g class="pilot" stroke="#16483f" stroke-width="2.5" stroke-linejoin="round">
        <ellipse cx="34" cy="66" rx="33" ry="5" fill="#245951" opacity=".15" stroke="none" />
        <path
          d="M12 60Q1 44 10 29C5 7 29 5 33 18L41 18C52 3 70 16 62 33Q76 65 39 65Q20 66 12 60"
          fill="#8cd6a5"
        />
        <ellipse cx="35" cy="52" rx="22" ry="12" fill="#fff3ce" stroke="none" />
        @if (mode() === 'paused' || mode() === 'complete') {
          <path d="M14 26q5 -6 10 0M47 26q5 -6 10 0" fill="none" stroke-linecap="round" />
        } @else {
          <circle cx="21" cy="24" r="2.8" fill="#16483f" />
          <circle cx="51" cy="24" r="2.8" fill="#16483f" />
        }
        <path d="M31 32q5 5 10 0" fill="none" stroke-linecap="round" />
        <path d="M12 35h6M53 35h6" stroke="#ee9581" stroke-width="4" stroke-linecap="round" />
        <path d="M9 42Q29 51 62 42L61 49Q34 57 11 49Z" fill="#ffb564" />
        <path d="M16 47L1 55L9 63L22 50Z" fill="#ffb564" />
        <path d="M11 63Q17 52 25 64ZM45 64Q54 51 60 63Z" fill="#8cd6a5" />
      </g>
    </svg>
    <span data-testid="flight-message" role="status">{{ message() }}</span>
  `,
})
export class FlightComponent {
  readonly t = inject(I18nService).t;
  readonly mode = input<FocusPhase | 'home' | 'away' | 'return' | 'help' | 'resume'>('home');
  readonly progress = input(0.22);
  message() {
    return this.t(`flight.${this.mode()}` as const);
  }
}
