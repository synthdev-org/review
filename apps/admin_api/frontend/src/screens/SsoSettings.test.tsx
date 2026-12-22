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
    expect(screen.queryByLabelText(/client secret/i, { selector: "input" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/allowed email domain/i)).toHaveAccessibleDescription(/invited people only/i);
    expect(screen.getByLabelText(/^redirect uri$/i)).toHaveValue(configured.redirect_uri);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("empty state: explains SSO is not set up and requires a secret", async () => {
    getSsoConfig.mockResolvedValue(empty);
    renderScreen();
    expect(await screen.findByText(/sso is not set up/i)).toBeInTheDocument();
    const secret = screen.getByLabelText(/client secret/i, { selector: "input" });
    expect(secret).toHaveAttribute("type", "password");
    expect(secret).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByRole("button", { name: /test connection/i })).toBeDisabled();
  });

  it("key missing: shows the operator notice and a read-only form", async () => {
    getSsoConfig.mockResolvedValue({ ...empty, key_available: false });
    renderScreen();
    expect(await screen.findByText(/no encryption key/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/issuer url/i)).toHaveAttribute("readonly");
    expect(screen.getByText(/read-only until then/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^save connection$/i })).toBeDisabled();
  });

  it("saves without sending the stored secret, then shows success", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue({ ...configured, scopes: "openid email" });
    renderScreen();
    fireEvent.change(await screen.findByLabelText(/^scopes/i), { target: { value: "openid email" } });
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
    expect(await screen.findByText(/connection settings saved/i)).toBeInTheDocument();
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
    fireEvent.change(screen.getByLabelText(/client secret/i, { selector: "input" }), { target: { value: "new-secret" } });
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
    await waitFor(() => expect(saveSsoConfig).toHaveBeenCalled());
    expect(saveSsoConfig.mock.calls[0]?.[0]).toMatchObject({ client_secret: "new-secret" });
  });

  it("warns before saving a changed issuer and saves only after confirming", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue(configured);
    renderScreen();
    fireEvent.change(await screen.findByLabelText(/issuer url/i), { target: { value: "https://other.example.com/" } });
    // The saved secret is never reused for another issuer: the field appears and must be filled.
    fireEvent.change(screen.getByLabelText(/client secret/i, { selector: "input" }), { target: { value: "again" } });
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
    expect(screen.getByRole("dialog", { name: /change the issuer/i })).toHaveTextContent(/linked again/i);
    expect(screen.getByRole("button", { name: /keep editing/i })).toHaveFocus();
    expect(saveSsoConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /save anyway/i }));
    await waitFor(() => expect(saveSsoConfig).toHaveBeenCalledTimes(1));
  });

  it("attaches a server field error to the field and focuses it", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockRejectedValue(new ApiError(422, "allowed_email_domain: public mail providers are not allowed"));
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^save connection$/i }));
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
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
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
    fireEvent.click(await screen.findByRole("button", { name: /^save connection$/i }));
    expect(await screen.findByRole("button", { name: /saving…/i })).toBeDisabled();
    resolve(configured);
    expect(await screen.findByText(/connection settings saved/i)).toBeInTheDocument();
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
    fireEvent.click(await screen.findByRole("button", { name: /^save connection$/i }));
    await waitFor(() => expect(handleSessionExpired).toHaveBeenCalled());
  });

  it("shows an error state with retry when the config cannot load", async () => {
    getSsoConfig.mockRejectedValueOnce(new ApiError(500, "boom"));
    renderScreen();
    expect(await screen.findByText(/boom/)).toBeInTheDocument();
  });

  it("splits the page into labelled sections, each with its own action", async () => {
    getSsoConfig.mockResolvedValue(configured);
    renderScreen();
    await screen.findByLabelText(/issuer url/i);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Register the redirect URI", "Connection", "Test", "Enable"]);
    expect(screen.getByText(/does not check the client id, the client secret or the redirect uri/i)).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Client secret" })).toBeInTheDocument();
  });

  it("copy failure is reported", async () => {
    getSsoConfig.mockResolvedValue(configured);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn().mockRejectedValue(new Error("no")) }, configurable: true });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^copy$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not copy/i);
  });

  it("clears Copied after a moment", async () => {
    getSsoConfig.mockResolvedValue(configured);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^copy$/i }));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Copied")).toBeNull(), { timeout: 3000 });
  });

  it("will not let a new issuer be enabled before a test passes, then confirms with break-glass copy", async () => {
    getSsoConfig.mockResolvedValue({ ...configured, enabled: false });
    saveSsoConfig.mockResolvedValue(configured);
    testSsoConnection.mockResolvedValue({ ok: true, step: null, reason: null, message: "Fine." });
    renderScreen();
    const enable = await screen.findByRole("button", { name: "Enable single sign-on" });
    expect(enable).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Last test: not run")).toBeInTheDocument();
    expect(enable).toHaveAccessibleDescription(/run a passing test/i);
    fireEvent.click(enable);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /test connection/i }));
    expect(await screen.findByText("Last test: passed")).toBeInTheDocument();
    expect(enable).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(enable);
    expect(screen.getByRole("dialog", { name: /enable single sign-on/i })).toHaveTextContent(/local admin can sign in with a password/i);
    expect(saveSsoConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enable" }));
    await waitFor(() => expect(saveSsoConfig).toHaveBeenCalledWith({
      issuer: "https://idp.example.com/", client_id: "abc", scopes: "openid email profile",
      allowed_email_domain: "example.com", enabled: true,
    }));
    expect(await screen.findByText(/single sign-on is enabled/i)).toBeInTheDocument();
  });

  it("blocks enabling after a failed test and while connection edits are unsaved", async () => {
    getSsoConfig.mockResolvedValue({ ...configured, enabled: false });
    testSsoConnection.mockResolvedValue({ ok: false, step: "discovery", reason: "unreachable", message: "No answer." });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /test connection/i }));
    expect(await screen.findByText("Last test: failed")).toBeInTheDocument();
    const enable = screen.getByRole("button", { name: "Enable single sign-on" });
    expect(enable).toHaveAccessibleDescription(/last test failed/i);
    fireEvent.change(screen.getByLabelText(/^scopes/i), { target: { value: "openid" } });
    expect(enable).toHaveAccessibleDescription(/unsaved connection changes/i);
  });

  it("an enabled setup can be disabled after confirming, without a new test", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue({ ...configured, enabled: false });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Disable single sign-on" }));
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(saveSsoConfig.mock.calls[0]?.[0]).toMatchObject({ enabled: false }));
    expect(await screen.findByText(/single sign-on is disabled/i)).toBeInTheDocument();
  });

  it("saved clears on any edit", async () => {
    getSsoConfig.mockResolvedValue(configured);
    saveSsoConfig.mockResolvedValue(configured);
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^save connection$/i }));
    expect(await screen.findByText(/connection settings saved/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^scopes/i), { target: { value: "openid" } });
    expect(screen.queryByText(/connection settings saved/i)).toBeNull();
  });

  it("client secret can be shown, and the issuer field has url hints and blur validation", async () => {
    getSsoConfig.mockResolvedValue(empty);
    renderScreen();
    const issuer = await screen.findByLabelText(/issuer url/i);
    expect(issuer).toHaveAttribute("type", "url");
    expect(issuer).toHaveAttribute("inputmode", "url");
    expect(issuer).toHaveAttribute("autocapitalize", "none");
    expect(issuer).toHaveAttribute("spellcheck", "false");
    fireEvent.change(issuer, { target: { value: "http://idp.example.com" } });
    fireEvent.blur(issuer);
    expect(issuer).toHaveAttribute("aria-invalid", "true");
    expect(issuer).toHaveAccessibleDescription(/https/i);
    fireEvent.change(issuer, { target: { value: "https://idp.example.com" } });
    expect(issuer).not.toHaveAttribute("aria-invalid");
    const secret = screen.getByLabelText(/client secret/i, { selector: "input" });
    fireEvent.click(screen.getByRole("button", { name: /show client secret/i }));
    expect(secret).toHaveAttribute("type", "text");
  });

  it("does not save an http issuer", async () => {
    getSsoConfig.mockResolvedValue(configured);
    renderScreen();
    const issuer = await screen.findByLabelText(/issuer url/i);
    fireEvent.change(issuer, { target: { value: "http://idp.example.com" } });
    fireEvent.change(screen.getByLabelText(/client secret/i, { selector: "input" }), { target: { value: "s" } });
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
    expect(saveSsoConfig).not.toHaveBeenCalled();
    expect(issuer).toHaveAttribute("aria-invalid", "true");
  });

  it("Escape and Keep editing close the issuer confirmation without saving", async () => {
    getSsoConfig.mockResolvedValue(configured);
    renderScreen();
    const issuer = await screen.findByLabelText(/issuer url/i);
    fireEvent.change(issuer, { target: { value: "https://other.example.com/" } });
    fireEvent.change(screen.getByLabelText(/client secret/i, { selector: "input" }), { target: { value: "again" } });
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^save connection$/i }));
    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saveSsoConfig).not.toHaveBeenCalled();
  });
});
