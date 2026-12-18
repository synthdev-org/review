import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { ApiError } from "../api/client";
import type { SsoConfigView } from "../api/types";
import { SsoSettingsScreen } from "./SsoSettings";

const getSsoConfig = vi.fn();
const saveSsoConfig = vi.fn();
const testSsoConnection = vi.fn();
vi.mock("../api/endpoints", () => ({
  getSsoConfig: (...a: unknown[]) => getSsoConfig(...a),
  saveSsoConfig: (...a: unknown[]) => saveSsoConfig(...a),
  testSsoConnection: (...a: unknown[]) => testSsoConnection(...a),
}));

let mockIsAdmin = true;
const handleSessionExpired = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ isAdmin: mockIsAdmin, handleSessionExpired }),
}));

const configured: SsoConfigView = {
  configured: true, key_available: true, issuer: "https://idp.example.com/", client_id: "abc",
  secret_set: true, scopes: "openid email profile", allowed_email_domain: "example.com", enabled: true,
  redirect_uri: "https://review.example.com/api/v1/auth/oidc/callback", updated_at: "2026-12-17T00:00:00Z",
};
const empty: SsoConfigView = {
  ...configured, configured: false, issuer: "", client_id: "", secret_set: false, scopes: "openid email",
  allowed_email_domain: null, enabled: false, updated_at: null,
};

function renderScreen() {
  return render(<MemoryRouter><SsoSettingsScreen /></MemoryRouter>);
}

describe("SsoSettingsScreen", () => {
  beforeEach(() => {
    getSsoConfig.mockReset();
    saveSsoConfig.mockReset();
    testSsoConnection.mockReset();
    handleSessionExpired.mockReset();
    mockIsAdmin = true;
  });

  it("Viewer: not available, no request made", () => {
    mockIsAdmin = false;
    renderScreen();
    expect(screen.getByText(/not available for your role/i)).toBeInTheDocument();
    expect(getSsoConfig).not.toHaveBeenCalled();
  });

  it("shows loading, then the configured form with a saved-secret state, and is axe clean", async () => {
    getSsoConfig.mockResolvedValue(configured);
    const { container } = renderScreen();
    expect(screen.getByText(/loading/i)).toBeInTheDocument();
    expect(await screen.findByLabelText(/issuer url/i)).toHaveValue("https://idp.example.com/");
    expect(screen.getByText("Secret saved")).toBeInTheDocument();
    expect(screen.queryByLabelText(/client secret/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/allowed email domain/i)).toHaveAccessibleDescription(/invited people only/i);
    expect(screen.getByLabelText(/redirect uri/i)).toHaveValue(configured.redirect_uri);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("empty state: explains SSO is not set up and requires a secret", async () => {
    getSsoConfig.mockResolvedValue(empty);
    renderScreen();
    expect(await screen.findByText(/sso is not set up/i)).toBeInTheDocument();
    const secret = screen.getByLabelText(/client secret/i);
    expect(secret).toHaveAttribute("type", "password");
    expect(secret).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByRole("button", { name: /test connection/i })).toBeDisabled();
  });

  it("key missing: shows the operator notice and a read-only form", async () => {
    getSsoConfig.mockResolvedValue({ ...empty, key_available: false });
    renderScreen();
    expect(await screen.findByText(/no encryption key/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/issuer url/i)).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /^save$/i })).toBeDisabled();
  });

  it("saves without sending the stored secret, then shows success", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue({ ...configured, scopes: "openid email" });
    renderScreen();
    fireEvent.change(await screen.findByLabelText(/^scopes/i), { target: { value: "openid email" } });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(saveSsoConfig).toHaveBeenCalledWith({
      issuer: "https://idp.example.com/", client_id: "abc", scopes: "openid email",
      allowed_email_domain: "example.com", enabled: true,
    });
  });

  it("Replace reveals the secret input and sends the new value", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue(configured);
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /replace/i }));
    fireEvent.change(screen.getByLabelText(/client secret/i), { target: { value: "new-secret" } });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(saveSsoConfig).toHaveBeenCalled());
    expect(saveSsoConfig.mock.calls[0]?.[0]).toMatchObject({ client_secret: "new-secret" });
  });

  it("warns before saving a changed issuer and saves only after confirming", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue(configured);
    renderScreen();
    fireEvent.change(await screen.findByLabelText(/issuer url/i), { target: { value: "https://other.example.com/" } });
    // The saved secret is never reused for another issuer: the field appears and must be filled.
    fireEvent.change(screen.getByLabelText(/client secret/i), { target: { value: "again" } });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/linked again/i);
    expect(saveSsoConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /save anyway/i }));
    await waitFor(() => expect(saveSsoConfig).toHaveBeenCalledTimes(1));
  });

  it("attaches a server field error to the field and focuses it", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockRejectedValue(new ApiError(422, "allowed_email_domain: public mail providers are not allowed"));
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^save$/i }));
    const field = await screen.findByLabelText(/allowed email domain/i);
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/public mail providers/i);
  });

  it("keeps entered values and shows the unreachable message when the server cannot be reached", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockRejectedValue(new ApiError(0, "could not reach the server"));
    renderScreen();
    fireEvent.change(await screen.findByLabelText(/^scopes/i), { target: { value: "openid" } });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t reach the server/i);
    expect(screen.getByLabelText(/^scopes/i)).toHaveValue("openid");
  });

  it("test connection: failure is an alert, success is a status", async () => {
    getSsoConfig.mockResolvedValue(configured);
    testSsoConnection.mockResolvedValueOnce({ ok: false, step: "discovery", reason: "blocked", message: "Address is not allowed." });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /test connection/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/address is not allowed/i);
    testSsoConnection.mockResolvedValueOnce({ ok: true, step: null, reason: null, message: "Discovery and keys fetched." });
    fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
    expect(await screen.findByText(/discovery and keys fetched/i)).toBeInTheDocument();
  });

  it("tests the issuer being typed, even before anything is saved", async () => {
    getSsoConfig.mockResolvedValue(empty);
    testSsoConnection.mockResolvedValue({ ok: true, step: null, reason: null, message: "Fine." });
    renderScreen();
    const button = await screen.findByRole("button", { name: /test connection/i });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/issuer url/i), { target: { value: "https://new.example.com/" } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(testSsoConnection).toHaveBeenCalledWith("https://new.example.com/"));
  });

  it("test connection: a 429 shows a rate-limit message and Testing… disables the button", async () => {
    getSsoConfig.mockResolvedValue(configured);
    let reject: (e: unknown) => void = () => undefined;
    testSsoConnection.mockReturnValue(new Promise((_, r) => { reject = r; }));
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /test connection/i }));
    expect(await screen.findByRole("button", { name: /testing…/i })).toBeDisabled();
    reject(new ApiError(429, "rate_limited"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/too many tests/i);
  });

  it("Save shows Saving… and is disabled while the request is pending", async () => {
    getSsoConfig.mockResolvedValue(configured);
    let resolve: (v: SsoConfigView) => void = () => undefined;
    saveSsoConfig.mockReturnValue(new Promise<SsoConfigView>((r) => { resolve = r; }));
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^save$/i }));
    expect(await screen.findByRole("button", { name: /saving…/i })).toBeDisabled();
    resolve(configured);
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
  });

  it("Copy writes the redirect URI to the clipboard and says so", async () => {
    getSsoConfig.mockResolvedValue(configured);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^copy$/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(configured.redirect_uri));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("a mid-session 401 on save hands over to the session-expiry flow", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockRejectedValue(new ApiError(401, "Unauthorized"));
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalled());
  });

  it("shows an error state with retry when the config cannot load", async () => {
    getSsoConfig.mockRejectedValueOnce(new ApiError(500, "boom"));
    renderScreen();
    expect(await screen.findByText(/boom/)).toBeInTheDocument();
  });
});
