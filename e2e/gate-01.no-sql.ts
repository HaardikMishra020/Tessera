import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * "No widget contains SQL" (Spec 01, section 2): scan the widget package, the core BI module and
 * the web app for SQL keywords outside comments and tests. Used by `e2e/gate-01.spec.ts`, which
 * records the result in the query log; the compiled SQL the API ran is captured separately with
 * `?explain=true`, so the two together show that every number on the page came from the semantic
 * query API and that no UI code knows a table name.
 */

/** Folders scanned, relative to the repository root. */
export const SQL_SCAN_ROOTS = [
  'packages/widgets/src',
  'modules/platform-bi/src',
  'apps/web',
] as const;

const SQL_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: 'SELECT', pattern: /\bSELECT\b/ },
  { name: 'FROM <table>', pattern: /\bFROM\s+"?\w+"?\s/ },
  { name: 'INSERT INTO', pattern: /\bINSERT INTO\b/ },
  { name: 'JOIN', pattern: /\bJOIN\b/ },
];

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.next', 'dist', '.turbo', 'coverage']);

export interface SqlScanMatch {
  file: string;
  line: number;
  keyword: string;
  text: string;
}

export interface SqlScanResult {
  roots: readonly string[];
  filesScanned: number;
  files: string[];
  matches: SqlScanMatch[];
}

function isTestFile(path: string): boolean {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || path.split(sep).includes('__tests__');
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (SKIPPED_DIRECTORIES.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
      continue;
    }
    const dot = entry.lastIndexOf('.');
    if (dot === -1 || !SOURCE_EXTENSIONS.has(entry.slice(dot))) continue;
    if (isTestFile(full)) continue;
    out.push(full);
  }
}

/**
 * Blank out block and line comments while keeping line numbers, so a keyword in a comment
 * (such as this one) is not a match. Strings are kept: SQL in a string literal is what we look for.
 */
export function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (_m, lead: string) => lead);
}

export function scanForSql(
  repoRoot: string,
  roots: readonly string[] = SQL_SCAN_ROOTS,
): SqlScanResult {
  const files: string[] = [];
  for (const root of roots) walk(join(repoRoot, root), files);
  files.sort();
  const matches: SqlScanMatch[] = [];
  for (const file of files) {
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n');
    lines.forEach((text, index) => {
      for (const { name, pattern } of SQL_PATTERNS) {
        if (pattern.test(text))
          matches.push({
            file: relative(repoRoot, file).split(sep).join('/'),
            line: index + 1,
            keyword: name,
            text: text.trim(),
          });
      }
    });
  }
  return {
    roots,
    filesScanned: files.length,
    files: files.map((f) => relative(repoRoot, f).split(sep).join('/')),
    matches,
  };
}
