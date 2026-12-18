import type { CandidateRecord } from './pipeline';

/** A raw record as the parser sees it: the connector's payload plus identity for lineage. */
export interface RawRecordInput {
  id: string;
  payload: unknown;
  externalId?: string | null;
}

/** Spec 01 section 5.2. Mapping is implemented in this increment; ai and code arrive later. */
export interface Parser {
  kind: 'mapping' | 'ai' | 'code';
  parse(raw: RawRecordInput): Promise<CandidateRecord[]>;
}
