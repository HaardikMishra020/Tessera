import type { ColumnMeta, WidgetData } from '../types';

/** Column helpers shared by the data widgets. */

export function metricColumns(data: WidgetData): ColumnMeta[] {
  return data.columns.filter((c) => c.kind === 'metric');
}

export function dimensionColumns(data: WidgetData): ColumnMeta[] {
  return data.columns.filter((c) => c.kind === 'dimension');
}

export function timeColumn(data: WidgetData): ColumnMeta | undefined {
  return data.columns.find((c) => c.kind === 'time');
}

export function findColumn(data: WidgetData, key: string | undefined): ColumnMeta | undefined {
  return key === undefined ? undefined : data.columns.find((c) => c.key === key);
}
