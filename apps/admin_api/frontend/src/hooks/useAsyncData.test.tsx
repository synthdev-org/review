import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useAsyncData } from "./useAsyncData";

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ handleSessionExpired: vi.fn() }) }));

describe("useAsyncData", () => {
  it("keeps the previous data while a reload is in flight", async () => {
    let resolveSecond: (v: string) => void = () => undefined;
    const fetcher = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("first")
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
    const { result } = renderHook(() => useAsyncData(fetcher, []));
    await waitFor(() => expect(result.current.state).toEqual({ status: "success", data: "first" }));

    act(() => result.current.reload());

    await waitFor(() => expect(result.current.isRefreshing).toBe(true));
    expect(result.current.state).toEqual({ status: "success", data: "first" });
    await act(async () => resolveSecond("second"));
    expect(result.current.state).toEqual({ status: "success", data: "second" });
    expect(result.current.isRefreshing).toBe(false);
  });

  it("shows loading again when the params change", async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce("a").mockReturnValueOnce(new Promise(() => {}));
    const { result, rerender } = renderHook(({ id }) => useAsyncData(fetcher, [id]), { initialProps: { id: 1 } });
    await waitFor(() => expect(result.current.state.status).toBe("success"));

    rerender({ id: 2 });

    await waitFor(() => expect(result.current.state.status).toBe("loading"));
    expect(result.current.isRefreshing).toBe(false);
  });

  it("surfaces an error after a failed reload", async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce("a").mockRejectedValueOnce(new Error("x"));
    const { result } = renderHook(() => useAsyncData(fetcher, []));
    await waitFor(() => expect(result.current.state.status).toBe("success"));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state.status).toBe("error"));
    expect(result.current.isRefreshing).toBe(false);
  });
});
