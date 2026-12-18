/**
 * Formula metrics: arithmetic over aggregate metric keys. A tiny recursive-descent parser keeps
 * formulas data, never code (docs/CONSTITUTION.md: configuration is validated, never evaluated).
 */

export type FormulaNode =
  | { kind: 'number'; value: string }
  | { kind: 'ref'; key: string }
  | { kind: 'neg'; operand: FormulaNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: FormulaNode; right: FormulaNode };

type Token =
  | { type: 'number'; text: string }
  | { type: 'ident'; text: string }
  | { type: 'op'; text: '+' | '-' | '*' | '/' | '(' | ')' };

const IDENT = /^[A-Za-z_][A-Za-z0-9_.]*/;
const NUMBER = /^(\d+(\.\d+)?|\.\d+)/;

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let rest = input;
  while (rest.length > 0) {
    const ws = /^\s+/.exec(rest);
    if (ws) {
      rest = rest.slice(ws[0].length);
      continue;
    }
    const num = NUMBER.exec(rest);
    if (num) {
      tokens.push({ type: 'number', text: num[0] });
      rest = rest.slice(num[0].length);
      continue;
    }
    const ident = IDENT.exec(rest);
    if (ident) {
      tokens.push({ type: 'ident', text: ident[0] });
      rest = rest.slice(ident[0].length);
      continue;
    }
    const ch = rest[0];
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ type: 'op', text: ch });
      rest = rest.slice(1);
      continue;
    }
    throw new Error(`unexpected character "${ch ?? ''}" in formula`);
  }
  return tokens;
}

/** Parse `formula` into an AST. Throws a plain Error with a position-free message on bad input. */
export function parseFormula(formula: string): FormulaNode {
  const tokens = tokenize(formula);
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const take = (): Token => {
    const token = tokens[pos];
    if (!token) throw new Error('unexpected end of formula');
    pos += 1;
    return token;
  };
  const isOp = (token: Token | undefined, ...ops: string[]): token is Token & { type: 'op' } =>
    token?.type === 'op' && ops.includes(token.text);

  const factor = (): FormulaNode => {
    const token = take();
    if (token.type === 'number') return { kind: 'number', value: token.text };
    if (token.type === 'ident') return { kind: 'ref', key: token.text };
    if (token.text === '-') return { kind: 'neg', operand: factor() };
    if (token.text === '(') {
      const inner = expression();
      const close = take();
      if (!isOp(close, ')')) throw new Error('expected ")" in formula');
      return inner;
    }
    throw new Error(`unexpected "${token.text}" in formula`);
  };
  const term = (): FormulaNode => {
    let left = factor();
    while (isOp(peek(), '*', '/')) {
      const op = take() as Token & { type: 'op'; text: '*' | '/' };
      left = { kind: 'binary', op: op.text, left, right: factor() };
    }
    return left;
  };
  const expression = (): FormulaNode => {
    let left = term();
    while (isOp(peek(), '+', '-')) {
      const op = take() as Token & { type: 'op'; text: '+' | '-' };
      left = { kind: 'binary', op: op.text, left, right: term() };
    }
    return left;
  };

  if (tokens.length === 0) throw new Error('formula is empty');
  const ast = expression();
  if (pos < tokens.length) throw new Error(`unexpected "${tokens[pos]?.text ?? ''}" after formula`);
  return ast;
}
