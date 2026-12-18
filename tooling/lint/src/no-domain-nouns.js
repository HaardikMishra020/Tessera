import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { nouns } = require('../domain-nouns.json');

// Longest phrases first, so 'purchase order' wins over 'purchase'.
const phrases = nouns.map((n) => n.toLowerCase().split(/\s+/)).sort((a, b) => b.length - a.length);

/** Split an identifier into lowercase words: fooBarBaz, FooBar, foo_bar, FOO_BAR, foo2bar. */
export function words(identifier) {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function findDomainNoun(identifier) {
  const ws = words(identifier);
  for (const phrase of phrases) {
    for (let i = 0; i + phrase.length <= ws.length; i += 1) {
      if (phrase.every((p, j) => ws[i + j] === p)) return phrase.join(' ');
    }
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
export const noDomainNouns = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Core packages and apps must not contain business concepts; they belong in tenant configuration or in modules/.',
    },
    schema: [],
    messages: {
      domainNoun:
        "Identifier '{{name}}' contains the business concept '{{noun}}'. The core knows entity types, fields, metrics and pages; business concepts belong in tenant configuration or a module (docs/CONSTITUTION.md, section 1).",
    },
  },
  create(context) {
    return {
      Identifier(node) {
        const noun = findDomainNoun(node.name);
        if (noun)
          context.report({ node, messageId: 'domainNoun', data: { name: node.name, noun } });
      },
    };
  },
};
