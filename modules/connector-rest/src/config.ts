import { z } from 'zod';

const httpUrl = z
  .url({ protocol: /^https?$/ })
  .describe('Absolute http(s) URL of the endpoint that lists records');

export const restAuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('bearer'), token: z.string().min(1) }),
  z.object({ kind: z.literal('basic'), username: z.string().min(1), password: z.string() }),
  z.object({ kind: z.literal('header'), name: z.string().min(1), value: z.string() }),
]);

export const restPaginationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({
    kind: z.literal('page'),
    param: z.string().min(1).describe('Query parameter carrying the page number'),
    start: z.number().int().min(0).default(1),
    sizeParam: z.string().min(1).optional().describe('Query parameter carrying the page size'),
    size: z.number().int().min(1).optional(),
  }),
  z.object({
    kind: z.literal('cursor'),
    cursorPath: z.string().min(1).describe('Dot path in the response to the next cursor'),
    param: z.string().min(1).describe('Query parameter that sends the cursor back'),
  }),
  z.object({
    kind: z.literal('next_url'),
    path: z.string().min(1).describe('Dot path in the response to the next page URL'),
  }),
]);

export const restIncrementalSchema = z.object({
  param: z.string().min(1).describe('Query parameter that receives the last checkpoint value'),
  checkpointPath: z
    .string()
    .min(1)
    .describe('Dot path in a record whose highest value becomes the next checkpoint'),
  initial: z.string().optional().describe('Value sent on the first run'),
});

/** Configuration of one generic REST source (R2.13). Secrets live under `auth`. */
export const restConfigSchema = z.object({
  url: httpUrl,
  method: z.enum(['GET', 'POST']).default('GET'),
  headers: z.record(z.string(), z.string()).optional(),
  query: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional().describe('JSON body sent with POST requests'),
  auth: restAuthSchema.default({ kind: 'none' }),
  recordsPath: z
    .string()
    .default('')
    .describe(
      'Dot path to the records array in the response; empty or $ when the root is the array',
    ),
  idField: z.string().min(1).optional().describe('Dot path inside a record to its stable id'),
  pagination: restPaginationSchema.default({ kind: 'none' }),
  incremental: restIncrementalSchema.optional(),
  pageLimit: z.number().int().min(1).default(1000).describe('Most pages fetched in one run'),
});

export type RestAuth = z.output<typeof restAuthSchema>;
export type RestPagination = z.output<typeof restPaginationSchema>;
export type RestIncremental = z.output<typeof restIncrementalSchema>;
export type RestConfig = z.output<typeof restConfigSchema>;
export type RestConfigInput = z.input<typeof restConfigSchema>;

/** Every secret-bearing path across the auth kinds; paths absent from a given config are tolerated. */
export const REST_SECRET_FIELDS = ['auth.token', 'auth.password', 'auth.value'] as const;
