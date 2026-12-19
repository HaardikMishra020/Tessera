import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './shell.module.css';

/** One step of a breadcrumb; the last step, the current screen's place, usually has no link. */
export interface Crumb {
  label: string;
  href?: string;
}

/**
 * The bar each console screen opens with (Spec 10, R10.14): an optional breadcrumb, the `<h1>`
 * title, a one-line description and actions on the right. Safe to render on the server.
 */
export function TitleBar({
  title,
  breadcrumb,
  description,
  actions,
  titleTestId,
}: {
  title: ReactNode;
  breadcrumb?: readonly Crumb[];
  description?: ReactNode;
  actions?: ReactNode;
  titleTestId?: string;
}) {
  return (
    <header className={styles.titleBar}>
      <div className={styles.titleText}>
        {breadcrumb && breadcrumb.length > 0 ? (
          <nav className={styles.breadcrumb} aria-label="Breadcrumb">
            <ol>
              {breadcrumb.map((crumb, i) => (
                <li key={`${i}-${crumb.label}`}>
                  {crumb.href ? <Link href={crumb.href}>{crumb.label}</Link> : crumb.label}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <h1 data-testid={titleTestId}>{title}</h1>
        {description ? <div className={styles.titleDescription}>{description}</div> : null}
      </div>
      {actions ? <div className={styles.titleActions}>{actions}</div> : null}
    </header>
  );
}
