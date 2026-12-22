import type { JSX } from "react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import * as api from "../api/endpoints";
import type { AdminStatsView } from "../api/types";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState, ErrorState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];
const severityRank = (severity: string): number => {
  const i = SEVERITY_ORDER.indexOf(severity.toLowerCase());
  return i === -1 ? SEVERITY_ORDER.length : i;
};
const SEVERITY_INTENT: Record<string, "danger" | "warning" | "info" | "neutral"> = {
  critical: "danger",
  high: "danger",
  medium: "warning",
  low: "info",
};
// Client-side heuristics: the backend sends no thresholds. Tune here.
const QUEUE_WARN = 50;
const REJECT_WARN_PERCENT = 50;

interface Concern {
  text: string;
  to?: string;
  linkText?: string;
}

function concernsOf(stats: AdminStatsView): Concern[] {
  const out: Concern[] = [];
  const { queue_depth: q, verification_funnel: f } = stats;
  if (q.depth >= QUEUE_WARN) out.push({ text: `${q.depth.toLocaleString()} reviews are waiting for a worker.` });
  if (f.judged > 0 && (f.rejected / f.judged) * 100 >= REJECT_WARN_PERCENT)
    out.push({ text: `${percent(f.rejected, f.judged)} of judged findings were rejected.`, to: "/architecture-rules", linkText: "Check architecture rules" });
  if (f.unmatched > 0)
    out.push({ text: `${f.unmatched.toLocaleString()} findings had no verdict.`, to: "/memory", linkText: "Open the memory queue" });
  const urgent = stats.findings_by_severity.entries
    .filter((e) => e.severity.toLowerCase() === "critical")
    .reduce((sum, e) => sum + e.count, 0);
  if (urgent > 0) out.push({ text: `${urgent.toLocaleString()} critical findings in the last window.` });
  return out;
}

function HealthSummary({ stats }: { stats: AdminStatsView }): JSX.Element {
  const concerns = concernsOf(stats);
  return (
    <div className="ds-card mb-4 p-4" data-testid="health-summary">
      <h3 className="mt-0">
        Review health <StatusBadge intent={concerns.length === 0 ? "success" : "warning"}>{concerns.length === 0 ? "Healthy" : "Needs attention"}</StatusBadge>
      </h3>
      {concerns.length === 0 ? (
        <p className="text-muted">Nothing needs you right now.</p>
      ) : (
        <ul>
          {concerns.map((c) => (
            <li key={c.text}>
              {c.text} {c.to && <Link to={c.to}>{c.linkText}</Link>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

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
  return <EmptyState level={4} title={`No ${what} recorded yet.`} description="Appears after the first review runs." />;
}

const sum = (rows: number[]): number => rows.reduce((a, b) => a + b, 0);

// US-A17 — read-only, Viewer parity.
export function DashboardScreen(): JSX.Element {
  const statsFetch = useCallback(() => api.getStats(), []);
  const stats = useAsyncData(statsFetch);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [announce, setAnnounce] = useState("");
  const loaded = stats.state.status === "success";
  const data = stats.state.status === "success" ? stats.state.data : null;
  useEffect(() => {
    if (data) {
      setUpdatedAt(new Date());
      setAnnounce("Stats updated.");
    }
  }, [data]);

  return (
    <div>
      <h1>Dashboard</h1>
      <p className="text-muted">Is review healthy, and does anything need you? Figures come from the metrics backend.</p>

      <section aria-labelledby="stats-heading">
        <h2 id="stats-heading">Pipeline stats</h2>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <button
            className="ds-button"
            data-intent="secondary"
            type="button"
            onClick={() => { if (!stats.isRefreshing) { setAnnounce("Refreshing stats…"); stats.reload(); } }}
            aria-disabled={stats.isRefreshing}
          >
            {stats.isRefreshing ? "Refreshing…" : "Refresh"}
          </button>
          {loaded && updatedAt && (
            <span className="text-muted">
              Last updated{" "}
              <time dateTime={updatedAt.toISOString()}>
                {updatedAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" })}
              </time>
            </span>
          )}
          <span role="status" className="sr-only">{announce}</span>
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
          <div data-testid="first-run">
            <EmptyState
              title="Nothing has run yet"
              description="Pipeline stats appear after the first review runs. Install the GitHub App on an organization to get started."
              action={<Link to="/config/organizations">View organizations</Link>}
            />
          </div>
        )}
        {data && !isEmpty(data) && (
          <>
          <HealthSummary stats={data} />
          <div className="grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-4">
            <div className="ds-card p-4">
              <h3>Queue depth ({windowText(data.queue_depth.window)})</h3>
              <p className="my-1 text-2xl font-bold tabular-nums">{data.queue_depth.depth.toLocaleString()}</p>
              <p className="text-muted">Reviews waiting for a worker.</p>
            </div>
            <div className="ds-card p-4">
              <h3>Verification funnel ({windowText(data.verification_funnel.window)})</h3>
              <dl>
                <div>
                  <dt>Judged</dt>
                  <dd className="tabular-nums">{data.verification_funnel.judged.toLocaleString()}</dd>
                  <dd className="text-muted">Findings the verification step checked.</dd>
                </div>
                <div>
                  <dt>Rejected</dt>
                  <dd className="tabular-nums">
                    {data.verification_funnel.rejected.toLocaleString()} (
                    {percent(data.verification_funnel.rejected, data.verification_funnel.judged)} of judged)
                  </dd>
                  <dd className="text-muted">Findings dropped as unsupported.</dd>
                </div>
                <div>
                  <dt>Unmatched</dt>
                  <dd className="tabular-nums">{data.verification_funnel.unmatched.toLocaleString()}</dd>
                  <dd className="text-muted">Findings with no verdict, rejected to be safe.</dd>
                </div>
              </dl>
            </div>
            <div className="col-span-full ds-card p-4">
              <h3>LLM token usage ({windowText(data.llm_token_usage.window)})</h3>
              {data.llm_token_usage.entries.length === 0 ? (
                <Emptiness what="LLM token usage" />
              ) : (
                <div className="ds-table-wrap"><table>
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
                  <tfoot>
                    <tr>
                      <th scope="row" colSpan={3}>Total</th>
                      <td data-label="Total" className={num}>{sum(data.llm_token_usage.entries.map((e) => e.tokens)).toLocaleString()}</td>
                    </tr>
                  </tfoot>
                </table></div>
              )}
            </div>
            <div className="col-span-full ds-card p-4">
              <h3>Findings by severity ({windowText(data.findings_by_severity.window)})</h3>
              {data.findings_by_severity.entries.length === 0 ? (
                <Emptiness what="findings" />
              ) : (
                <div className="ds-table-wrap"><table>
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
                            <StatusBadge intent={SEVERITY_INTENT[entry.severity.toLowerCase()] ?? "neutral"}>{entry.severity}</StatusBadge>
                          </td>
                          <td data-label="Source">{entry.source}</td>
                          <td data-label="Count" className={num}>{entry.count.toLocaleString()}</td>
                        </tr>
                      ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" colSpan={2}>Total</th>
                      <td data-label="Total" className={num}>{sum(data.findings_by_severity.entries.map((e) => e.count)).toLocaleString()}</td>
                    </tr>
                  </tfoot>
                </table></div>
              )}
            </div>
          </div>
          </>
        )}
      </section>
    </div>
  );
}
