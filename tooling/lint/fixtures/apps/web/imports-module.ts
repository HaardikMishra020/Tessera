// Violates: apps must not import from modules; only the generated module index may (ADR 0011).
import { thing } from '../../modules/alpha/index';
export const useIt = thing;
