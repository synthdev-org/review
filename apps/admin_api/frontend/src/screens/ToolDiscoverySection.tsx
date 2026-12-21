import type { JSX } from "react";
import { useState, useEffect } from "react";

import type { DiscoveredTool, ToolDiscovery } from "../api/types";
import { DISCOVERY_REASON_COPY, WRITE_RISK_COPY } from "./productKnowledgeCopy";

// Tool names, descriptions and params are untrusted provider text: they are only
// ever rendered as React text nodes here, and picking one only fills unsaved form fields.

export interface ToolChoice {
  search_tool: string;
  query_arg: string;
  top_k_arg: string;
}

export function choiceFor(tool: DiscoveredTool): ToolChoice {
  // The server picked these from the tool's schema; empty means "none found, type your own".
  return { search_tool: tool.name, query_arg: tool.query_arg ?? "", top_k_arg: tool.top_k_arg ?? "" };
}

const TOP_COUNT = 5;

export function ToolDiscoverySection({
  discovery,
  selected,
  disabled,
  onChoose,
  idPrefix,
  headingLevel = 3,
}: {
  discovery: ToolDiscovery;
  selected: string;
  disabled: boolean;
  onChoose: (choice: ToolChoice) => void;
  /** Scopes the heading id: several panels can share one page. */
  idPrefix: string;
  headingLevel?: 2 | 3 | 4 | 5;
}): JSX.Element {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => setConfirming(null), [discovery]); // a re-test starts without a pending confirm
  const Heading = `h${headingLevel}` as const;
  const headingId = `${idPrefix}-tools-heading`;
  const isContract = discovery.tools.some((t) => t.name === "product_knowledge_contract");
  const suggestion = discovery.suggestion;
  const suggested = suggestion ? discovery.tools.find((t) => t.name === suggestion.search_tool) : undefined;
  const needle = filter.trim().toLowerCase();
  const ranked = [...discovery.tools].sort((a, b) => b.score - a.score);
  const filtered = needle
    ? ranked.filter((t) => `${t.name} ${t.description ?? ""}`.toLowerCase().includes(needle))
    : null;
  const top = filtered ?? ranked.slice(0, TOP_COUNT);
  const rest = filtered ? [] : ranked.slice(TOP_COUNT);

  function choose(tool: DiscoveredTool): void {
    if (tool.write_risk && confirming !== tool.name) {
      setConfirming(tool.name);
      return;
    }
    setConfirming(null);
    onChoose(choiceFor(tool));
  }

  function table(tools: DiscoveredTool[]): JSX.Element {
    return (
      <table className="w-full table-fixed text-left">
        <thead>
          <tr>
            <th scope="col" className="w-[45%]">Tool</th>
            <th scope="col" className="w-36">Flags</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {tools.map((tool, i) => (
            <tr key={`${i}-${tool.name}`}>
              <td data-label="Tool">
                <details>
                  <summary className="min-h-11 cursor-pointer break-words">
                    {tool.name}
                    {selected === tool.name && <span className="ds-badge ml-2" data-intent="success">Selected</span>}
                  </summary>
                  <div className="flex flex-col gap-2">
                    {tool.description && <p>{tool.description}</p>}
                    <p className="font-semibold">Arguments</p>
                    <ul className="list-disc pl-5">
                      {tool.params.map((p, j) => (
                        <li key={`${j}-${p.name}`}>
                          {p.name} ({p.type}
                          {p.required ? ", required" : ""}){p.description ? `: ${p.description}` : ""}
                        </li>
                      ))}
                    </ul>
                    {tool.params_truncated && <p className="text-muted">More parameters not shown.</p>}
                    {tool.reasons.length > 0 && (
                      <>
                        <p className="font-semibold">Why it scored this</p>
                        <ul className="list-disc pl-5">
                          {tool.reasons.map((r) => (
                            <li key={r}>{DISCOVERY_REASON_COPY[r] ?? r}</li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                </details>
              </td>
              <td data-label="Flags">
                <span className="flex flex-wrap gap-1">
                  {suggested?.name === tool.name && (
                    <span className="ds-badge" data-intent="success">Best match</span>
                  )}
                  {tool.write_risk && (
                    <span className="ds-badge" data-intent="warning">
                      Might change data
                    </span>
                  )}
                </span>
              </td>
              <td data-label="Action">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="ds-button"
                      data-intent="secondary"
                      aria-label={
                        confirming === tool.name
                          ? `Choose ${tool.name} anyway`
                          : `Use ${tool.name} as the search tool`
                      }
                      aria-current={selected === tool.name ? "true" : undefined}
                      disabled={disabled || !tool.selectable}
                      onClick={() => {
                        choose(tool);
                      }}
                    >
                      {confirming === tool.name ? "Choose anyway" : "Use as search tool"}
                    </button>
                    {confirming === tool.name && (
                      <button
                        type="button"
                        className="ds-button"
                        data-intent="secondary"
                        aria-label={`Cancel choosing ${tool.name}`}
                        onClick={() => {
                          setConfirming(null);
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                  {!tool.selectable && <p className="text-muted">Name not allowed in a mapping.</p>}
                  {confirming === tool.name && <p role="alert" className="break-words whitespace-normal">{WRITE_RISK_COPY}</p>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  let body: JSX.Element;
  if (discovery.status === "failed") {
    body = <p role="alert" className="font-semibold text-danger">The connection works but the tool list could not be read.</p>;
  } else if (discovery.status === "empty") {
    body = <p>The server lists no tools.</p>;
  } else {
    body = (
      <>
        <p>{discovery.total_tools} tools found</p>
        {discovery.truncated && (
          <p role="status">
            Only the first {discovery.tools.length} tools are shown ({discovery.total_tools} listed). If yours is missing, type its name in the search tool field.
          </p>
        )}
        {isContract ? (
          <p>This provider speaks the review contract; no mapping is needed.</p>
        ) : suggestion && suggested ? (
          <div>
            <button
              type="button"
              className="ds-button"
              data-intent="secondary"
              disabled={disabled}
              onClick={() => {
                choose(suggested);
              }}
            >
              Use suggestion: {suggestion.search_tool} ({suggestion.confidence})
            </button>
          </div>
        ) : discovery.tools.some((x) => x.name === selected) ? (
          <p className="text-muted">Current search tool: {selected}. Pick another from the list to change it.</p>
        ) : (
          <p className="text-muted">No single clear search tool. Pick one from the list.</p>
        )}
        {discovery.tools.length > TOP_COUNT && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${idPrefix}-tool-filter`}>Filter tools by name or description</label>
            <input
              id={`${idPrefix}-tool-filter`}
              className="ds-input"
              type="search"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
              }}
            />
          </div>
        )}
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Tool list">
          {top.length > 0 ? table(top) : <p className="text-muted">No tool matches this filter.</p>}
        </div>
        {rest.length > 0 && (
          <details>
            <summary className="min-h-11 cursor-pointer">Show {rest.length} more tools</summary>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="More tools">
              {table(rest)}
            </div>
          </details>
        )}
      </>
    );
  }

  return (
    <section className="flex flex-col gap-2" aria-labelledby={headingId}>
      <Heading id={headingId}>Tools on this server</Heading>
      {body}
    </section>
  );
}
