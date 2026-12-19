'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { otherTheme, switchLabel, themeCookie, type Theme } from '@/lib/theme';

/**
 * Light or dark, for the console header and the portal top bar (Spec 10, R10.6, R10.7). The page
 * changes at once; the cookie makes the server render the same theme on the next request.
 */
export function ThemeSwitch({ initial, className }: { initial: Theme; className?: string }) {
  const router = useRouter();
  const [theme, setTheme] = useState<Theme>(initial);
  const label = switchLabel(theme);

  function toggle(): void {
    const next = otherTheme(theme);
    document.documentElement.dataset['theme'] = next;
    document.cookie = themeCookie(next);
    setTheme(next);
    router.refresh();
  }

  return (
    <button
      type="button"
      className={className}
      onClick={toggle}
      aria-label={label}
      title={label}
      data-testid="theme-switch"
      data-theme-current={theme}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {theme === 'dark' ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </>
        ) : (
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        )}
      </svg>
      <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
    </button>
  );
}
