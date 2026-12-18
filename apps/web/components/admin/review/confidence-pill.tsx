import { confidenceLevel, formatConfidence } from '@/lib/admin/review';
import styles from './review.module.css';

const LEVEL_CLASS = { high: styles.high, medium: styles.medium, low: styles.low } as const;
const LEVEL_LABEL = { high: 'high', medium: 'medium', low: 'low' } as const;

/** A candidate's confidence as a coloured pill; the level is in the accessible name too. */
export function ConfidencePill({ confidence, testId }: { confidence: number; testId?: string }) {
  const level = confidenceLevel(confidence);
  return (
    <span
      className={`${styles.pill} ${LEVEL_CLASS[level] ?? ''}`}
      title={`Confidence ${formatConfidence(confidence)} (${LEVEL_LABEL[level]})`}
      data-testid={testId}
    >
      {formatConfidence(confidence)}
    </span>
  );
}
