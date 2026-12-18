import { noDomainNouns } from './no-domain-nouns.js';

export { findDomainNoun, words } from './no-domain-nouns.js';

/** ESLint plugin: `tessera/no-domain-nouns`. */
export const tesseraPlugin = {
  meta: { name: '@tessera/lint', version: '0.0.0' },
  rules: { 'no-domain-nouns': noDomainNouns },
};
