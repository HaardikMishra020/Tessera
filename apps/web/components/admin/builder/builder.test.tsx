// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Page } from '@tessera/schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { Builder } from './builder';
import { NewPageBuilder } from './new-page';

afterEach(cleanup);

function doc(): Page {
  return {
    kind: 'page',
    key: 'layout_test',
    title: 'Layout test',
    permission: 'pages.view',
    filters: [],
    layout: { columns: 12 },
    widgets: [
      { type: 'kpi_card', x: 0, y: 0, w: 3, h: 2, options: {} },
      { type: 'text_block', x: 3, y: 0, w: 4, h: 2, options: { text: 'Hello' } },
    ],
  };
}

function cell(index: number) {
  const element = screen.getByTestId(`builder-widget-${index}`);
  const n = (name: string) => Number(element.getAttribute(`data-${name}`));
  return { element, x: n('x'), y: n('y'), w: n('w'), h: n('h') };
}

function handle(index: number) {
  return screen.getByTestId(`builder-widget-${index}-handle`);
}

describe('Builder keyboard moves and resizes', () => {
  it('moves the focused widget with arrow keys', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    handle(0).focus();
    fireEvent.keyDown(handle(0), { key: 'ArrowDown' });
    fireEvent.keyDown(handle(0), { key: 'ArrowDown' });
    fireEvent.keyDown(handle(0), { key: 'ArrowRight' });
    expect(cell(0)).toMatchObject({ x: 1, y: 2, w: 3, h: 2 });
    fireEvent.keyDown(handle(0), { key: 'ArrowUp' });
    fireEvent.keyDown(handle(0), { key: 'ArrowLeft' });
    expect(cell(0)).toMatchObject({ x: 0, y: 1 });
    expect(cell(0).element.getAttribute('data-selected')).toBe('true');
    expect(handle(0).getAttribute('aria-pressed')).toBe('true');
  });

  it('resizes with shift and arrow keys, never past 12 columns', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    fireEvent.keyDown(handle(1), { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyDown(handle(1), { key: 'ArrowLeft', shiftKey: true });
    expect(cell(1)).toMatchObject({ x: 3, y: 0, w: 3, h: 3 });
    for (let i = 0; i < 15; i += 1)
      fireEvent.keyDown(handle(1), { key: 'ArrowRight', shiftKey: true });
    expect(cell(1)).toMatchObject({ x: 3, w: 9 });
  });

  it('pushes a widget down when another is moved onto it', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    fireEvent.keyDown(handle(0), { key: 'ArrowRight' });
    expect(cell(0)).toMatchObject({ x: 1, y: 0 });
    expect(cell(1)).toMatchObject({ x: 3, y: 2 });
  });

  it('undoes and redoes each step and tracks unsaved changes', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    const undo = screen.getByTestId('builder-undo') as HTMLButtonElement;
    const redo = screen.getByTestId('builder-redo') as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    expect(screen.getByTestId('builder-dirty').getAttribute('data-dirty')).toBe('false');

    fireEvent.keyDown(handle(0), { key: 'ArrowDown' });
    fireEvent.keyDown(handle(0), { key: 'ArrowDown' });
    expect(screen.getByTestId('builder-dirty').getAttribute('data-dirty')).toBe('true');
    fireEvent.click(undo);
    expect(cell(0).y).toBe(1);
    fireEvent.keyDown(handle(0), { key: 'z', ctrlKey: true });
    expect(cell(0).y).toBe(0);
    expect(undo.disabled).toBe(true);
    expect(screen.getByTestId('builder-dirty').getAttribute('data-dirty')).toBe('false');
    fireEvent.click(redo);
    fireEvent.keyDown(handle(0), { key: 'y', ctrlKey: true });
    expect(cell(0).y).toBe(2);
    expect(redo.disabled).toBe(true);
  });

  it('removes the focused widget with Delete and from the inspector slot', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    fireEvent.keyDown(handle(0), { key: 'Delete' });
    expect(screen.queryByTestId('builder-widget-1')).toBeNull();
    expect(cell(0).element.getAttribute('data-widget-type')).toBe('text_block');
    fireEvent.click(handle(0));
    fireEvent.click(screen.getByTestId('builder-remove'));
    expect(screen.queryByTestId('builder-widget-0')).toBeNull();
  });
});

describe('Builder palette and canvas', () => {
  it('lists the registry types and adds one at the first free spot, selected', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    for (const key of ['kpi_card', 'table', 'bar_chart', 'line_chart', 'filter_bar', 'text_block'])
      expect(screen.getByTestId(`builder-palette-${key}`)).toBeTruthy();
    expect(screen.getByTestId('builder-palette-bar_chart').textContent).toContain(
      'Metrics by one dimension',
    );
    fireEvent.click(screen.getByTestId('builder-palette-bar_chart'));
    expect(cell(2)).toMatchObject({ x: 0, y: 2, w: 6, h: 4 });
    expect(cell(2).element.getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('builder-inspector').textContent).toContain('Bar chart');
    expect(screen.getByTestId('builder-json-document').textContent).toContain('"bar_chart"');
  });

  it('shows a placeholder for a widget with no query and renders a widget that needs none', () => {
    render(<Builder initialDocument={doc()} draftVersion={3} />);
    expect(cell(0).element.querySelector('[data-widget-state="placeholder"]')?.textContent).toMatch(
      /No query yet/,
    );
    expect(cell(1).element.textContent).toContain('Hello');
  });
});

describe('NewPageBuilder', () => {
  it('validates the key and title, then opens a blank page', () => {
    render(<NewPageBuilder existingKeys={['taken']} />);
    fireEvent.change(screen.getByTestId('builder-new-key'), { target: { value: 'Bad Key' } });
    fireEvent.click(screen.getByTestId('builder-new-start'));
    expect(screen.getAllByRole('alert').length).toBe(2);

    fireEvent.change(screen.getByTestId('builder-new-key'), { target: { value: 'taken' } });
    fireEvent.change(screen.getByTestId('builder-new-title'), { target: { value: 'A title' } });
    fireEvent.click(screen.getByTestId('builder-new-start'));
    expect(screen.getByRole('alert').textContent).toContain('already exists');

    fireEvent.change(screen.getByTestId('builder-new-key'), { target: { value: 'fresh_page' } });
    fireEvent.click(screen.getByTestId('builder-new-start'));
    expect(screen.getByTestId('builder-canvas')).toBeTruthy();
    expect(screen.getByTestId('builder-dirty').textContent).toBe('New page, not saved yet');
    expect(screen.getByTestId('builder-json-document').textContent).toContain('"fresh_page"');
  });
});
