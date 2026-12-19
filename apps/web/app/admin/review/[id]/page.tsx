import { notFound } from 'next/navigation';
import review from '@/components/admin/review/review.module.css';
import { ReviewItemPanel } from '@/components/admin/review/review-item-panel';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import {
  reviewFilters,
  reviewQuery,
  type ReviewItemDetail,
  type ReviewItemPage,
} from '@/lib/admin/review';
import { adminSession } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** Pending ids fetched to find the next item after a decision. */
const NEXT_WINDOW = 200;

const DECIDED: Readonly<Record<string, string>> = {
  approved: 'Previous item approved as extracted.',
  'approved-corrected': 'Previous item approved with corrections and written with confidence 1.',
  rejected: 'Previous item rejected.',
};

/** One review item beside its document (Spec 03, R3.20, R3.21). */
export default async function ReviewItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const session = await adminSession();
  const gate = tenantGate(session, ['records.review']);
  if (gate) return gate;
  const item = await adminGetOptional<ReviewItemDetail>(`/review-items/${encodeURIComponent(id)}`);
  if (!item) notFound();
  const filters = { ...reviewFilters(query), status: 'pending' as const };
  const pending = await adminGet<ReviewItemPage>(
    `/review-items${reviewQuery(filters, { limit: NEXT_WINDOW })}`,
  );
  const decided = typeof query['decided'] === 'string' ? DECIDED[query['decided']] : undefined;

  return (
    <>
      <TitleBar
        title={`Review: ${item.entityType.name}`}
        titleTestId="review-item-title"
        breadcrumb={[
          { label: 'Data' },
          { label: 'Review queue', href: '/admin/review' },
          { label: item.entityType.name },
        ]}
      />
      {decided ? (
        <p role="status" className={review.notice} data-testid="review-decided">
          {decided}
        </p>
      ) : null}
      <ReviewItemPanel
        key={item.id}
        item={item}
        pendingIds={pending.items.map((i) => i.id)}
        listQuery={reviewQuery(reviewFilters(query))}
      />
    </>
  );
}
