import { describe, expect, it } from "vitest";

import { ApiError } from "./client";
import { describeError, UNREACHABLE } from "./errorText";

describe("describeError", () => {
  it("says the server is unreachable for status 0", () => {
    expect(describeError(new ApiError(0, "network"), "x")).toBe(UNREACHABLE);
  });
  it("uses the API detail", () => {
    expect(describeError(new ApiError(409, "Name taken"), "x")).toBe("Name taken");
  });
  it("falls back for an empty detail or a non-API error", () => {
    expect(describeError(new ApiError(500, "  "), "fb")).toBe("fb");
    expect(describeError(new Error("boom"), "fb")).toBe("fb");
    expect(describeError(null, "fb")).toBe("fb");
  });
});
