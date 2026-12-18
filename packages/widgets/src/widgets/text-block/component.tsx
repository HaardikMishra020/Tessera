import type { TextBlockOptions } from '../../schemas/options';
import type { WidgetProps } from '../../types';
import { WidgetFrame } from '../frame';

/** Static copy on a page. Paragraphs split on blank lines; nothing is interpreted as markup. */
export function TextBlock({ options, loading, error }: WidgetProps<TextBlockOptions>) {
  const paragraphs = options.text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const muted = options.tone === 'note';

  return (
    <WidgetFrame loading={loading} error={error} data={null} renderWhenEmpty>
      <div
        className="tessera-text-block"
        style={{
          textAlign: options.align,
          fontSize: muted ? 12 : 14,
          lineHeight: 1.5,
          color: muted ? 'var(--tessera-text-muted, #5b6472)' : undefined,
        }}
      >
        {options.heading ? (
          <h2 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 600 }}>{options.heading}</h2>
        ) : null}
        {paragraphs.map((paragraph, i) => (
          <p key={i} style={{ margin: i === 0 ? 0 : '8px 0 0' }}>
            {paragraph}
          </p>
        ))}
      </div>
    </WidgetFrame>
  );
}
