import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import review from '@/components/admin/review/review.module.css';
import sources from '@/components/admin/sources/sources.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import {
  formatCost,
  formatDuration,
  formatTokens,
  monthLabel,
  monthParam,
  outcomeLabel,
  purposeLabel,
  shiftMonth,
  usageMeter,
  type PlatformAiUsageView,
  type TenantAiUsageView,
  type UsageGroup,
} from '@/lib/admin/ai-usage';
import { actingTenant, adminSession } from '@/lib/admin/session';
import { formatTime } from '@/lib/admin/sources';
import { TitleBar } from '@/components/admin/shell/title-bar';

/**
 * AI usage (Spec 03, R3.25): the acting tenant's month (tokens against its monthly limit, cost,
 * breakdowns by purpose, outcome and model, and the newest calls). A platform administrator also
 * sees every tenant's month, with or without an acting tenant.
 */
export default async function AiUsagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const month = monthParam((await searchParams)['month']);
  const session = await adminSession();
  if (session.kind === 'platform-anonymous' || session.kind === 'tenant-anonymous') return null;
  const platform = session.kind === 'platform';
  const tenantGateNode = tenantGate(session, ['audit.view']);
  // A platform administrator without an acting tenant still gets the all-tenants view.
  if (tenantGateNode && !platform) return tenantGateNode;
  const query = month ? `?month=${month}` : '';
  const [tenantUsage, platformUsage] = await Promise.all([
    actingTenant(session) && !tenantGateNode
      ? adminGet<TenantAiUsageView>(`/ai/usage${query}`)
      : Promise.resolve(null),
    platform ? adminGet<PlatformAiUsageView>(`/platform/ai-usage${query}`) : Promise.resolve(null),
  ]);
  const shown = tenantUsage?.month ?? platformUsage?.month ?? month ?? '';
  const current = tenantUsage?.current ?? platformUsage?.current ?? true;

  return (
    <>
      <TitleBar
        title="AI usage"
        breadcrumb={[{ label: 'AI' }, { label: 'AI usage' }]}
        description={
          <>
            Every call to an AI model goes through the platform&apos;s gateway and is recorded here
            with its tokens and cost. Cost is in US dollars from the configured price table; a model
            without a price shows as unknown. Months are calendar months in UTC.
          </>
        }
      />
      <nav className={review.pager} aria-label="Months">
        <Link href={`/admin/ai-usage?month=${shiftMonth(shown, -1)}`}>Previous month</Link>
        <strong data-testid="ai-usage-month">{monthLabel(shown)}</strong>
        {current ? null : (
          <Link href={`/admin/ai-usage?month=${shiftMonth(shown, 1)}`}>Next month</Link>
        )}
        {current ? null : <Link href="/admin/ai-usage">This month</Link>}
      </nav>
      {tenantUsage ? <TenantUsage usage={tenantUsage} /> : null}
      {tenantGateNode && platform ? tenantGateNode : null}
      {platformUsage ? <PlatformUsage usage={platformUsage} /> : null}
    </>
  );
}

function TenantUsage({ usage }: { usage: TenantAiUsageView }) {
  const meter = usageMeter(usage.totals.tokens, usage.limit.tokens);
  return (
    <section aria-labelledby="ai-usage-tenant" data-testid="ai-usage-tenant">
      <h2 id="ai-usage-tenant">This tenant</h2>
      <div className={review.meter}>
        <label htmlFor="ai-usage-meter">
          {usage.current ? 'Tokens used this month to date' : 'Tokens used in the month'}, against
          the monthly limit (
          {usage.limit.source === 'tenant' ? 'set for this tenant' : 'platform default'})
        </label>
        <meter
          id="ai-usage-meter"
          min={0}
          max={Math.max(usage.limit.tokens, 1)}
          value={usage.totals.tokens}
          low={usage.limit.tokens * 0.8}
          high={usage.limit.tokens}
          optimum={0}
          data-testid="ai-usage-meter"
        >
          {meter.text}
        </meter>
        <span
          data-testid="ai-usage-meter-text"
          data-level={meter.level}
          className={meter.level === 'ok' ? sources.muted : sources.error}
        >
          {meter.text}
          {meter.level === 'over'
            ? '. The limit is reached: AI calls are refused until next month.'
            : meter.level === 'warning'
              ? '. Close to the limit.'
              : ''}
        </span>
      </div>
      <div className={review.stats}>
        <Stat label="Calls" value={formatTokens(usage.totals.calls)} testId="ai-usage-calls" />
        <Stat label="Tokens" value={formatTokens(usage.totals.tokens)} testId="ai-usage-tokens" />
        <Stat
          label="Cost"
          value={formatCost(usage.totals.costUsd, usage.totals.unpricedCalls)}
          testId="ai-usage-cost"
        />
        <Stat label="Model now" value={`${usage.gateway.provider} / ${usage.gateway.model}`} />
      </div>
      <div className={review.breakdowns}>
        <Breakdown
          title="By purpose"
          groups={usage.byPurpose}
          label={purposeLabel}
          testId="ai-usage-by-purpose"
        />
        <Breakdown
          title="By outcome"
          groups={usage.byOutcome}
          label={outcomeLabel}
          testId="ai-usage-by-outcome"
        />
        <Breakdown
          title="By model"
          groups={usage.byModel}
          label={(k) => k}
          testId="ai-usage-by-model"
        />
      </div>
      <h3>Recent calls</h3>
      <div className={sources.wrap}>
        <div className={styles.tableWrap}>
          <table className={styles.table} data-testid="ai-usage-calls-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Purpose</th>
                <th>Model</th>
                <th>Outcome</th>
                <th className={review.numeric}>Input</th>
                <th className={review.numeric}>Output</th>
                <th className={review.numeric}>Cache</th>
                <th className={review.numeric}>Cost</th>
                <th className={review.numeric}>Duration</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {usage.recent.map((c) => (
                <tr key={c.id} data-testid="ai-usage-call" data-purpose={c.purpose}>
                  <td>{formatTime(c.createdAt)}</td>
                  <td>{purposeLabel(c.purpose)}</td>
                  <td>
                    {c.provider} / {c.model}
                  </td>
                  <td>
                    {outcomeLabel(c.outcome)}
                    {c.attempts > 1 ? ` (${c.attempts} attempts)` : ''}
                  </td>
                  <td className={review.numeric}>{formatTokens(c.inputTokens)}</td>
                  <td className={review.numeric}>{formatTokens(c.outputTokens)}</td>
                  <td className={review.numeric}>
                    {formatTokens(c.cacheReadTokens + c.cacheWriteTokens)}
                  </td>
                  <td className={review.numeric}>{formatCost(c.costUsd)}</td>
                  <td className={review.numeric}>{formatDuration(c.durationMs)}</td>
                  <td className={sources.cell}>{c.detail ?? ''}</td>
                </tr>
              ))}
              {usage.recent.length === 0 ? (
                <tr>
                  <td colSpan={10}>No AI calls in this month.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function PlatformUsage({ usage }: { usage: PlatformAiUsageView }) {
  return (
    <section aria-labelledby="ai-usage-platform" data-testid="ai-usage-platform">
      <h2 id="ai-usage-platform">All tenants</h2>
      <div className={sources.wrap}>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Tenant</th>
                <th className={review.numeric}>Calls</th>
                <th className={review.numeric}>Tokens</th>
                <th className={review.numeric}>Limit used</th>
                <th className={review.numeric}>Cost</th>
                <th>By purpose</th>
              </tr>
            </thead>
            <tbody>
              {usage.tenants.map((t) => (
                <tr key={t.tenantId} data-testid={`ai-usage-tenant-${t.slug}`}>
                  <td>
                    {t.name} ({t.slug})
                  </td>
                  <td className={review.numeric}>{formatTokens(t.calls)}</td>
                  <td className={review.numeric}>{formatTokens(t.tokens)}</td>
                  <td className={review.numeric}>
                    {usageMeter(t.tokens, t.limit.tokens).percent}% of{' '}
                    {formatTokens(t.limit.tokens)}
                  </td>
                  <td className={review.numeric}>{formatCost(t.costUsd, t.unpricedCalls)}</td>
                  <td>
                    {t.byPurpose
                      .map((g) => `${purposeLabel(g.key)}: ${formatTokens(g.tokens)}`)
                      .join('; ')}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">Total</th>
                <td className={review.numeric}>{formatTokens(usage.totals.calls)}</td>
                <td className={review.numeric}>{formatTokens(usage.totals.tokens)}</td>
                <td></td>
                <td className={review.numeric}>
                  {formatCost(usage.totals.costUsd, usage.totals.unpricedCalls)}
                </td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className={review.stat}>
      <span>{label}</span>
      <strong data-testid={testId}>{value}</strong>
    </div>
  );
}

function Breakdown({
  title,
  groups,
  label,
  testId,
}: {
  title: string;
  groups: UsageGroup[];
  label: (key: string) => string;
  testId: string;
}) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} data-testid={testId}>
        <caption style={{ textAlign: 'left', fontWeight: 600 }}>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{title.replace(/^By /, '').replace(/^./, (c) => c.toUpperCase())}</th>
            <th scope="col" className={review.numeric}>
              Calls
            </th>
            <th scope="col" className={review.numeric}>
              Tokens
            </th>
            <th scope="col" className={review.numeric}>
              Cost
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.key}>
              <td>{label(g.key)}</td>
              <td className={review.numeric}>{formatTokens(g.calls)}</td>
              <td className={review.numeric}>{formatTokens(g.tokens)}</td>
              <td className={review.numeric}>{formatCost(g.costUsd, g.unpricedCalls)}</td>
            </tr>
          ))}
          {groups.length === 0 ? (
            <tr>
              <td colSpan={4}>None.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
