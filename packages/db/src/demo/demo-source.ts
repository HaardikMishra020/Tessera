import type { Sql } from 'postgres';

/**
 * The Postgres stand-in for an external database (Spec 02, R2.20): schema `demo_source` in the
 * local database, which the Postgres connector reads like any customer's system. It is not
 * platform data: no tenant_id, no row-level security, not a platform migration. The demo seed
 * creates it through the maintenance connection and fills it from `fixtures/demo/db-movements.json`;
 * `demo_source.add_movements(n)` adds n fresh rows so a rerun shows new records arriving.
 */
export interface DemoSourceRow {
  reference: string;
  occurred_at: string;
  amount: number;
  currency: string;
  counterparty: string;
  category: string;
}

export const DEMO_SOURCE_SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS demo_source;

CREATE TABLE IF NOT EXISTS demo_source.movements (
  id           serial PRIMARY KEY,
  reference    text NOT NULL UNIQUE,
  occurred_at  date NOT NULL,
  amount       numeric(14, 2) NOT NULL,
  currency     char(3) NOT NULL,
  counterparty text NOT NULL,
  category     text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS movements_updated_at_idx ON demo_source.movements (updated_at);

-- Adds n movements dated today with references that continue the DB- sequence, drawing the
-- counterparties and categories from the rows already present so the vocabulary stays the same.
CREATE OR REPLACE FUNCTION demo_source.add_movements(n int) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE
  next_id int;
  inserted int := 0;
  parties text[];
  categories text[];
BEGIN
  SELECT coalesce(max(id), 0) + 1 INTO next_id FROM demo_source.movements;
  SELECT coalesce(array_agg(DISTINCT counterparty), ARRAY['Alpha Ltd']) INTO parties FROM demo_source.movements;
  SELECT coalesce(array_agg(DISTINCT category), ARRAY['services']) INTO categories FROM demo_source.movements;
  FOR i IN 0 .. n - 1 LOOP
    INSERT INTO demo_source.movements (reference, occurred_at, amount, currency, counterparty, category)
    VALUES (
      'DB-' || lpad((next_id + i)::text, 6, '0'),
      current_date,
      round((10 + random() * 4990)::numeric, 2),
      CASE WHEN random() < 0.75 THEN 'GBP' ELSE 'EUR' END,
      parties[1 + floor(random() * array_length(parties, 1))::int],
      categories[1 + floor(random() * array_length(categories, 1))::int]
    );
    inserted := inserted + 1;
  END LOOP;
  RETURN inserted;
END $$;

-- The application role may read the stand-in, as the Postgres connector will through its own connection.
GRANT USAGE ON SCHEMA demo_source TO tessera;
GRANT SELECT ON demo_source.movements TO tessera;
`;

export interface DemoSourceOutcome {
  /** Rows in `demo_source.movements` after this run. */
  rows: number;
  /** Rows this run inserted: the fixture on a first run, `newRowsOnRerun` afterwards. */
  added: number;
}

/**
 * Creates the schema when missing, loads the fixture rows into an empty table, and on a rerun
 * calls `add_movements` so the table differs from the previous run (R2.20).
 */
export async function ensureDemoSource(
  admin: Sql,
  rows: readonly DemoSourceRow[],
  newRowsOnRerun: number,
): Promise<DemoSourceOutcome> {
  await admin.unsafe(DEMO_SOURCE_SCHEMA_SQL);
  const [before] = await admin<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM demo_source.movements`;
  let added = 0;
  if ((before?.n ?? 0) === 0) {
    const CHUNK = 100;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK).map((r) => ({
        reference: r.reference,
        occurred_at: r.occurred_at,
        amount: r.amount,
        currency: r.currency,
        counterparty: r.counterparty,
        category: r.category,
      }));
      await admin`INSERT INTO demo_source.movements ${admin(chunk)} ON CONFLICT (reference) DO NOTHING`;
    }
    added = rows.length;
  } else if (newRowsOnRerun > 0) {
    const [result] = await admin<
      { n: number }[]
    >`SELECT demo_source.add_movements(${newRowsOnRerun}) AS n`;
    added = result?.n ?? 0;
  }
  const [after] = await admin<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM demo_source.movements`;
  return { rows: after?.n ?? 0, added };
}
