// Only a 401 on the session check means signed out; other failures show a retry state.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/client";
import * as endpoints from "../api/endpoints";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { AuthProvider } from "./AuthContext";

vi.mock("../api/endpoints", () => ({ getSession: vi.fn(), logout: vi.fn() }));

function renderApp() {
  return render(
    <MemoryRouter initialEntries={["/users"]}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<div>login page</div>} />
          <Route path="/users" element={<ProtectedRoute><div>users page</div></ProtectedRoute>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

describe("AuthProvider session check", () => {
  beforeEach(() => { vi.mocked(endpoints.getSession).mockReset(); });

  it("a 401 redirects to login", async () => {
    vi.mocked(endpoints.getSession).mockRejectedValue(new ApiError(401, "no session"));
    renderApp();
    expect(await screen.findByText("login page")).toBeInTheDocument();
  });

  it("a 500 shows a retry state, and retry recovers without signing in again", async () => {
    vi.mocked(endpoints.getSession).mockRejectedValueOnce(new ApiError(500, "boom"));
    renderApp();
    expect(await screen.findByText(/could not confirm your session/i)).toBeInTheDocument();
    expect(screen.queryByText("login page")).not.toBeInTheDocument();
    vi.mocked(endpoints.getSession).mockResolvedValue({ username: "a", role: "admin", must_change_password: false });
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(screen.getByText("users page")).toBeInTheDocument());
  });

  it("a network failure also shows the retry state", async () => {
    vi.mocked(endpoints.getSession).mockRejectedValue(new TypeError("Failed to fetch"));
    renderApp();
    expect(await screen.findByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
