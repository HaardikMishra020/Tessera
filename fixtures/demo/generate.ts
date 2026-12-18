import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  DB_MOVEMENTS_FILE,
  generateDemoFixtures,
  MOVEMENTS_FILE,
  PARTIES_FILE,
} from '@tessera/demo-server';

/**
 * Rewrites `fixtures/demo/*.json` from the deterministic generator in `@tessera/demo-server`:
 * `pnpm --filter @tessera/demo-server generate`. A test asserts the committed files match the
 * generator, so a change to the generator must be followed by running this.
 */
const dir = import.meta.dirname;
const fixtures = generateDemoFixtures();
const write = (file: string, data: unknown): Promise<void> =>
  writeFile(resolve(dir, file), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
await write(PARTIES_FILE, fixtures.parties);
await write(MOVEMENTS_FILE, fixtures.movements);
await write(DB_MOVEMENTS_FILE, fixtures.dbMovements);
console.log(
  `[fixtures/demo] wrote ${fixtures.parties.length} parties, ${fixtures.movements.length} movements, ${fixtures.dbMovements.length} database movements`,
);
