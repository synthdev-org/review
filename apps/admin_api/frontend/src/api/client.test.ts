import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiRequest } from "./client";

afterEach(() => vi.unstubAllGlobals());

describe("apiRequest path guard", () => {
  it.each(["users", "//evil.example/x", "/a/../b", "/a/..?x=1", "/a\\b"])(
    "rejects %s without calling fetch",
    async (path) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      await expect(apiRequest(path)).rejects.toBeInstanceOf(ApiError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("sends an encoded path under /api/v1", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequest(`/users/${encodeURIComponent("a/b")}/deactivate`);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/users/a%2Fb/deactivate");
  });
});

describe("apiRequest Retry-After", () => {
  it("surfaces a 429's Retry-After seconds on the ApiError", async () => {
    const response = new Response(JSON.stringify({ detail: "too many" }), { status: 429, headers: { "Retry-After": "42" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    await expect(apiRequest("/auth/login")).rejects.toMatchObject({ status: 429, retryAfterSeconds: 42 });
  });

  it("leaves it unset without a usable header", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 429 })));
    await expect(apiRequest("/auth/login")).rejects.toMatchObject({ status: 429, retryAfterSeconds: undefined });
  });
});
