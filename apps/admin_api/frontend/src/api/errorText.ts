import { ApiError } from "./client";

export const UNREACHABLE = "Couldn’t reach the server. Check your connection and try again.";

/** User-facing text for a failed request: offline, the API's own detail, or the fallback. */
export function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return UNREACHABLE;
    if (error.detail.trim()) return error.detail;
  }
  return fallback;
}
