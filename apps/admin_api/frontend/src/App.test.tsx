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
