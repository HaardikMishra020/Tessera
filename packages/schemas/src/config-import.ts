import { z } from 'zod';

/**
 * The members of a configuration import bundle (Spec 09, R9.17), in the order a person reads them.
 * The import writes them in dependency order instead (R9.21).
 */
export const IMPORT_MEMBERS = [
  'entityTypes',
  'dimensions',
  'metrics',
  'pages',
  'menus',
  'filterSets',
  'fxRates',
] as const;
export type ImportMember = (typeof IMPORT_MEMBERS)[number];
export const importMemberSchema = z.enum(IMPORT_MEMBERS);

/** The most documents one import request may hold (R9.17). */
export const MAX_IMPORT_DOCUMENTS = 500;
/** The most documents of one kind one import request may hold (R9.17). */
export const MAX_IMPORT_PER_MEMBER = 200;

const memberSchema = z
  .array(z.unknown())
  .max(MAX_IMPORT_PER_MEMBER, `at most ${MAX_IMPORT_PER_MEMBER} documents of one kind`)
  .optional();

/**
 * `POST /config/import` (R9.17): each member is an array of documents of one kind. Documents stay
 * `unknown` here so that each kind's own schema reports its issues with their paths; the bundle
 * only checks its shape, refuses unknown members, and enforces the size limits.
 */
export const configImportSchema = z
  .strictObject({
    entityTypes: memberSchema,
    dimensions: memberSchema,
    metrics: memberSchema,
    pages: memberSchema,
    menus: memberSchema,
    filterSets: memberSchema,
    fxRates: memberSchema,
  })
  .superRefine((bundle, ctx) => {
    const total = IMPORT_MEMBERS.reduce((sum, member) => sum + (bundle[member]?.length ?? 0), 0);
    if (total === 0) ctx.addIssue({ code: 'custom', message: 'the bundle holds no documents' });
    if (total > MAX_IMPORT_DOCUMENTS)
      ctx.addIssue({
        code: 'custom',
        message: `at most ${MAX_IMPORT_DOCUMENTS} documents in one import`,
      });
  });
export type ConfigImportBundle = z.infer<typeof configImportSchema>;

/** `create` (the default): an existing key is a conflict. `replace`: it is updated (R9.18). */
export const IMPORT_MODES = ['create', 'replace'] as const;
export const importModeSchema = z.enum(IMPORT_MODES);
export type ImportMode = (typeof IMPORT_MODES)[number];

/** What the import did, or on a dry run would do, with one document (R9.23). */
export interface ImportItemResult {
  member: ImportMember;
  /** 1-based position in its member array. */
  item: number;
  key: string;
  action: 'created' | 'replaced';
}

/** One reason a document cannot be imported (R9.20, R9.22). */
export interface ImportProblem {
  member: ImportMember;
  /** 1-based position in its member array. */
  item: number;
  key: string | null;
  /** Field path inside the document, dotted; empty for the whole document. */
  path: string;
  message: string;
}

/** The success body of `POST /config/import` (R9.19, R9.23). */
export interface ImportReport {
  dryRun: boolean;
  mode: ImportMode;
  results: ImportItemResult[];
}
