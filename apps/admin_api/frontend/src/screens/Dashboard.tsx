import type { JSX } from "react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import * as api from "../api/endpoints";
import type { AdminStatsView } from "../api/types";
import { EmptyState, ErrorState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];
const severityRank = (severity: string): number => {
  const i = SEVERITY_ORDER.indexOf(severity.toLowerCase());
  return i === -1 ? SEVERITY_ORDER.length : i;
};
const SEVERITY_INTENT: Record<string, string> = { critical: "danger", high: "danger", medium: "warning" };

const num = "text-right tabular-nums";
const windowText = (window: string): string => (window === "current" ? "right now" : `last ${window}`);
const percent = (part: number, whole: number): string =>
  whole === 0 ? "n/a" : `${Math.round((part / whole) * 100)}%`;

function isEmpty(stats: AdminStatsView): boolean {
  return (
    stats.queue_depth.depth === 0 &&
    stats.llm_token_usage.entries.length === 0 &&
    stats.findings_by_severity.entries.length === 0 &&
    stats.verification_funnel.judged === 0
  );
}

// Same grid and card slots as the loaded view, so nothing shifts when data arrives.
function DashboardSkeleton(): JSX.Element {
  const bar = "bg-raised inset-ring-border h-4 rounded-sm inset-ring";
  return (
    <div role="status" aria-live="polite" data-testid="dashboard-skeleton">
      <span className="sr-only">Loading pipeline stats…</span>
      <div aria-hidden="true" className="grid animate-pulse grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-4">
        <div className="ds-card h-36 p-4"><div className={`${bar} w-1/2`} /></div>
        <div className="ds-card h-36 p-4"><div className={`${bar} w-1/2`} /></div>
        <div className="col-span-full ds-card h-40 p-4"><div className={`${bar} w-1/4`} /></div>
        <div className="col-span-full ds-card h-40 p-4"><div className={`${bar} w-1/4`} /></div>
      </div>
    </div>
  );
}

function Emptiness({ what }: { what: string }): JSX.Element {
  return (
    <EmptyState
      title={`No ${what} recorded yet.`}
      description="Appears after the first review runs."
      action={<Link to="/config/organizations">Connect a repository</Link>}
    />
  );
}

// US-A17 — read-only, Viewer parity.
export function DashboardScreen(): JSX.Element {
  const statsFetch = useCallback(() => api.getStats(), []);
  const stats = useAsyncData(statsFetch);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const loaded = stats.state.status === "success";
  const data = stats.state.status === "success" ? stats.state.data : null;
  useEffect(() => {
    if (data) setUpdatedAt(new Date());
  }, [data]);

  return (
    <div>
      <h1>Dashboard</h1>
      <p className="text-muted">Is review healthy, and does anything need you? Figures come from the metrics backend.</p>

      <section aria-labelledby="stats-heading">
        <h2 id="stats-heading">Pipeline stats</h2>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <button className="ds-button" data-intent="secondary" type="button" onClick={stats.reload} disabled={stats.isRefreshing}>
            {stats.isRefreshing ? "Refreshing…" : "Refresh"}
          </button>
          {loaded && updatedAt && (
            <span className="text-muted">Last updated {updatedAt.toLocaleTimeString()}</span>
          )}
        </div>
        {stats.state.status === "loading" && <DashboardSkeleton />}
        {stats.state.status === "error" && (
          <ErrorState
            title="Pipeline stats unavailable"
            message={stats.state.message}
            hint={
              <>
                Check the metrics URL in <Link to="/config/platform">Platform settings</Link>, then retry.
              </>
            }
            onRetry={stats.reload}
          />
        )}
        {data && isEmpty(data) && (
          <div className="ds-card mb-4 p-4" data-testid="first-run">
            <h3>Nothing has run yet</h3>
            <p className="text-muted">
              Pipeline stats appear after the first review runs. Connect a repository to get started.
            </p>
            <p><Link to="/config/organizations">Connect a repository</Link></p>
          </div>
        )}
        {data && !isEmpty(data) && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-4">
            <div className="ds-card p-4">
              <h3>Queue depth ({windowText(data.queue_depth.window)})</h3>
              <p className="my-1 text-2xl font-bold tabular-nums">{data.queue_depth.depth.toLocaleString()}</p>
              <p className="text-muted">Reviews waiting for a worker.</p>
            </div>
            <div className="ds-card p-4">
              <h3>Verification funnel ({windowText(data.verification_funnel.window)})</h3>
              <dl>
                <dt>Judged</dt>
                <dd className="tabular-nums">{data.verification_funnel.judged.toLocaleString()}</dd>
                <dd className="text-muted">Findings the verification step checked.</dd>
                <dt>Rejected</dt>
                <dd className="tabular-nums">
                  {data.verification_funnel.rejected.toLocaleString()} (
                  {percent(data.verification_funnel.rejected, data.verification_funnel.judged)} of judged)
                </dd>
                <dd className="text-muted">Findings dropped as unsupported.</dd>
                <dt>Unmatched</dt>
                <dd className="tabular-nums">{data.verification_funnel.unmatched.toLocaleString()}</dd>
                <dd className="text-muted">Findings with no verdict, rejected to be safe.</dd>
              </dl>
            </div>
            <div className="col-span-full ds-card p-4">
              <h3>LLM token usage ({windowText(data.llm_token_usage.window)})</h3>
              {data.llm_token_usage.entries.length === 0 ? (
                <Emptiness what="LLM token usage" />
              ) : (
                <table>
                  <caption className="sr-only">LLM token usage by stage, model, and type</caption>
                  <thead>
                    <tr>
                      <th scope="col">Stage</th>
                      <th scope="col">Model</th>
                      <th scope="col">Token type</th>
                      <th scope="col" className={num}>Tokens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.llm_token_usage.entries.map((entry) => (
                      <tr key={`${entry.stage}-${entry.model}-${entry.token_type}`}>
                        <td data-label="Stage">{entry.stage}</td>
                        <td data-label="Model">{entry.model}</td>
                        <td data-label="Token type">{entry.token_type}</td>
                        <td data-label="Tokens" className={num}>{entry.tokens.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="col-span-full ds-card p-4">
              <h3>Findings by severity ({windowText(data.findings_by_severity.window)})</h3>
              {data.findings_by_severity.entries.length === 0 ? (
                <Emptiness what="findings" />
              ) : (
                <table>
                  <caption className="sr-only">Findings grouped by severity and source</caption>
                  <thead>
                    <tr>
                      <th scope="col">Severity</th>
                      <th scope="col">Source</th>
                      <th scope="col" className={num}>Count</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.findings_by_severity.entries]
                      .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
                      .map((entry) => (
                        <tr key={`${entry.severity}-${entry.source}`}>
                          <td data-label="Severity">
                            <span className="ds-badge" data-intent={SEVERITY_INTENT[entry.severity.toLowerCase()] ?? "neutral"}>
                              {entry.severity}
                            </span>
                          </td>
                          <td data-label="Source">{entry.source}</td>
                          <td data-label="Count" className={num}>{entry.count.toLocaleString()}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
