import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiProviderError, InvariantError, type AiPurpose } from '@tessera/core';
import type { ModelProvider, ProviderRequest, ProviderResponse, ProviderUsage } from './types';
import { ZERO_USAGE } from './types';

/** What one recorded attempt returns. */
export type FakeResponse =
  | { output: unknown }
  | { text: string }
  | { refusal: { category: string | null; explanation?: string | null } }
  | { error: string };

/**
 * A recorded answer (R3.8). `responses[attempt]` answers that attempt (the last one repeats), so a
 * fixture can return an invalid first output and a valid retry.
 */
export interface AiFixture {
  purpose: AiPurpose;
  /** `fixtureKey(...)` of the normalised input. */
  key: string;
  /** What the fixture is for; ignored by the provider. */
  note?: string;
  /**
   * `instruction`: the key covers only the purpose and the instruction, so the fixture answers
   * whatever context the platform assembles. For demo flows whose context depends on the tenant's
   * data at the time (Spec 06 T6.4); a fixture keyed on the full input is always preferred.
   */
  match?: 'input' | 'instruction';
  responses: FakeResponse[];
  usage?: Partial<ProviderUsage>;
}

/** The parts of a request a fixture is keyed on. Retry feedback and the schema are not part of it. */
export interface FixtureInput {
  purpose: AiPurpose;
  instruction: string;
  context?: string | undefined;
  document?: { kind: 'pdf'; bytes: Uint8Array } | { kind: 'text'; text: string } | undefined;
}

const normalise = (s: string): string => s.replace(/\s+/g, ' ').trim();
const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

/**
 * The fixture key: SHA-256 over the purpose, the whitespace-normalised instruction and context, and
 * the document (its bytes' hash for a PDF, its normalised text otherwise).
 */
export function fixtureKey(input: FixtureInput): string {
  const document = !input.document
    ? null
    : input.document.kind === 'pdf'
      ? { pdf: sha256(input.document.bytes) }
      : { text: normalise(input.document.text) };
  return sha256(
    JSON.stringify({
      purpose: input.purpose,
      instruction: normalise(input.instruction),
      context: input.context ? normalise(input.context) : null,
      document,
    }),
  );
}

/** Thrown for an input nobody recorded: a test that reaches the model without a fixture fails here. */
export class AiFixtureMissing extends Error {
  constructor(
    readonly purpose: AiPurpose,
    readonly key: string,
  ) {
    super(
      `No recorded AI fixture for purpose "${purpose}" and input key ${key}. ` +
        'Add one to packages/ai/fixtures (see packages/ai/README.md) or register it with fakeFixture().',
    );
    this.name = 'AiFixtureMissing';
  }
}

export const DEFAULT_FIXTURES_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../fixtures',
);

/** Every fixture in a directory: each `*.json` file holds one fixture or an array of them. */
export function loadFixtures(dir: string): AiFixture[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.sort().flatMap((file) => {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((f, i) => checkFixture(f, `${file}[${i}]`));
  });
}

function checkFixture(value: unknown, where: string): AiFixture {
  const f = value as Partial<AiFixture> | null;
  if (
    !f ||
    typeof f.purpose !== 'string' ||
    typeof f.key !== 'string' ||
    !Array.isArray(f.responses) ||
    f.responses.length === 0 ||
    (f.match !== undefined && f.match !== 'input' && f.match !== 'instruction')
  )
    throw new InvariantError(`AI fixture ${where} needs purpose, key and at least one response`);
  return f as AiFixture;
}

/**
 * The test provider (ADR 0010, item 7). It declares native PDF input so the fixture key covers
 * the PDF's bytes, and strict schemas because recorded outputs are already shaped.
 */
export class FakeProvider implements ModelProvider {
  readonly name = 'fake' as const;
  readonly model = 'recorded-fixtures';
  readonly capabilities = { nativePdf: true, strictSchema: true, vision: true };
  /** Every request this provider answered, for assertions in tests. */
  readonly requests: ProviderRequest[] = [];
  private readonly fixtures = new Map<string, AiFixture>();
  private readonly byInstruction = new Map<string, AiFixture>();

  constructor(fixtures: readonly AiFixture[] = []) {
    for (const f of fixtures) this.register(f);
  }

  register(fixture: AiFixture): this {
    const map = fixture.match === 'instruction' ? this.byInstruction : this.fixtures;
    map.set(`${fixture.purpose}:${fixture.key}`, fixture);
    return this;
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    this.requests.push(request);
    const key = fixtureKey({
      purpose: request.purpose,
      instruction: request.instruction,
      context: request.context,
      document:
        request.document?.kind === 'pdf'
          ? { kind: 'pdf', bytes: request.document.bytes }
          : request.document,
    });
    const fixture =
      this.fixtures.get(`${request.purpose}:${key}`) ??
      this.byInstruction.get(
        `${request.purpose}:${fixtureKey({ purpose: request.purpose, instruction: request.instruction })}`,
      );
    if (!fixture) throw new AiFixtureMissing(request.purpose, key);
    const response =
      fixture.responses[Math.min(request.attempt, fixture.responses.length - 1)] ??
      fixture.responses[0];
    const usage: ProviderUsage = { ...ZERO_USAGE, ...fixture.usage };
    const base = { model: this.model, usage };
    if (!response) throw new AiFixtureMissing(request.purpose, key);
    if ('refusal' in response)
      return {
        kind: 'refusal',
        category: response.refusal.category,
        explanation: response.refusal.explanation ?? null,
        stopReason: 'refusal',
        ...base,
      };
    if ('error' in response) throw new AiProviderError(response.error);
    const text = 'text' in response ? response.text : JSON.stringify(response.output);
    return { kind: 'output', text, stopReason: 'end_turn', ...base };
  }
}
