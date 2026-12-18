import { describe, expect, it } from 'vitest';
import { scheduleSummary } from './sources';

describe('scheduleSummary', () => {
  it('names each kind', () => {
    expect(scheduleSummary({ kind: 'manual', paused: false })).toBe('Manual');
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 15, paused: false })).toBe(
      'Every 15 min',
    );
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 60, paused: false })).toBe(
      'Every hour',
    );
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 1440, paused: false })).toBe(
      'Every day',
    );
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 180, paused: false })).toBe(
      'Every 3 hours',
    );
    expect(
      scheduleSummary({
        kind: 'cron',
        expression: '0 * * * *',
        timezone: 'Europe/London',
        paused: false,
      }),
    ).toBe('Cron 0 * * * * (Europe/London)');
  });

  it('says Paused whatever the kind', () => {
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 5, paused: true })).toBe('Paused');
    expect(scheduleSummary({ kind: 'manual', paused: true })).toBe('Paused');
  });
});
