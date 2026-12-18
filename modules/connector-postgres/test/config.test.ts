import { describe, expect, it } from 'vitest';
import { postgresConfigSchema, readCheckpoint } from '../src/config';

const base = {
  connectionString: 'postgres://reader:secret@db.internal:5432/analytics',
  mode: { kind: 'table', table: 'activity' },
} as const;

function issuesOf(input: unknown): string[] {
  const result = postgresConfigSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

describe('postgresConfigSchema', () => {
  it('fills defaults: public schema, page size 1000, 30 s statement timeout', () => {
    const config = postgresConfigSchema.parse(base);
    expect(config).toEqual({
      connectionString: base.connectionString,
      mode: { kind: 'table', schema: 'public', table: 'activity' },
      pageSize: 1000,
      statementTimeoutMs: 30_000,
    });
  });

  it('accepts postgresql:// as well as postgres:// and rejects other schemes and bad URLs', () => {
    expect(issuesOf({ ...base, connectionString: 'postgresql://u:p@h/d' })).toEqual([]);
    expect(issuesOf({ ...base, connectionString: 'mysql://u:p@h/d' })).toEqual([
      'connectionString: must start with postgres:// or postgresql://',
    ]);
    expect(issuesOf({ ...base, connectionString: 'postgres:///d' })).toEqual([
      'connectionString: must be a valid URL naming a host',
    ]);
  });

  it.each([
    ['schema', { mode: { kind: 'table', schema: 'my-schema', table: 'activity' } }],
    ['table', { mode: { kind: 'table', table: 'activity; drop' } }],
    ['table', { mode: { kind: 'table', table: '1activity' } }],
    ['table', { mode: { kind: 'table', table: '"quoted"' } }],
    ['cursorColumn', { cursorColumn: 'updated at' }],
    ['idColumn', { idColumn: 'id,label' }],
  ])('rejects an identifier that is not letters, digits and underscores (%s)', (field, patch) => {
    const issues = issuesOf({ ...base, ...patch });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(field);
    expect(issues[0]).toContain('unquoted identifier');
  });

  it('accepts a SELECT or WITH query and refuses semicolons and non-SELECT statements', () => {
    const query = (sql: string) => issuesOf({ ...base, mode: { kind: 'query', sql } });
    expect(query('SELECT a.id, a.label FROM activity a JOIN party p ON p.id = a.party_id')).toEqual(
      [],
    );
    expect(query('  with recent as (select * from activity) select * from recent')).toEqual([]);
    expect(query('SELECT 1; DROP TABLE activity')).toEqual([
      'mode.sql: must be a single statement without a semicolon',
    ]);
    expect(query('SELECT 1;')).toEqual([
      'mode.sql: must be a single statement without a semicolon',
    ]);
    expect(query('UPDATE activity SET label = 1')).toEqual([
      'mode.sql: must start with SELECT or WITH',
    ]);
    expect(query('DELETE FROM activity')).toEqual(['mode.sql: must start with SELECT or WITH']);
    expect(query('selection FROM x')).toEqual(['mode.sql: must start with SELECT or WITH']);
    expect(query('   ')).toContain('mode.sql: is required');
  });

  it('bounds page size and statement timeout', () => {
    expect(issuesOf({ ...base, pageSize: 50 })).toHaveLength(1);
    expect(issuesOf({ ...base, pageSize: 10_001 })).toHaveLength(1);
    expect(issuesOf({ ...base, pageSize: 250.5 })).toHaveLength(1);
    expect(issuesOf({ ...base, statementTimeoutMs: 100 })).toHaveLength(1);
    expect(issuesOf({ ...base, pageSize: 100, statementTimeoutMs: 600_000 })).toEqual([]);
  });

  it('rejects an unknown mode kind', () => {
    expect(issuesOf({ ...base, mode: { kind: 'view', name: 'x' } })).toHaveLength(1);
  });
});

describe('readCheckpoint', () => {
  it('returns the checkpoint only when it belongs to the configured cursor column', () => {
    const stored = { column: 'recorded_at', value: '2026-01-01 00:00:00+00' };
    expect(readCheckpoint(stored, 'recorded_at')).toEqual(stored);
    expect(readCheckpoint(stored, 'id')).toBeNull();
    expect(readCheckpoint(null, 'recorded_at')).toBeNull();
    expect(readCheckpoint({ column: 'recorded_at', value: 5 }, 'recorded_at')).toBeNull();
    expect(readCheckpoint('2026-01-01', 'recorded_at')).toBeNull();
  });
});
