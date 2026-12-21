import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { App } from "./App";

vi.mock("./api/endpoints", () => ({
  getSession: vi.fn().mockReturnValue(new Promise(() => undefined)),
  getOidcConfig: vi.fn().mockResolvedValue({ enabled: false }),
}));

describe("App", () => {
  it("sets a distinct document title per route", () => {
    render(<MemoryRouter initialEntries={["/login"]}><App /></MemoryRouter>);
    expect(document.title).toBe("Sign in - review Admin");
  });
});

describe("App organization page titles", () => {
  it.each([
    ["/config/organizations/o1/teams", "Teams - review Admin"],
    ["/config/organizations/o1/repositories/r1", "Repositories - review Admin"],
    ["/config/organizations/o1/settings", "Organization settings - review Admin"],
  ])("titles %s", (path, title) => {
    render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    expect(document.title).toBe(title);
  });
});
