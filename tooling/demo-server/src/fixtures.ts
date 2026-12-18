import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { DemoMovement, DemoParty } from './generate';

const partySchema = z.object({
  identifier: z.string().min(1),
  name: z.string().min(1),
  region: z.string().min(1),
});

const movementSchema = z.object({
  id: z.number().int().positive(),
  reference: z.string().min(1),
  occurred_at: z.iso.date(),
  amount: z.number(),
  currency: z.enum(['GBP', 'EUR']),
  counterparty: z.string().min(1),
  category: z.string().min(1),
  quantity: z.number().int(),
});

export const PARTIES_FILE = 'parties.json';
export const MOVEMENTS_FILE = 'movements.json';
export const DB_MOVEMENTS_FILE = 'db-movements.json';

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const text = await readFile(path, 'utf8');
  return schema.parse(JSON.parse(text));
}

/** Reads and validates the generated files in `fixtures/demo/`. */
export async function loadDemoFixtures(dir: string): Promise<{
  parties: DemoParty[];
  movements: DemoMovement[];
  dbMovements: DemoMovement[];
}> {
  const [parties, movements, dbMovements] = await Promise.all([
    readJson(join(dir, PARTIES_FILE), z.array(partySchema)),
    readJson(join(dir, MOVEMENTS_FILE), z.array(movementSchema)),
    readJson(join(dir, DB_MOVEMENTS_FILE), z.array(movementSchema)),
  ]);
  return { parties, movements, dbMovements };
}
