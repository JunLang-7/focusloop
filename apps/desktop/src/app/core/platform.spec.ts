import { describe, expect, it } from 'vitest';
import { resolvePlatform } from './platform';

describe('resolvePlatform', () => {
  it('trusts what the main process reported, whatever the user agent says', () => {
    expect(resolvePlatform('win32', 'Mozilla/5.0 (Macintosh)')).toBe('win32');
    expect(resolvePlatform('darwin', 'Mozilla/5.0 (Windows NT 10.0)')).toBe('darwin');
  });

  it('falls back to the user agent when nothing was reported', () => {
    expect(resolvePlatform(undefined, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(
      'darwin',
    );
    expect(resolvePlatform('', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('win32');
  });

  it('names an unknown machine as linux rather than guessing a modifier', () => {
    expect(resolvePlatform(undefined, 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(resolvePlatform(undefined, '')).toBe('linux');
  });
});
