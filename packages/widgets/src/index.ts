/**
 * @tessera/widgets: the widget registry, the six core widget types and the value formatter
 * (R1.33). Widgets receive semantic query results and validated options; they never fetch and
 * never hold SQL. The React-free schemas live under `@tessera/widgets/schemas`.
 */
export * from './schemas/index';
export * from './types';
export * from './format';
export * from './registry';
export * from './core-widgets';
export { KpiCard } from './widgets/kpi-card/component';
export { Table } from './widgets/table/component';
export { BarChartWidget } from './widgets/bar-chart/component';
export { LineChartWidget } from './widgets/line-chart/component';
export { FilterBar } from './widgets/filter-bar/component';
export { TextBlock } from './widgets/text-block/component';
export { WidgetGallery, type WidgetGalleryProps } from './gallery';
export { WidgetFrame, CHART_COLOURS, seriesColour, type WidgetFrameProps } from './widgets/frame';
export { presetRange, PRESET_LABELS, type DateRange } from './widgets/filter-bar/presets';
