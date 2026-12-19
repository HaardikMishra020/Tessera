import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RecordsTable } from '@/components/admin/records/records-table';
import styles from '@/components/admin/records/records.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import { recordColumns, type RecordPageView } from '@/lib/admin/lineage';
import { adminSession, hasPermission } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

const PAGE_SIZE = 50;

/** The typed records of one entity type, newest first, each with its lineage (R2.24). */
export default async function RecordsPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ offset?: string }>;
}) {
  const { key } = await params;
  const { offset: rawOffset } = await searchParams;
  const session = await adminSession();
  const gate = tenantGate(session, ['semantic.query']);
  if (gate) return gate;
  const path = `/entity-types/${encodeURIComponent(key)}`;
  const type = await adminGetOptional<EntityTypeView>(path);
  if (!type) notFound();
  const parsed = Number(rawOffset);
  const offset = Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
  const page = await adminGet<RecordPageView>(
    `${path}/records?limit=${PAGE_SIZE}&offset=${offset}`,
  );
  const columns = recordColumns(type.definition.fields, page.items);
  const base = `/admin/records/${encodeURIComponent(type.key)}`;
  const last = Math.min(offset + page.items.length, page.total);

  return (
    <>
      <TitleBar
        title={`Records: ${type.definition.name}`}
        breadcrumb={[
          { label: 'Data' },
          { label: 'Records', href: '/admin/records' },
          { label: type.definition.name },
        ]}
        description={
          <>
            Every typed record of {type.key}, newest first. Lineage shows the raw records each one
            came from: the source and run that fetched them, the parser that wrote them and the
            payload exactly as it arrived.
          </>
        }
        actions={
          hasPermission(session, 'records.upload') || hasPermission(session, 'sources.manage') ? (
            <Link href={`/admin/uploads/${encodeURIComponent(type.key)}`}>Uploads and mapping</Link>
          ) : undefined
        }
      />
      <RecordsTable entityTypeKey={type.key} columns={columns} rows={page.items} />
      <nav className={styles.pager} aria-label="Record pages" data-testid="records-pager">
        <span>{page.total === 0 ? 'No records' : `${offset + 1} to ${last} of ${page.total}`}</span>
        {offset > 0 ? (
          <Link href={`${base}?offset=${Math.max(0, offset - PAGE_SIZE)}`}>Newer</Link>
        ) : null}
        {last < page.total ? (
          <Link href={`${base}?offset=${offset + PAGE_SIZE}`}>Older</Link>
        ) : null}
      </nav>
    </>
  );
}
