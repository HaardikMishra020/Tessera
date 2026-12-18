// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { Page } from '@tessera/schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { Builder } from '@/components/admin/builder/builder';
import { WidgetAvailabilityProvider } from './widget-availability';
import { portalWidgetRegistry } from './widget-registry';
import { WidgetSlot } from './widget-slot';

afterEach(cleanup);

const page: Page = {
  kind: 'page',
  key: 'availability',
  title: 'Availability',
  permission: 'pages.view',
  filters: [],
  layout: { columns: 12 },
  widgets: [{ type: 'text_block', x: 0, y: 0, w: 4, h: 2, options: { text: 'Hello' } }],
};

describe('widget types hidden for the tenant (R6.2, R6.4)', () => {
  it('leaves hidden types out of the builder palette', () => {
    render(
      <WidgetAvailabilityProvider hiddenWidgetTypes={['bar_chart']}>
        <Builder initialDocument={page} draftVersion={1} />
      </WidgetAvailabilityProvider>,
    );
    expect(screen.queryByTestId('builder-palette-bar_chart')).toBeNull();
    expect(screen.getByTestId('builder-palette-kpi_card')).toBeTruthy();
  });

  it('renders a neutral placeholder instead of a hidden widget in the portal', () => {
    const widget = page.widgets[0]!;
    const props = {
      widget,
      index: 0,
      registry: portalWidgetRegistry(),
      filters: [],
      onFilterChange: () => undefined,
    };
    const { container, rerender } = render(<WidgetSlot {...props} />);
    expect(container.textContent).toContain('Hello');
    rerender(
      <WidgetAvailabilityProvider hiddenWidgetTypes={['text_block']}>
        <WidgetSlot {...props} />
      </WidgetAvailabilityProvider>,
    );
    const placeholder = container.querySelector('[data-widget-state="unavailable"]');
    expect(placeholder?.textContent).toBe('This widget is not available.');
    expect(placeholder?.getAttribute('role')).toBeNull();
    expect(container.textContent).not.toContain('Hello');
  });
});
