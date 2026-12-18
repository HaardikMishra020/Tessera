import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { generateMovements, type DemoMovement, type DemoParty } from './generate';

export interface DemoServerOptions {
  parties: readonly DemoParty[];
  movements: readonly DemoMovement[];
  /** Append new movements every time the first page is requested, so a scheduled run finds rows. */
  mutate?: boolean;
  /** How many movements each mutation appends. */
  mutateBy?: number;
  /** Clock for the mutated movements' dates; injectable for tests. */
  now?: () => Date;
  /**
   * Lowest id an appended movement may take. Without it ids continue from the fixtures, so a
   * restarted stand-in appends the same rows again (same ids, seed and date) and a database that
   * already holds them finds nothing new; `main.ts` sets it from the clock at start-up.
   */
  firstAppendedId?: number;
  log?: (line: string) => void;
}

export interface MovementsPage {
  items: DemoMovement[];
  page: number;
  size: number;
  total: number;
  nextPage: number | null;
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 500;
export const DEFAULT_MUTATE_BY = 3;

/**
 * The in-memory state behind the stand-in API: the fixture rows plus whatever `--mutate` appended.
 * Separate from the HTTP layer so the pagination and mutation rules can be tested without a socket.
 */
export class DemoApiState {
  private readonly movements: DemoMovement[];
  private readonly mutateBy: number;
  private readonly now: () => Date;

  constructor(private readonly options: DemoServerOptions) {
    this.movements = [...options.movements];
    this.mutateBy = options.mutateBy ?? DEFAULT_MUTATE_BY;
    this.now = options.now ?? (() => new Date());
  }

  parties(): DemoParty[] {
    return [...this.options.parties];
  }

  movementCount(): number {
    return this.movements.length;
  }

  /** Page-number pagination over the movements; page 1 triggers a mutation when enabled. */
  movementsPage(page: number, size: number): MovementsPage {
    if (page === 1 && this.options.mutate) this.appendMovements();
    const total = this.movements.length;
    const start = (page - 1) * size;
    const items = this.movements.slice(start, start + size);
    return { items, page, size, total, nextPage: start + size < total ? page + 1 : null };
  }

  /** New movements with fresh ids and references, dated today, in the same shape as the fixtures. */
  appendMovements(count = this.mutateBy): DemoMovement[] {
    const startId = Math.max(
      this.movements.reduce((max, m) => Math.max(max, m.id), 0) + 1,
      this.options.firstAppendedId ?? 0,
    );
    const prefix = this.movements[0]?.reference.split('-')[0] ?? 'MV';
    const fresh = generateMovements({
      count,
      seed: startId,
      prefix,
      startId,
      anchor: this.now().toISOString().slice(0, 10),
      months: 0.1,
      parties: this.options.parties,
    });
    this.movements.push(...fresh);
    this.options.log?.(`appended ${fresh.length} movements (total ${this.movements.length})`);
    return fresh;
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function positiveInt(value: string | null, fallback: number, max: number): number | null {
  if (value === null || value === '') return fallback;
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= max ? n : null;
}

/** Routes: `GET /healthz`, `GET /api/parties`, `GET /api/movements?page=N&size=M`. */
export function handleRequest(
  state: DemoApiState,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const url = new URL(req.url ?? '/', 'http://demo.local');
  if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });
  switch (url.pathname) {
    case '/healthz':
      return json(res, 200, { status: 'ok', service: '@tessera/demo-server' });
    case '/api/parties':
      return json(res, 200, state.parties());
    case '/api/movements': {
      const page = positiveInt(url.searchParams.get('page'), 1, Number.MAX_SAFE_INTEGER);
      const size = positiveInt(url.searchParams.get('size'), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
      if (page === null || size === null)
        return json(res, 400, {
          error: 'bad_request',
          message: `page must be a positive integer and size between 1 and ${MAX_PAGE_SIZE}`,
        });
      return json(res, 200, state.movementsPage(page, size));
    }
    default:
      return json(res, 404, { error: 'not_found' });
  }
}

export interface DemoServer {
  server: Server;
  state: DemoApiState;
  port: number;
  url: string;
  close(): Promise<void>;
}

/** Starts the stand-in on `port` (0 picks a free one) and resolves once it listens. */
export function startDemoServer(
  options: DemoServerOptions & { port: number },
): Promise<DemoServer> {
  const state = new DemoApiState(options);
  const server = createServer((req, res) => handleRequest(state, req, res));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : options.port;
      resolve({
        server,
        state,
        port,
        url: `http://localhost:${port}`,
        close: () => new Promise<void>((done, fail) => server.close((e) => (e ? fail(e) : done()))),
      });
    });
  });
}
