import { describe, expect, it } from 'vitest';
import { otherTheme, parseTheme, switchLabel, themeCookie } from './theme';

describe('theme', () => {
  it('defaults to dark for a missing or unknown value', () => {
    expect(parseTheme(undefined)).toBe('dark');
    expect(parseTheme(null)).toBe('dark');
    expect(parseTheme('')).toBe('dark');
    expect(parseTheme('sepia')).toBe('dark');
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('dark')).toBe('dark');
  });

  it('switches between the two and names the target in the label', () => {
    expect(otherTheme('dark')).toBe('light');
    expect(otherTheme('light')).toBe('dark');
    expect(switchLabel('dark')).toBe('Switch to light theme');
    expect(switchLabel('light')).toBe('Switch to dark theme');
  });

  it('remembers the choice for a year on the whole host', () => {
    expect(themeCookie('light')).toBe(
      'tessera-theme=light; Max-Age=31536000; Path=/; SameSite=Lax',
    );
  });
});
