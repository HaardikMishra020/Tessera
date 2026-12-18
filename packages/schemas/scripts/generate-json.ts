import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { SCHEMA_REGISTRY } from '../src/registry';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../json');
mkdirSync(out, { recursive: true });
const check = process.argv.includes('--check');
let stale = 0;
for (const [name, schema] of Object.entries(SCHEMA_REGISTRY)) {
  const json =
    JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }), null, 2) + '\n';
  const file = resolve(out, `${name}.schema.json`);
  if (check) {
    const current = ((): string => {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return '';
      }
    })();
    // Compare structurally: Prettier reflows the committed files, and layout is not drift.
    const same = ((): boolean => {
      try {
        return JSON.stringify(JSON.parse(current)) === JSON.stringify(JSON.parse(json));
      } catch {
        return false;
      }
    })();
    if (!same) {
      stale += 1;
      console.error(
        `[@tessera/schemas] ${name}.schema.json is stale; run pnpm --filter @tessera/schemas json`,
      );
    }
  } else {
    writeFileSync(file, json);
  }
}
if (stale > 0) process.exit(1);
console.log(
  `[@tessera/schemas] ${Object.keys(SCHEMA_REGISTRY).length} JSON schemas ${check ? 'up to date' : 'written'}`,
);
