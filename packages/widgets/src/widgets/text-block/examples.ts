import type { TextBlockOptions } from '../../schemas/options';
import type { WidgetExample } from '../../types';

export const textBlockExamples: readonly WidgetExample<TextBlockOptions>[] = [
  {
    name: 'Heading and two paragraphs',
    options: {
      heading: 'About this page',
      text: 'Figures cover every activity recorded for the selected period.\n\nAmounts are shown in the currency of each record; mixed currencies are not converted.',
      align: 'start',
      tone: 'body',
    },
    data: null,
  },
  {
    name: 'Centred note',
    options: {
      text: 'Data refreshes every night at 02:00 UTC.',
      align: 'center',
      tone: 'note',
    },
    data: null,
  },
];
