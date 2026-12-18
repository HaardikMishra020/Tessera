// Violates: a module must not import another module.
import { thing } from '../alpha/index';
export const other = thing;
