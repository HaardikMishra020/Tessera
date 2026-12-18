/**
 * The six core widget types (R1.33) as registry definitions. A module registers them through its
 * manifest; nothing here touches the default registry, so a test can register them in isolation.
 */
import {
  barChartOptionsSchema,
  filterBarOptionsSchema,
  kpiCardOptionsSchema,
  lineChartOptionsSchema,
  tableOptionsSchema,
  textBlockOptionsSchema,
  type BarChartOptions,
  type FilterBarOptions,
  type KpiCardOptions,
  type LineChartOptions,
  type TableOptions,
  type TextBlockOptions,
} from './schemas/options';
import { WIDGET_QUERY_SPECS } from './schemas/query-spec';
import type { WidgetTypeDefinition } from './types';
import { BarChartWidget } from './widgets/bar-chart/component';
import { barChartExamples } from './widgets/bar-chart/examples';
import { FilterBar } from './widgets/filter-bar/component';
import { filterBarExamples } from './widgets/filter-bar/examples';
import { KpiCard } from './widgets/kpi-card/component';
import { kpiCardExamples } from './widgets/kpi-card/examples';
import { LineChartWidget } from './widgets/line-chart/component';
import { lineChartExamples } from './widgets/line-chart/examples';
import { Table } from './widgets/table/component';
import { tableExamples } from './widgets/table/examples';
import { TextBlock } from './widgets/text-block/component';
import { textBlockExamples } from './widgets/text-block/examples';

export const kpiCardWidget: WidgetTypeDefinition<KpiCardOptions> = {
  key: 'kpi_card',
  name: 'KPI card',
  description: 'One metric as a single large number.',
  component: KpiCard,
  optionsSchema: kpiCardOptionsSchema,
  querySpec: WIDGET_QUERY_SPECS.kpi_card,
  examples: kpiCardExamples,
  defaultSize: { w: 3, h: 2 },
};

export const tableWidget: WidgetTypeDefinition<TableOptions> = {
  key: 'table',
  name: 'Table',
  description: 'Result rows as a paged table with formatted cells.',
  component: Table,
  optionsSchema: tableOptionsSchema,
  querySpec: WIDGET_QUERY_SPECS.table,
  examples: tableExamples,
  defaultSize: { w: 6, h: 5 },
};

export const barChartWidget: WidgetTypeDefinition<BarChartOptions> = {
  key: 'bar_chart',
  name: 'Bar chart',
  description: 'Metrics by one dimension, as grouped or stacked bars.',
  component: BarChartWidget,
  optionsSchema: barChartOptionsSchema,
  querySpec: WIDGET_QUERY_SPECS.bar_chart,
  examples: barChartExamples,
  defaultSize: { w: 6, h: 4 },
};

export const lineChartWidget: WidgetTypeDefinition<LineChartOptions> = {
  key: 'line_chart',
  name: 'Line chart',
  description: 'Metrics over time at the query grain.',
  component: LineChartWidget,
  optionsSchema: lineChartOptionsSchema,
  querySpec: WIDGET_QUERY_SPECS.line_chart,
  examples: lineChartExamples,
  defaultSize: { w: 6, h: 4 },
};

export const filterBarWidget: WidgetTypeDefinition<FilterBarOptions> = {
  key: 'filter_bar',
  name: 'Filter bar',
  description: 'Page-level dimension and date range filters.',
  component: FilterBar,
  optionsSchema: filterBarOptionsSchema,
  querySpec: WIDGET_QUERY_SPECS.filter_bar,
  examples: filterBarExamples,
  defaultSize: { w: 12, h: 2 },
  filterDimensions: (options) => options.filters.map((control) => control.dimension),
};

export const textBlockWidget: WidgetTypeDefinition<TextBlockOptions> = {
  key: 'text_block',
  name: 'Text block',
  description: 'Static heading and paragraphs.',
  component: TextBlock,
  optionsSchema: textBlockOptionsSchema,
  querySpec: WIDGET_QUERY_SPECS.text_block,
  examples: textBlockExamples,
  defaultSize: { w: 4, h: 2 },
};

/** Erased to the common definition type so one list can be registered or iterated. */
export const CORE_WIDGET_TYPES: readonly WidgetTypeDefinition[] = [
  kpiCardWidget,
  tableWidget,
  barChartWidget,
  lineChartWidget,
  filterBarWidget,
  textBlockWidget,
] as WidgetTypeDefinition[];
