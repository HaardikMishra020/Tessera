import { and, asc, countDistinct, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { configObjects } from '../schema/config-objects';
import { entityTypes } from '../schema/entity-types';
import { connectorRuns, dataSources, parsers, rawRecords, records } from '../schema/ingestion';
import { tenantRouting, tenants, userRoles, users } from '../schema/tenancy';
import type { TenantTransaction } from '../tenant-scope';

/**
 * The counts the onboarding checklist reads (Spec 05, R5.2, R5.3). Every number is a plain read of
 * the tenant's own rows; which count makes a step done is decided by the API.
 */
export interface OnboardingState {
  tenant: { slug: string; name: string; status: 'active' | 'suspended'; routed: boolean } | null;
  entityTypes: number;
  /** Active or paused sources other than upload sources. */
  sources: number;
  uploadSources: number;
  /** Upload sources holding at least one raw record. */
  uploadSourcesWithRecords: number;
  /** Non-archived sources with at least one run. */
  sourcesWithRuns: number;
  /** Of those, the sources that have an active parser. */
  sourcesWithRunsAndParser: number;
  /** Succeeded runs that wrote at least one raw record. */
  succeededRunsWithRecords: number;
  records: number;
  publishedPages: number;
  publishedMenus: number;
  users: number;
  /** Users other than the first one created (the first administrator) holding at least one role. */
  usersWithRoleBesidesFirst: number;
}

const count = sql<number>`count(*)::int`;

/**
 * Read-only counts for the onboarding checklist, inside the tenant's transaction. `tenants` and
 * `tenant_routing` are platform tables without row-level security, so those reads name the scope's
 * own tenant id and no other.
 */
export class OnboardingRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async state(): Promise<OnboardingState> {
    const [tenantRow] = await this.tx
      .select({
        slug: tenants.slug,
        name: tenants.name,
        status: tenants.status,
        routed: sql<boolean>`${tenantRouting.tenantId} IS NOT NULL`,
      })
      .from(tenants)
      .leftJoin(tenantRouting, eq(tenantRouting.tenantId, tenants.id))
      .where(eq(tenants.id, this.tenantId))
      .limit(1);

    const [entityTypeCount] = await this.tx
      .select({ n: count })
      .from(entityTypes)
      .where(eq(entityTypes.status, 'active'));

    const live = ne(dataSources.status, 'archived');
    const upload = eq(dataSources.connectorType, 'upload');
    const [sourceCounts] = await this.tx
      .select({
        sources: sql<number>`count(*) FILTER (WHERE ${dataSources.connectorType} <> 'upload')::int`,
        uploadSources: sql<number>`count(*) FILTER (WHERE ${dataSources.connectorType} = 'upload')::int`,
      })
      .from(dataSources)
      .where(live);
    const [uploadsWithRecords] = await this.tx
      .select({ n: countDistinct(dataSources.id) })
      .from(dataSources)
      .innerJoin(rawRecords, eq(rawRecords.sourceId, dataSources.id))
      .where(and(live, upload));
    const [withRuns] = await this.tx
      .select({ n: countDistinct(dataSources.id) })
      .from(dataSources)
      .innerJoin(connectorRuns, eq(connectorRuns.sourceId, dataSources.id))
      .where(live);
    const [withRunsAndParser] = await this.tx
      .select({ n: countDistinct(dataSources.id) })
      .from(dataSources)
      .innerJoin(connectorRuns, eq(connectorRuns.sourceId, dataSources.id))
      .innerJoin(parsers, and(eq(parsers.sourceId, dataSources.id), eq(parsers.status, 'active')))
      .where(live);

    const [runCount] = await this.tx
      .select({ n: count })
      .from(connectorRuns)
      .where(and(eq(connectorRuns.status, 'succeeded'), sql`${connectorRuns.written} > 0`));

    const [recordCount] = await this.tx.select({ n: count }).from(records);

    const [configCounts] = await this.tx
      .select({
        pages: sql<number>`count(*) FILTER (WHERE ${configObjects.kind} = 'page')::int`,
        menus: sql<number>`count(*) FILTER (WHERE ${configObjects.kind} = 'menu')::int`,
      })
      .from(configObjects)
      .where(isNotNull(configObjects.publishedVersion));

    const [first] = await this.tx
      .select({ id: users.id })
      .from(users)
      .orderBy(asc(users.createdAt), asc(users.id))
      .limit(1);
    const [userCount] = await this.tx.select({ n: count }).from(users);
    const [withRole] = first
      ? await this.tx
          .select({ n: sql<number>`count(DISTINCT ${userRoles.userId})::int` })
          .from(userRoles)
          .where(ne(userRoles.userId, first.id))
      : [{ n: 0 }];

    return {
      tenant: tenantRow ?? null,
      entityTypes: entityTypeCount?.n ?? 0,
      sources: sourceCounts?.sources ?? 0,
      uploadSources: sourceCounts?.uploadSources ?? 0,
      uploadSourcesWithRecords: uploadsWithRecords?.n ?? 0,
      sourcesWithRuns: withRuns?.n ?? 0,
      sourcesWithRunsAndParser: withRunsAndParser?.n ?? 0,
      succeededRunsWithRecords: runCount?.n ?? 0,
      records: recordCount?.n ?? 0,
      publishedPages: configCounts?.pages ?? 0,
      publishedMenus: configCounts?.menus ?? 0,
      users: userCount?.n ?? 0,
      usersWithRoleBesidesFirst: withRole?.n ?? 0,
    };
  }
}
