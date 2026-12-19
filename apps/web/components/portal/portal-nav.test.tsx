// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@tessera/schemas';
import { PortalNav } from './portal-nav';

vi.mock('next/navigation', () => ({ usePathname: () => '/first' }));

afterEach(cleanup);

const items: MenuItem[] = [
  { label: 'First', pageKey: 'first' },
  { label: 'Second', pageKey: 'second' },
];

function setUp() {
  render(<PortalNav items={items} currentPageKey="first" />);
  const button = screen.getByRole('button', { name: 'Menu' });
  const nav = screen.getByRole('navigation', { name: 'Main menu' });
  return { button, nav };
}

describe('PortalNav', () => {
  it('keeps the menu as a navigation landmark with the current page marked', () => {
    const { nav } = setUp();
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('First');
  });

  it('ties the menu button to the panel and reports whether it is open', () => {
    const { button } = setUp();
    const panelId = button.getAttribute('aria-controls');
    expect(panelId).toBeTruthy();
    const panel = document.getElementById(panelId ?? '');
    expect(panel?.contains(screen.getByRole('navigation', { name: 'Main menu' }))).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('moves focus into the panel when it opens', () => {
    const { button } = setUp();
    fireEvent.click(button);
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'First' }));
  });

  it('closes on Escape and returns focus to the button', () => {
    const { button } = setUp();
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('closes when a link is chosen', () => {
    const { button } = setUp();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('link', { name: 'Second' }));
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});
