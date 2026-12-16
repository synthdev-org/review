import type { JSX } from "react";
import { useCallback } from "react";

import * as api from "../api/endpoints";
import { EmptyState, ErrorState, LoadingState } from "../components/StateViews";
import { useAsyncData } from "../hooks/useAsyncData";

// US-A17 — read-only, Viewer parity.
export function DashboardScreen(): JSX.Element {
  const statsFetch = useCallback(() => api.getStats(), []);
  const stats = useAsyncData(statsFetch);

  return (
    <div>
      <h1>Dashboard</h1>

      <section aria-labelledby="stats-heading">
        <h2 id="stats-heading">Pipeline stats</h2>
        {stats.state.status === "loading" && <LoadingState label="Loading pipeline stats…" />}
        {stats.state.status === "error" && (
          <ErrorState message={stats.state.message} onRetry={stats.reload} />
        )}
        {stats.state.status === "success" && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-4">
            <div className="ds-card p-4">
              <h3>Queue depth</h3>
              <p className="my-1 text-2xl font-bold">{stats.state.data.queue_depth.depth}</p>
              <p className="text-muted">{stats.state.data.queue_depth.window}</p>
            </div>
            <div className="ds-card p-4">
              <h3>Verification funnel</h3>
              <dl>
                <dt>Judged</dt>
                <dd>{stats.state.data.verification_funnel.judged}</dd>
                <dt>Rejected</dt>
                <dd>{stats.state.data.verification_funnel.rejected}</dd>
                <dt>Unmatched</dt>
                <dd>{stats.state.data.verification_funnel.unmatched}</dd>
              </dl>
            </div>
            <div className="col-span-full ds-card p-4">
              <h3>LLM token usage</h3>
              {stats.state.data.llm_token_usage.entries.length === 0 ? (
                <EmptyState title="No LLM token usage recorded yet." />
              ) : (
                <div className="relative overflow-x-auto" tabIndex={0}>
                  <table>
                    <caption className="sr-only">LLM token usage by stage, model, and type</caption>
                    <thead>
                      <tr>
                        <th scope="col">Stage</th>
                        <th scope="col">Model</th>
                        <th scope="col">Token type</th>
                        <th scope="col">Tokens</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.state.data.llm_token_usage.entries.map((entry) => (
                        <tr key={`${entry.stage}-${entry.model}-${entry.token_type}`}>
                          <td>{entry.stage}</td>
                          <td>{entry.model}</td>
                          <td>{entry.token_type}</td>
                          <td>{entry.tokens}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="col-span-full ds-card p-4">
              <h3>Findings by severity</h3>
              {stats.state.data.findings_by_severity.entries.length === 0 ? (
                <EmptyState title="No findings recorded yet." />
              ) : (
                <div className="relative overflow-x-auto" tabIndex={0}>
                  <table>
                    <caption className="sr-only">Findings grouped by severity and source</caption>
                    <thead>
                      <tr>
                        <th scope="col">Severity</th>
                        <th scope="col">Source</th>
                        <th scope="col">Count</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.state.data.findings_by_severity.entries.map((entry) => (
                        <tr key={`${entry.severity}-${entry.source}`}>
                          <td>{entry.severity}</td>
                          <td>{entry.source}</td>
                          <td>{entry.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
