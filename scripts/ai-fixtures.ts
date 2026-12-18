import { readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fixtureKey } from '@tessera/ai';
import { extractionInstruction } from '@tessera/parser-sdk';
import { aiParserSchema } from '@tessera/schemas';
import { DEMO_STATEMENTS, money, type DemoStatement } from './demo-pdf-data';

/**
 * Recorded AI fixtures for the fake provider (Spec 03, T3.3).
 *
 *   pnpm ai:fixtures key <file.pdf> [--parser <definition.json>] [--instruction "<text>"]
 *     Print the fixture key the fake provider looks up for an AI parser reading that PDF. The
 *     instruction is the parser's (default: fixtures/demo/pdf/ai-parser.json) wrapped in the
 *     platform preamble exactly as the parser sends it.
 *
 *   pnpm ai:fixtures demo [--check]
 *     Write packages/ai/fixtures/demo-statement-*.json: the extraction of each demo statement with
 *     the demo parser's instruction, from the same rows `pnpm demo:pdfs` draws. With --check, fail
 *     when a committed fixture differs (a changed PDF, instruction or preamble).
 */

const ROOT = resolve(import.meta.dirname, '..');
const DEMO_PARSER = resolve(ROOT, 'fixtures/demo/pdf/ai-parser.json');
const PDF_DIR = resolve(ROOT, 'fixtures/demo/pdf');
const FIXTURE_DIR = resolve(ROOT, 'packages/ai/fixtures');

/** Confidence the recorded model gives a clearly printed row, a scanned row and a smudged amount. */
const CONFIDENCE = { printed: 0.97, scanned: 0.9, smudged: 0.55 } as const;

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function instructionFrom(args: string[]): string {
  const text = option(args, '--instruction');
  if (text !== undefined) return extractionInstruction({ instruction: text });
  const file = option(args, '--parser') ?? DEMO_PARSER;
  const definition = aiParserSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  return extractionInstruction(definition);
}

function keyFor(pdf: string, instruction: string): string {
  return fixtureKey({
    purpose: 'extract_records',
    instruction,
    document: { kind: 'pdf', bytes: new Uint8Array(readFileSync(pdf)) },
  });
}

function pageOf(statement: DemoStatement, row: number): number {
  let seen = 0;
  for (const [i, count] of statement.rowsPerPage.entries()) {
    seen += count;
    if (row < seen) return i + 1;
  }
  return statement.rowsPerPage.length;
}

function demoFixture(statement: DemoStatement, instruction: string): Record<string, unknown> {
  const records = statement.rows.map((m, i) => {
    const page = pageOf(statement, i);
    const smudged = statement.smudgedRows.includes(i);
    return {
      fields: {
        reference: m.reference,
        occurred_at: m.date,
        amount: { amount: m.amount.toFixed(2), currency: m.currency },
        counterparty: m.counterparty,
        category: m.category,
      },
      confidence: smudged
        ? CONFIDENCE.smudged
        : statement.scanned
          ? CONFIDENCE.scanned
          : CONFIDENCE.printed,
      evidence: [
        { field: 'reference', page, text: m.reference },
        { field: 'occurred_at', page, text: m.date },
        { field: 'amount', page, text: `${money(m.amount)} ${m.currency}` },
        { field: 'counterparty', page, text: m.counterparty },
        { field: 'category', page, text: m.category },
      ],
    };
  });
  return {
    purpose: 'extract_records',
    key: keyFor(resolve(PDF_DIR, statement.file), instruction),
    note: `Demo extraction of fixtures/demo/pdf/${statement.file} with the instruction of fixtures/demo/pdf/ai-parser.json. Written by pnpm ai:fixtures demo; do not edit by hand.`,
    responses: [{ output: { records } }],
    usage: {
      inputTokens: 1500 * statement.rowsPerPage.length + 400,
      outputTokens: 90 * statement.rows.length + 20,
    },
  };
}

function fixtureFile(statement: DemoStatement): string {
  return resolve(FIXTURE_DIR, `demo-${basename(statement.file, '.pdf')}.json`);
}

function main(argv: string[]): void {
  const [command, ...args] = argv;
  if (command === 'key') {
    const pdf = args[0];
    if (!pdf || pdf.startsWith('--')) throw new Error('usage: pnpm ai:fixtures key <file.pdf>');
    console.log(keyFor(resolve(pdf), instructionFrom(args)));
    return;
  }
  if (command === 'demo') {
    const check = args.includes('--check');
    const instruction = instructionFrom([]);
    let stale = 0;
    for (const statement of DEMO_STATEMENTS) {
      const file = fixtureFile(statement);
      const json = JSON.stringify(demoFixture(statement, instruction), null, 2) + '\n';
      if (check) {
        let current = '';
        try {
          current = readFileSync(file, 'utf8');
        } catch {
          // Missing counts as stale.
        }
        const same = ((): boolean => {
          try {
            return JSON.stringify(JSON.parse(current)) === JSON.stringify(JSON.parse(json));
          } catch {
            return false;
          }
        })();
        if (!same) {
          stale += 1;
          console.error(`[ai:fixtures] ${basename(file)} is stale; run pnpm ai:fixtures demo`);
        }
      } else {
        writeFileSync(file, json);
        console.log(`[ai:fixtures] wrote packages/ai/fixtures/${basename(file)}`);
      }
    }
    if (stale > 0) process.exit(1);
    return;
  }
  throw new Error('usage: pnpm ai:fixtures key <file.pdf> [--parser <json>] | demo [--check]');
}

main(process.argv.slice(2));
