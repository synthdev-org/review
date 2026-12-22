// Warns before edits are lost. The app uses <BrowserRouter> (not a data
// router), which has no useBlocker, so in-app links are intercepted in the
// capture phase. shortcut: browser Back/Forward is not guarded; switch main.tsx
// to createBrowserRouter and use useBlocker for that.
import { useEffect } from "react";

const MESSAGE = "You have unsaved changes. Leave without saving?";

export function useUnsavedChangesGuard(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (e: BeforeUnloadEvent): void => { e.preventDefault(); };
    const onClick = (e: MouseEvent): void => {
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!link || e.defaultPrevented || e.button !== 0 || link.getAttribute("target") === "_blank") return;
      if (link.getAttribute("href")?.startsWith("#")) return;
      if (!window.confirm(MESSAGE)) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}
