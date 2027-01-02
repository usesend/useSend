import { useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

// Keep the latest body until that exact edit is acknowledged. A flush joins
// any active request and drains newer edits in order before it resolves.
export function useDraftSave(
  save: (content: string) => Promise<unknown>,
  { flushOnUnmount = false } = {},
) {
  const pending = useRef<{ content: string } | null>(null);
  const running = useRef<Promise<boolean> | null>(null);
  const [status, setStatus] = useState<"saved" | "saving" | "failed">("saved");
  const debounce = useDebouncedCallback(() => void flush(), 1000);

  useEffect(
    () => () => {
      // Browser history and programmatic route changes can bypass link clicks.
      // Only flush queued, valid edits; never retry a failed save on discard.
      if (flushOnUnmount && debounce.isPending()) {
        void flush();
        return;
      }
      debounce.cancel();
      pending.current = null;
    },
    [debounce, flushOnUnmount],
  );

  async function drain() {
    let succeeded = true;
    while (pending.current) {
      debounce.cancel();
      const edit = pending.current;
      setStatus("saving");
      try {
        await save(edit.content);
      } catch {
        succeeded = false;
        if (pending.current === edit) {
          setStatus("failed");
          return false;
        }
        // Save the newer snapshot, but never proceed with a send after an error.
        continue;
      }
      if (pending.current === edit) pending.current = null;
    }
    setStatus("saved");
    return succeeded;
  }

  function flush() {
    debounce.cancel();
    if (!running.current) {
      running.current = drain().finally(() => {
        running.current = null;
      });
    }
    return running.current;
  }

  function queue(content: string) {
    pending.current = { content };
    setStatus("saving");
    debounce();
  }

  function cancelPending() {
    debounce.cancel();
    pending.current = null;
    if (!running.current) setStatus("saved");
  }

  return {
    queue,
    flush,
    cancelPending,
    status,
    isDirty: () => !!pending.current,
  };
}
