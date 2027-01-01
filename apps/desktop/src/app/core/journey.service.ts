import { Injectable, signal } from '@angular/core';
/** A device-only presentation preference, independent of the session and clock. */
@Injectable({ providedIn: 'root' })
export class JourneyService {
  readonly enabled = signal(true);
  constructor() {
    try {
      this.enabled.set(localStorage.getItem('focusloop-layout') !== 'classic');
    } catch {
      /* Private storage may be unavailable. */
    }
  }
  choose(value: string) {
    this.enabled.set(value === 'flight');
    try {
      localStorage.setItem('focusloop-layout', value);
    } catch {
      /* Keep the in-memory selection. */
    }
  }
}
