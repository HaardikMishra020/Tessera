'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Page } from '@tessera/schemas';
import { FilterBar, type FilterValue } from '@tessera/widgets';
import {
  applyFilterChange,
  choiceDimensions,
  defaultFilterValues,
  filterStateKey,
  filtersFromSearchParams,
  filtersToSearchParams,
  hasFilterParams,
  pageFilterControls,
} from '@/lib/portal/filters';
import { gridRowCount } from '@/lib/portal/grid';
import { useChoiceData } from './use-choice-data';
import { portalWidgetRegistry } from './widget-registry';
import { WidgetSlot } from './widget-slot';

export interface PageRendererProps {
  page: Page;
  /** The request's query string, so the first render already knows the shared filter state. */
  initialSearch: string;
}

function initialFilters(page: Page, search: string): FilterValue[] {
  const params = new URLSearchParams(search);
  return hasFilterParams(params)
    ? filtersFromSearchParams(params)
    : defaultFilterValues(page.filters);
}

/** Mirrors the filter state into the address bar without a navigation, so the page can be shared. */
function writeFiltersToUrl(filters: readonly FilterValue[]): void {
  const url = new URL(window.location.href);
  const search = filtersToSearchParams(filters, url.searchParams).toString();
  const next = `${url.pathname}${search ? `?${search}` : ''}${url.hash}`;
  if (next !== `${url.pathname}${url.search}${url.hash}`) {
    window.history.replaceState(window.history.state, '', next);
  }
}

/**
 * Renders a page document (R1.31): the page-level filters as a filter bar, then every widget on
 * the 12-column grid. One filter state feeds the page-level bar and every filter widget; a change
 * from any of them re-issues each widget's query with the filters merged in, with no navigation
 * and no reload (R1.34). Widgets only ever receive data from the semantic query API.
 */
export function PageRenderer({ page, initialSearch }: PageRendererProps) {
  const registry = portalWidgetRegistry();
  const [filters, setFilters] = useState<FilterValue[]>(() => initialFilters(page, initialSearch));

  const onFilterChange = useCallback((controlled: string[], emitted: FilterValue[]) => {
    setFilters((current) => {
      const next = applyFilterChange(current, controlled, emitted);
      return filterStateKey(next) === filterStateKey(current) ? current : next;
    });
  }, []);

  useEffect(() => {
    writeFiltersToUrl(filters);
  }, [filters]);

  const controls = useMemo(() => pageFilterControls(page.filters), [page.filters]);
  const controlled = useMemo(() => controls?.filters.map((c) => c.dimension) ?? [], [controls]);
  const choices = useChoiceData(
    useMemo(() => (controls ? choiceDimensions(controls) : []), [controls]),
  );

  const rows = gridRowCount(page.widgets);

  return (
    <div className="tessera-page" data-page-key={page.key}>
      {page.title || page.description ? (
        <header className="tessera-page__head">
          {page.title ? <h1 className="tessera-page__title">{page.title}</h1> : null}
          {page.description ? (
            <p className="tessera-page__description">{page.description}</p>
          ) : null}
        </header>
      ) : null}
      {controls ? (
        <div className="tessera-page__filters" data-testid="page-filters">
          <FilterBar
            options={controls}
            data={choices.data}
            loading={choices.loading}
            error={null}
            filters={filters}
            onFilterChange={(emitted) => onFilterChange(controlled, emitted)}
          />
        </div>
      ) : null}
      <div
        className="tessera-page__grid"
        style={{
          gridTemplateColumns: `repeat(${page.layout.columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${rows}, var(--tessera-row))`,
        }}
      >
        {page.widgets.map((widget, index) => (
          <WidgetSlot
            key={`${index}:${widget.type}`}
            widget={widget}
            index={index}
            registry={registry}
            filters={filters}
            onFilterChange={onFilterChange}
          />
        ))}
      </div>
    </div>
  );
}
