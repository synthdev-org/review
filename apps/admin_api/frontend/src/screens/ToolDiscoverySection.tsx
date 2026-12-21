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

export function ToolDiscoverySection({
  discovery,
  selected,
  disabled,
  onChoose,
}: {
  discovery: ToolDiscovery;
  selected: string;
  disabled: boolean;
  onChoose: (choice: ToolChoice) => void;
}): JSX.Element {
  const [confirming, setConfirming] = useState<string | null>(null);
  useEffect(() => setConfirming(null), [discovery]); // a re-test starts without a pending confirm
  const isContract = discovery.tools.some((t) => t.name === "product_knowledge_contract");
  const suggestion = discovery.suggestion;
  const suggested = suggestion ? discovery.tools.find((t) => t.name === suggestion.search_tool) : undefined;

  function choose(tool: DiscoveredTool): void {
    if (tool.write_risk && confirming !== tool.name) {
      setConfirming(tool.name);
      return;
    }
    setConfirming(null);
    onChoose(choiceFor(tool));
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
              data-intent="primary"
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
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Tool list">
          <table className="w-full min-w-[40rem] table-fixed text-left">
            <thead>
              <tr>
                <th scope="col" className="w-[38%]">Tool</th>
                <th scope="col" className="w-16">Score</th>
                <th scope="col" className="w-36">Flags</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {discovery.tools.map((tool, i) => (
                <tr key={`${i}-${tool.name}`}>
                  <td>
                    <details>
                      <summary className="cursor-pointer break-words">
                        {tool.name}
                        {selected === tool.name && <span className="ds-badge ml-2" data-intent="success">Selected</span>}
                      </summary>
                      {tool.description && <p>{tool.description}</p>}
                      <h5 className="mt-2 font-semibold">Arguments</h5>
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
                        <h5 className="mt-2 font-semibold">Why it scored this</h5>
                        <ul className="list-disc pl-5">
                          {tool.reasons.map((r) => (
                            <li key={r}>{DISCOVERY_REASON_COPY[r] ?? r}</li>
                          ))}
                        </ul>
                        </>
                      )}
                    </details>
                  </td>
                  <td>{tool.score}</td>
                  <td>
                    {tool.write_risk && (
                      <span className="ds-badge" data-intent="warning">
                        <span aria-hidden="true">&#9888; </span>Might change data
                      </span>
                    )}
                  </td>
                  <td>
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
                    {!tool.selectable && <p className="text-muted">Name not allowed in a mapping.</p>}
                    {confirming === tool.name && <p role="alert" className="break-words whitespace-normal">{WRITE_RISK_COPY}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  return (
    <section className="flex flex-col gap-2" aria-labelledby="pk-tools-heading">
      <h4 id="pk-tools-heading">Tools on this server</h4>
      {body}
    </section>
  );
}
