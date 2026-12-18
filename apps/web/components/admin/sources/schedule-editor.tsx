'use client';

import type { Schedule } from '@tessera/schemas';
import { useMemo, useState } from 'react';
import { INTERVAL_PRESETS, intervalLabel } from '@/lib/admin/sources';
import styles from './sources.module.css';

export interface ScheduleEditorProps {
  value: Schedule;
  onChange: (next: Schedule) => void;
}

const CUSTOM = 'custom';

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function timezoneChoices(current: string): string[] {
  const zones =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const set = new Set<string>(['UTC', ...zones]);
  set.add(current);
  return [...set].sort((a, b) => a.localeCompare(b));
}

/**
 * The freshness of a source (R2.7): manual only, every N minutes with presets, or a cron
 * expression in a time zone (the browser's by default), plus a pause switch. Pure: the screen
 * around it saves the schedule.
 */
export function ScheduleEditor({ value, onChange }: ScheduleEditorProps) {
  const [defaultZone] = useState(browserTimezone);
  // Text of the custom minutes input while it is open; null while a preset is chosen.
  const [customMinutes, setCustomMinutes] = useState<string | null>(() =>
    value.kind === 'interval' && !INTERVAL_PRESETS.includes(value.everyMinutes)
      ? String(value.everyMinutes)
      : null,
  );
  const zone = value.kind === 'cron' ? value.timezone : defaultZone;
  const zones = useMemo(() => timezoneChoices(zone), [zone]);

  const setKind = (kind: Schedule['kind']) => {
    const paused = value.paused;
    if (kind === 'manual') onChange({ kind, paused });
    else if (kind === 'interval') onChange({ kind, everyMinutes: 15, paused });
    else onChange({ kind, expression: '0 * * * *', timezone: defaultZone, paused });
  };

  const presetValue =
    value.kind === 'interval'
      ? customMinutes !== null || !INTERVAL_PRESETS.includes(value.everyMinutes)
        ? CUSTOM
        : String(value.everyMinutes)
      : '';

  return (
    <div className={styles.scheduleGrid} data-testid="source-schedule">
      <label className={styles.field}>
        Refresh
        <select
          value={value.kind}
          onChange={(e) => setKind(e.target.value as Schedule['kind'])}
          data-testid="source-schedule-kind"
        >
          <option value="manual">Manual only</option>
          <option value="interval">Every N minutes</option>
          <option value="cron">Cron expression</option>
        </select>
      </label>
      {value.kind === 'interval' ? (
        <>
          <label className={styles.field}>
            Every
            <select
              value={presetValue}
              onChange={(e) => {
                if (e.target.value === CUSTOM) {
                  setCustomMinutes(String(value.everyMinutes));
                  return;
                }
                setCustomMinutes(null);
                onChange({ ...value, everyMinutes: Number(e.target.value) });
              }}
              data-testid="source-schedule-every"
            >
              {INTERVAL_PRESETS.map((m) => (
                <option key={m} value={String(m)}>
                  {intervalLabel(m)}
                </option>
              ))}
              <option value={CUSTOM}>Custom…</option>
            </select>
          </label>
          {presetValue === CUSTOM ? (
            <label className={styles.field}>
              Minutes (5 to 1440)
              <input
                type="number"
                min={5}
                max={1440}
                step={1}
                value={customMinutes ?? String(value.everyMinutes)}
                onChange={(e) => {
                  setCustomMinutes(e.target.value);
                  const n = Number(e.target.value);
                  if (Number.isInteger(n) && n >= 5 && n <= 1440)
                    onChange({ ...value, everyMinutes: n });
                }}
                data-testid="source-schedule-every-custom"
              />
            </label>
          ) : null}
        </>
      ) : null}
      {value.kind === 'cron' ? (
        <>
          <label className={styles.field}>
            Cron expression
            <input
              value={value.expression}
              onChange={(e) => onChange({ ...value, expression: e.target.value })}
              placeholder="0 * * * *"
              spellCheck={false}
              data-testid="source-schedule-cron"
            />
            <span className={styles.hint}>
              Five fields: minute, hour, day of month, month, weekday.
            </span>
          </label>
          <label className={styles.field}>
            Time zone
            <select
              value={value.timezone}
              onChange={(e) => onChange({ ...value, timezone: e.target.value })}
              data-testid="source-schedule-timezone"
            >
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={value.paused}
          onChange={(e) => onChange({ ...value, paused: e.target.checked })}
          data-testid="source-schedule-paused"
        />
        Paused (keeps the settings, stops scheduled runs)
      </label>
    </div>
  );
}
