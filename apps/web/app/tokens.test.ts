import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The theme's own checks (Spec 10): every text pair meets WCAG contrast in both themes (R10.4),
 * every `--tessera-*` variable the web app or the widgets use is defined (R10.5), and the light
 * theme overrides every colour the dark one sets, so no dark value leaks into light.
 */

const WEB = resolve(import.meta.dirname, '..');
const WIDGETS = resolve(WEB, '../../packages/widgets/src');
const css = readFileSync(resolve(import.meta.dirname, 'tokens.css'), 'utf8');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(start, css.indexOf('\n}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--tessera-[a-z0-9-]+):\s*([^;]+);/g))
    out[m[1] as string] = (m[2] as string).trim();
  return out;
}

const dark = block(':root');
const light = { ...dark, ...block("[data-theme='light']") };

type Rgba = [number, number, number, number];

function parse(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1] as string, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value);
  if (rgba) {
    const [r, g, b, a] = (rgba[1] as string).split(',').map((p) => Number(p.trim()));
    return [r as number, g as number, b as number, a ?? 1];
  }
  throw new Error(`not a colour: ${value}`);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2]
    .map((i) => (top[i] as number) * a + (bottom[i] as number) * (1 - a))
    .concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const c = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);
}

function ratio(fg: Rgba, bg: Rgba): number {
  const [l1, l2] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
  return (l1 + 0.05) / (l2 + 0.05);
}

/** [foreground, background, minimum]; a translucent background is laid over `surface`. */
const PAIRS: [string, string, number][] = [];
for (const bg of ['background', 'surface', 'surface-raised']) {
  for (const fg of [
    'text',
    'text-muted',
    'text-subtle',
    'accent',
    'danger',
    'success',
    'warning-text',
    'info',
  ])
    PAIRS.push([fg, bg, 4.5]);
  PAIRS.push(['border-strong', bg, 3], ['focus', bg, 3]);
}
PAIRS.push(
  ['accent-text', 'accent', 4.5],
  ['accent-fill-text', 'accent-fill', 4.5],
  ['text', 'accent-soft', 4.5],
);
for (const tone of ['danger', 'success', 'warning-text', 'info'])
  PAIRS.push([tone, tone === 'warning-text' ? 'warning-bg' : `${tone}-bg`, 4.5]);

describe.each([
  ['dark', dark],
  ['light', light],
])('the %s theme', (_name, tokens) => {
  const colour = (name: string): Rgba => {
    const value = tokens[`--tessera-${name}`];
    if (!value) throw new Error(`--tessera-${name} is not defined`);
    return parse(value);
  };
  const surface = colour('surface');

  it.each(PAIRS)('%s on %s meets %s:1', (fg, bg, min) => {
    const back = over(colour(bg), surface);
    expect(ratio(over(colour(fg), back), back)).toBeGreaterThanOrEqual(min);
  });

  it('gives every chart series 3:1 against the surface', () => {
    for (let i = 1; i <= 8; i++)
      expect(ratio(colour(`series-${i}`), surface)).toBeGreaterThanOrEqual(3);
  });
});

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'generated') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(css|tsx?|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Variables a component sets on its own element (not tokens), e.g. a widget's height in rows. */
const PER_ELEMENT = new Set(['--tessera-cell-rows']);

describe('token coverage', () => {
  it('defines every --tessera-* variable the web app and the widgets use', () => {
    const missing = new Set<string>();
    for (const file of [...files(WEB), ...files(WIDGETS)])
      for (const m of readFileSync(file, 'utf8').matchAll(/var\((--tessera-[a-z0-9-]+)/g))
        if (!((m[1] as string) in dark) && !PER_ELEMENT.has(m[1] as string))
          missing.add(`${m[1]} (${file.slice(WEB.length - 8)})`);
    expect([...missing]).toEqual([]);
  });

  it('overrides every dark colour in the light theme', () => {
    const own = block("[data-theme='light']");
    const colours = Object.entries(dark)
      .filter(([, v]) => /^(#|rgba?\()/.test(v))
      .map(([k]) => k);
    expect(colours.filter((k) => !(k in own))).toEqual([]);
  });

  it('holds no raw colour in the web app outside tokens.css', () => {
    const raw: string[] = [];
    for (const file of files(WEB)) {
      if (file.endsWith('tokens.css')) continue;
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(
        /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![0-9a-zA-Z-])|rgba?\(\s*\d/g,
      )) {
        const line = text.slice(0, m.index).split('\n').length;
        raw.push(`${file.slice(WEB.length + 1)}:${line} ${m[0]}`);
      }
    }
    expect(raw).toEqual([]);
  });
});
