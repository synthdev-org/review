// A mutating action's explicit success/error confirmation, so the admin never
// has to guess whether their action took effect. Rendering and live-region
// roles live in InlineAlert.
import type { JSX } from "react";

import { InlineAlert } from "./InlineAlert";

export interface NoticeValue {
  kind: "success" | "error";
  message: string;
}

export function Notice({
  notice,
  onDismiss,
}: {
  notice: NoticeValue | null;
  onDismiss: () => void;
}): JSX.Element | null {
  if (notice === null) return null;
  return (
    <InlineAlert kind={notice.kind} onDismiss={onDismiss} testId="notice">
      {notice.message}
    </InlineAlert>
  );
}
