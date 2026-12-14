import { describe, expect, it } from 'vitest';
import { routes } from './app.routes';

/**
 * The product has five learning surfaces. A sixth is a product decision that needs its own issue,
 * so this test names the five and fails on a sixth rather than letting a screen appear by accident.
 */
describe('application routes', () => {
  it('keeps exactly the five screens', () => {
    const screens = routes
      .filter((route) => route.redirectTo === undefined)
      .map((route) => route.path);

    expect(screens).toEqual(['home', 'course/:courseId', 'focus', 'dashboard', 'more']);
  });
});
