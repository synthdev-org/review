// Native <dialog> confirmation. Mount it only while a decision is pending:
//   {pending && <ConfirmDialog title=… body=… confirmLabel="Delete" danger onConfirm=… onCancel=… />}
// Escape and Cancel call onCancel; focus returns to the opener on unmount.
// Cancel is focused first so a stray Enter never confirms a destructive action.
import type { JSX, ReactNode } from "react";
import { useEffect, useRef } from "react";

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = "Cancel",
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      // jsdom has no showModal; the attribute is enough there.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    cancelRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);

  return (
    <dialog
      ref={ref}
      className="ds-dialog"
      aria-labelledby="confirm-dialog-title"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}
    >
      <h2 id="confirm-dialog-title" className="mt-0">{title}</h2>
      <div className="mb-4">{body}</div>
      <div className="flex flex-wrap justify-end gap-2">
        <button ref={cancelRef} type="button" className="ds-button" data-intent="secondary" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className="ds-button"
          data-intent={danger ? "danger-solid" : "primary"}
          aria-disabled={busy}
          onClick={() => { if (!busy) onConfirm(); }}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
