/**
 * @tessera/demo-server: the stand-in external REST API for the demo environment (Spec 02, R2.20)
 * and the deterministic generator behind `fixtures/demo/`. Plain `node:http`, no framework.
 */
export * from './generate';
export * from './fixtures';
export * from './server';
