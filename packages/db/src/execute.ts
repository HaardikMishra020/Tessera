import { sql, type SQL } from 'drizzle-orm';
import type { TenantTransaction } from './tenant-scope';

/**
 * Run compiled SQL with numbered `$n` placeholders inside a tenant transaction, so row-level
 * security applies to the generated statement like to any other. The compiler never writes a
 * tenant predicate (ADR 0002); this is where the scope is enforced.
 */
export async function executeCompiled<Row extends Record<string, unknown>>(
  tx: TenantTransaction,
  text: string,
  params: readonly unknown[],
): Promise<Row[]> {
  const parts: SQL[] = [];
  const re = /\$(\d+)/g;
  let last = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    parts.push(sql.raw(text.slice(last, m.index)));
    const index = Number(m[1]) - 1;
    if (index < 0 || index >= params.length)
      throw new Error(`placeholder $${m[1]} has no parameter`);
    // `sql.param` keeps an array as one driver parameter; the template would expand it into
    // `($1, $2)`, which is not what `= ANY($n)` expects.
    parts.push(sql`${sql.param(params[index])}`);
    last = m.index + m[0].length;
  }
  parts.push(sql.raw(text.slice(last)));
  const result = await tx.execute(sql.join(parts, sql``));
  return [...(result as Iterable<Row>)];
}
