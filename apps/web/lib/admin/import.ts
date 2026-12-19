/**
 * The import screen's pure side (Spec 09, R9.26 to R9.29): turning the pasted text and the chosen
 * kind into a bundle, reading the API's answer, and building the report rows. Nothing here checks
 * a document: the import route validates every one with its kind's schema and names each problem.
 */

import {
  IMPORT_MEMBERS,
  type ImportMember,
  type ImportMode,
  type ImportProblem,
  type ImportReport,
} from '@tessera/schemas';

export {
  IMPORT_MEMBERS,
  type ImportItemResult,
  type ImportMember,
  type ImportMode,
  type ImportProblem,
  type ImportReport,
} from '@tessera/schemas';

export type ImportBundle = Partial<Record<ImportMember, unknown[]>>;

/** What the kind selector offers: a bundle of several kinds, or one kind. */
export type ImportKind = 'bundle' | ImportMember;

export const IMPORT_KIND_OPTIONS: readonly { value: ImportKind; label: string }[] = [
  { value: 'bundle', label: 'Bundle (several kinds)' },
  { value: 'entityTypes', label: 'Entity types' },
  { value: 'dimensions', label: 'Dimensions' },
  { value: 'metrics', label: 'Metrics' },
  { value: 'pages', label: 'Pages' },
  { value: 'menus', label: 'Menus' },
  { value: 'filterSets', label: 'Filter sets' },
  { value: 'fxRates', label: 'FX rate tables' },
];

const MEMBER_LABELS: Record<ImportMember, string> = {
  entityTypes: 'Entity type',
  dimensions: 'Dimension',
  metrics: 'Metric',
  pages: 'Page',
  menus: 'Menu',
  filterSets: 'Filter set',
  fxRates: 'FX rate table',
};

export function isImportMember(value: unknown): value is ImportMember {
  return typeof value === 'string' && (IMPORT_MEMBERS as readonly string[]).includes(value);
}

/** The kind the screen opens with: `?kind=<member>` when it names one, else a bundle. */
export function initialKind(param: string | string[] | undefined): ImportKind {
  const value = Array.isArray(param) ? param[0] : param;
  return isImportMember(value) ? value : 'bundle';
}

/** A member's name for people, singular (`Entity type`). */
export function memberLabel(member: string): string {
  return isImportMember(member) ? MEMBER_LABELS[member] : member;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type BundleResult =
  { ok: true; bundle: ImportBundle; count: number } | { ok: false; message: string };

/**
 * The bundle to send for the pasted text (R9.27). For one kind the text is one document or an
 * array of documents; for a bundle it is the bundle object, sent as it is. Text that is not JSON,
 * or not the shape the kind takes, is reported here, before any request.
 */
export function buildBundle(text: string, kind: ImportKind): BundleResult {
  if (text.trim() === '') return { ok: false, message: 'Paste the JSON to import first.' };
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (e) {
    return { ok: false, message: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (kind === 'bundle') {
    if (!isRecord(value))
      return {
        ok: false,
        message: `A bundle is one JSON object with arrays named ${IMPORT_MEMBERS.join(', ')}.`,
      };
    const count = IMPORT_MEMBERS.reduce((n, m) => {
      const docs = value[m];
      return n + (Array.isArray(docs) ? docs.length : 0);
    }, 0);
    if (count === 0 && Object.keys(value).every((k) => !isImportMember(k)))
      return {
        ok: false,
        message: `The bundle has none of the members ${IMPORT_MEMBERS.join(', ')}.`,
      };
    return { ok: true, bundle: value as ImportBundle, count };
  }
  const documents = Array.isArray(value) ? value : [value];
  if (documents.length === 0) return { ok: false, message: 'The array is empty.' };
  if (!Array.isArray(value) && !isRecord(value))
    return { ok: false, message: 'Paste one JSON document (an object) or an array of them.' };
  return { ok: true, bundle: { [kind]: documents }, count: documents.length };
}

/** The import route for the chosen options (Spec 09, section 5.3). */
export function importPath(mode: ImportMode, dryRun: boolean): string {
  return `/config/import?mode=${mode}&dryRun=${dryRun ? 'true' : 'false'}`;
}

/** What a Check or Create was run against; Create is offered only for the checked one (R9.28). */
export function importSignature(text: string, kind: ImportKind, mode: ImportMode): string {
  return JSON.stringify([kind, mode, text]);
}

export type ImportOutcome =
  | { ok: true; report: ImportReport }
  | {
      ok: false;
      status: number;
      message: string;
      problems: ImportProblem[];
      /** Issues not tied to one item, such as a write failure's own issues. */
      issues: { path: string; message: string }[];
    };

const ISSUE_PATH = /^([A-Za-z]+)\[(\d+)\](?:\.(.*))?$/;

/** A problem rebuilt from an issue path such as `dimensions[2].field`, when `problems` is missing. */
function problemFromIssue(issue: { path: string; message: string }): ImportProblem | null {
  const match = ISSUE_PATH.exec(issue.path);
  if (!match || !isImportMember(match[1])) return null;
  return {
    member: match[1],
    item: Number(match[2]),
    key: null,
    path: match[3] ?? '',
    message: issue.message,
  };
}

function issuesOf(value: unknown): { path: string; message: string }[] {
  if (!isRecord(value) || !Array.isArray(value['issues'])) return [];
  return value['issues'].filter(isRecord).map((i) => ({
    path: typeof i['path'] === 'string' ? i['path'] : '',
    message: typeof i['message'] === 'string' ? i['message'] : String(i['message']),
  }));
}

function problemsOf(value: unknown): ImportProblem[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isRecord).flatMap((p) =>
    isImportMember(p['member'])
      ? [
          {
            member: p['member'],
            item: typeof p['item'] === 'number' ? p['item'] : 0,
            key: typeof p['key'] === 'string' ? p['key'] : null,
            path: typeof p['path'] === 'string' ? p['path'] : '',
            message: typeof p['message'] === 'string' ? p['message'] : '',
          },
        ]
      : [],
  );
}

/**
 * The outcome of an import request from its status and body. A refusal's `problems` are read from
 * the raw body (the console's shared `callApi` keeps only the message and issues); when they are
 * missing, issues whose path names an item become problems, and the rest stay issues.
 */
export function readImportResponse(status: number, body: unknown): ImportOutcome {
  if (status >= 200 && status < 300 && isRecord(body) && Array.isArray(body['results'])) {
    return { ok: true, report: body as unknown as ImportReport };
  }
  const record = isRecord(body) ? body : {};
  const message =
    typeof record['message'] === 'string' ? record['message'] : `Request failed with ${status}`;
  const issues = issuesOf(record['details']);
  const given = problemsOf(record['problems']);
  if (given)
    return { ok: false, status, message, problems: given, issues: given.length ? [] : issues };
  const problems: ImportProblem[] = [];
  const rest: { path: string; message: string }[] = [];
  for (const issue of issues) {
    const problem = problemFromIssue(issue);
    if (problem) problems.push(problem);
    else rest.push(issue);
  }
  return { ok: false, status, message, problems, issues: rest };
}

/** Sends the bundle to the import route and reads the answer; `send` is `fetch` in the browser. */
export async function sendImport(
  send: (input: string, init: RequestInit) => Promise<Response>,
  bundle: ImportBundle,
  mode: ImportMode,
  dryRun: boolean,
): Promise<ImportOutcome> {
  const res = await send(`/api/v1${importPath(mode, dryRun)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(bundle),
  });
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = { message: text };
    }
  }
  return readImportResponse(res.status, body);
}

/** One row of the report table (R9.28): a document's outcome or one of its problems. */
export interface ImportReportRow {
  member: ImportMember;
  item: number;
  key: string;
  outcome: 'create' | 'replace' | 'created' | 'replaced' | 'problem';
  /** What the row says: the action, or the problem with its field path. */
  text: string;
}

/** The report rows for a success, in the order the route wrote (or would write) the documents. */
export function resultRows(report: ImportReport): ImportReportRow[] {
  return report.results.map((r) => {
    const outcome = report.dryRun ? (r.action === 'created' ? 'create' : 'replace') : r.action;
    const text = {
      create: 'To create',
      replace: 'To replace',
      created: 'Created',
      replaced: 'Replaced',
    }[outcome];
    return { member: r.member, item: r.item, key: r.key, outcome, text };
  });
}

/** The report rows for a refusal: one per problem, by member order and item. */
export function problemRows(problems: readonly ImportProblem[]): ImportReportRow[] {
  const order = (m: ImportMember) => IMPORT_MEMBERS.indexOf(m);
  return [...problems]
    .sort((a, b) => order(a.member) - order(b.member) || a.item - b.item)
    .map((p) => ({
      member: p.member,
      item: p.item,
      key: p.key ?? '',
      outcome: 'problem' as const,
      text: p.path ? `${p.path}: ${p.message}` : p.message,
    }));
}

/** A one-line summary of a success: `3 to create`, `2 created, 1 replaced`. */
export function summarise(report: ImportReport): string {
  const created = report.results.filter((r) => r.action === 'created').length;
  const replaced = report.results.filter((r) => r.action === 'replaced').length;
  const parts: string[] = [];
  if (report.dryRun) {
    if (created) parts.push(`${created} to create`);
    if (replaced) parts.push(`${replaced} to replace`);
  } else {
    if (created) parts.push(`${created} created`);
    if (replaced) parts.push(`${replaced} replaced`);
  }
  return parts.length ? parts.join(', ') : 'Nothing to import';
}

/** The console screen of an imported object (R9.29). */
export function objectHref(member: ImportMember, key: string): string {
  const k = encodeURIComponent(key);
  switch (member) {
    case 'entityTypes':
      return `/admin/entity-types/${k}`;
    case 'dimensions':
      return `/admin/semantic/dimensions/${k}`;
    case 'metrics':
      return `/admin/semantic/metrics/${k}`;
    case 'pages':
      return `/admin/pages/${k}`;
    case 'menus':
      return `/admin/menus/${k}`;
    case 'filterSets':
      return `/admin/filter-sets/${k}`;
    case 'fxRates':
      return `/admin/fx-rates/${k}`;
  }
}
