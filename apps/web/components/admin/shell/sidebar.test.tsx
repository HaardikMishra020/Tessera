// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VisibleGroup } from './admin-nav';
import { Sidebar, SidebarMenuButton, SidebarProvider } from './sidebar';

let pathname = '/admin/sources';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

const GROUPS: VisibleGroup[] = [
  {
    label: 'Data',
    links: [
      { href: '/admin/sources', label: 'Sources' },
      { href: '/admin/uploads', label: 'Uploads' },
    ],
  },
  { label: 'Access', links: [{ href: '/admin/roles', label: 'Roles' }] },
];

function renderShell(showTenants = false) {
  return render(
    <SidebarProvider>
      <SidebarMenuButton />
      <Sidebar groups={GROUPS} showTenants={showTenants} />
    </SidebarProvider>,
  );
}

function nav(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Admin sections' });
}

afterEach(() => {
  cleanup();
  pathname = '/admin/sources';
});

describe('Sidebar', () => {
  it('shows each group with its label and marks only the current link', () => {
    pathname = '/admin/roles/new';
    renderShell();
    const access = within(nav()).getByRole('group', { name: 'Access' });
    expect(within(access).getByRole('link', { name: 'Roles' }).getAttribute('aria-current')).toBe(
      'page',
    );
    const data = within(nav()).getByRole('group', { name: 'Data' });
    for (const link of within(data).getAllByRole('link')) {
      expect(link.hasAttribute('aria-current')).toBe(false);
    }
  });

  it('puts Tenants first on the platform host, current only on the console home', () => {
    pathname = '/admin';
    renderShell(true);
    const links = within(nav()).getAllByRole('link');
    expect(links[0]?.textContent).toBe('Tenants');
    expect(links[0]?.getAttribute('aria-current')).toBe('page');
    cleanup();
    pathname = '/admin/sources';
    renderShell(true);
    const tenants = within(nav()).getByRole('link', { name: 'Tenants' });
    expect(tenants.hasAttribute('aria-current')).toBe(false);
  });

  it('opens the panel from the menu button, moving focus in, and closes it on Escape', () => {
    renderShell();
    const button = screen.getByRole('button', { name: 'Open menu' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-controls')).toBe(nav().id);
    expect(nav().hasAttribute('data-open')).toBe(false);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Close menu');
    expect(nav().getAttribute('data-open')).toBe('true');
    expect(document.activeElement).toBe(within(nav()).getByRole('link', { name: 'Sources' }));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(nav().hasAttribute('data-open')).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it('closes the panel when the button is pressed again or a link is chosen', () => {
    renderShell();
    const button = screen.getByRole('button', { name: 'Open menu' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    // jsdom cannot follow the link to another document; the sidebar's own click handler still runs.
    nav().addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(within(nav()).getByRole('link', { name: 'Uploads' }));
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(nav().hasAttribute('data-open')).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it('ignores Escape while the panel is closed', () => {
    renderShell();
    const button = screen.getByRole('button', { name: 'Open menu' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).not.toBe(button);
  });
});
