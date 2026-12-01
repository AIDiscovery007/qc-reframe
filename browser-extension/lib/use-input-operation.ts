import { useEffect, useRef, useState } from "react";

/**
 * One input edit at a time for the shown context. `save` receives `current`, which fails once the user leaves the
 * context, and `adopted`, which the caller hands to the input module as its `onSaved`: a committed save moves the view
 * to the saved version, and that move belongs to this operation instead of retiring it.
 */
export function useInputOperation(contextKey: string, disabled: boolean, onAvailability: (available: boolean) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const pendingInput = useRef(false);
  const revision = useRef(0);
  const scope = useRef(contextKey);
  scope.current = contextKey;

  useEffect(() => {
    setPending(false); setError("");
    // Capture this context's availability callback; a later render may belong to another project.
    return () => { revision.current++; pendingInput.current = false; onAvailability(true); };
  }, [contextKey]);

  const run = async (save: (current: () => boolean, adopted: () => void) => void | Promise<void>, {
    onSaved, rethrow = false, availability = "operation",
  }: { onSaved?: () => void; rethrow?: boolean; availability?: "operation" | "app" } = {}) => {
    if (disabled || pendingInput.current) return false;
    const attempt = ++revision.current, context = contextKey;
    const current = () => attempt === revision.current && context === scope.current;
    let saved = false;
    // Runs inside the input module's commit, before the view re-renders for the version the save produced.
    const adopted = () => { if (saved || !current()) return; saved = true; onSaved?.(); };
    pendingInput.current = true;
    setPending(true); setError("");
    if (availability === "operation") onAvailability(false);
    try {
      await save(current, adopted);
      if (saved) return true;
      if (!current()) return false;
      saved = true;
      onSaved?.();
      return true;
    } catch (reason) {
      if (current()) setError((reason as Error).message);
      if (rethrow) throw reason;
      return false;
    } finally {
      // After an adopted save moved the view, the context change already released the lock and availability.
      if (current()) {
        pendingInput.current = false; setPending(false);
        if (availability === "operation") onAvailability(saved);
      }
    }
  };

  return { pending, error, setError, run };
}
