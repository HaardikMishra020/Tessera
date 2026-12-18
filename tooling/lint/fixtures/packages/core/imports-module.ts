// Violates: packages must not import from modules.
import { thing } from '../../modules/alpha/index';
export const useIt = thing;
