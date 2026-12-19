import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { ConfidencePill } from '@/components/admin/review/confidence-pill';
import review from '@/components/admin/review/review.module.css';
import sources from '@/components/admin/sources/sources.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import {
  displayValue,
  REASON_LABELS,
  reviewFilters,
  reviewQuery,
  STATUS_LABELS,
  type ReviewCounts,
  type ReviewItemPage,
} from '@/lib/admin/review';
import { adminSession } from '@/lib/admin/session';
import { formatTime } from '@/lib/admin/sources';
import { TitleBar } from '@/components/admin/shell/title-bar';

const PAGE_SIZE = 50;
/** Values shown per item in the list. */
const PREVIEW_VALUES = 3;

/**
 * The review queue (Spec 03, R3.20, R3.24): pending items per source and entity type, and the
 * items themselves, filtered by status, source and entity type, newest first. The filters are a
 * plain GET form, so the list works before the page hydrates.
 */
export default async function ReviewQueuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const session = await adminSession();
  const gate = tenantGate(session, ['records.review']);
  if (gate) return gate;
  const filters = reviewFilters(params);
  const rawOffset = Number(
    Array.isArray(params['offset']) ? params['offset'][0] : params['offset'],
  );
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const [page, counts] = await Promise.all([
    adminGet<ReviewItemPage>(`/review-items${reviewQuery(filters, { limit: PAGE_SIZE, offset })}`),
    adminGet<ReviewCounts>('/review-items/counts'),
  ]);
  const sourceOptions = [
    ...new Map(counts.counts.map((c) => [c.sourceId, c.sourceName])).entries(),
  ];
  const typeOptions = [...new Set(counts.counts.map((c) => c.entityTypeKey))];
  // A filter for a source with nothing pending still shows as chosen.
  if (filters.sourceId && !sourceOptions.some(([id]) => id === filters.sourceId))
    sourceOptions.push([filters.sourceId, page.items[0]?.source.name ?? 'Chosen source']);
  if (filters.entityType && !typeOptions.includes(filters.entityType))
    typeOptions.push(filters.entityType);
  const last = Math.min(offset + page.items.length, page.total);
  const pageLink = (o: number) =>
    `/admin/review${reviewQuery(filters, o > 0 ? { offset: o } : {})}`;
  const itemQuery = reviewQuery(filters);

  return (
    <>
      <TitleBar
        title="Review queue"
        breadcrumb={[{ label: 'Data' }, { label: 'Review queue' }]}
        description="Records an AI parser was not sure about, or that did not pass validation, wait here instead of reaching dashboards. Open one to compare it with its document, correct it if needed, and approve or reject it."
      />
      {typeof params['decided'] === 'string' ? (
        <p role="status" className={review.notice} data-testid="review-decided">
          {params['decided'] === 'rejected' ? 'Item rejected.' : 'Item approved.'} No more items are
          waiting{filters.sourceId || filters.entityType ? ' for these filters' : ''}.
        </p>
      ) : null}

      <h2>Pending by source</h2>
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="review-counts">
          <thead>
            <tr>
              <th>Source</th>
              <th>Entity type</th>
              <th className={review.numeric}>Pending</th>
            </tr>
          </thead>
          <tbody>
            {counts.counts.map((c) => (
              <tr key={`${c.sourceId}-${c.entityTypeId}`}>
                <td>
                  <Link
                    href={`/admin/review${reviewQuery({ status: 'pending', sourceId: c.sourceId, entityType: c.entityTypeKey })}`}
                  >
                    {c.sourceName}
                  </Link>
                </td>
                <td>{c.entityTypeKey}</td>
                <td className={review.numeric}>{c.pending}</td>
              </tr>
            ))}
            {counts.counts.length === 0 ? (
              <tr>
                <td colSpan={3}>Nothing is waiting for review.</td>
              </tr>
            ) : (
              <tr>
                <th scope="row" colSpan={2}>
                  Total
                </th>
                <td className={review.numeric} data-testid="review-total">
                  {counts.total}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h2>Items</h2>
      <form method="get" action="/admin/review" className={review.filters} aria-label="Filters">
        <label>
          Status
          <select name="status" defaultValue={filters.status} data-testid="review-filter-status">
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="all">All</option>
          </select>
        </label>
        <label>
          Source
          <select
            name="sourceId"
            defaultValue={filters.sourceId ?? ''}
            data-testid="review-filter-source"
          >
            <option value="">All sources</option>
            {sourceOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Entity type
          <select
            name="entityType"
            defaultValue={filters.entityType ?? ''}
            data-testid="review-filter-entity-type"
          >
            <option value="">All entity types</option>
            {typeOptions.map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={`${styles.button} ${styles.secondary}`}>
          Apply
        </button>
      </form>

      <div className={sources.wrap}>
        <div className={styles.tableWrap}>
          <table className={styles.table} data-testid="review-items">
            <thead>
              <tr>
                <th>Queued</th>
                <th>Source</th>
                <th>Entity type</th>
                <th>Values</th>
                <th>Confidence</th>
                <th>Reason</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((item) => (
                <tr key={item.id} data-testid={`review-item-${item.id}`} data-status={item.status}>
                  <td>{formatTime(item.createdAt)}</td>
                  <td>{item.source.name}</td>
                  <td>{item.entityType.name}</td>
                  <td>
                    <dl className={review.values}>
                      {Object.entries(item.values)
                        .slice(0, PREVIEW_VALUES)
                        .map(([k, v]) => (
                          <div key={k} style={{ display: 'contents' }}>
                            <dt>{k}</dt>
                            <dd>{displayValue(v)}</dd>
                          </div>
                        ))}
                    </dl>
                  </td>
                  <td>
                    <ConfidencePill confidence={item.confidence} />
                  </td>
                  <td title={item.reasonText}>{REASON_LABELS[item.reason]}</td>
                  <td>{STATUS_LABELS[item.status]}</td>
                  <td>
                    <Link
                      href={`/admin/review/${encodeURIComponent(item.id)}${itemQuery}`}
                      data-testid="review-open"
                    >
                      {item.status === 'pending' ? 'Review' : 'Open'}
                    </Link>
                  </td>
                </tr>
              ))}
              {page.items.length === 0 ? (
                <tr>
                  <td colSpan={8}>No items match these filters.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
      <nav className={review.pager} aria-label="Review pages">
        <span>{page.total === 0 ? 'No items' : `${offset + 1} to ${last} of ${page.total}`}</span>
        {offset > 0 ? <Link href={pageLink(Math.max(0, offset - PAGE_SIZE))}>Newer</Link> : null}
        {last < page.total ? <Link href={pageLink(offset + PAGE_SIZE)}>Older</Link> : null}
      </nav>
    </>
  );
}
