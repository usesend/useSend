import { Button } from "@usesend/ui/src/button";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

export function TextEditorPanel({
  initialText,
  onSetInitialText,
}: {
  initialText?: string | null;
  onSetInitialText: (text: string | null) => void;
}) {
  const [text, setText] = useState(initialText ?? "");
  const [decorative, setDecorative] = useState(initialText === "");
  return (
    <form
      className="space-y-2 text-sm text-black"
      onSubmit={(event) => {
        event.preventDefault();
        onSetInitialText(decorative ? "" : text || null);
      }}
    >
      <div className="flex items-center gap-2">
        <input
          aria-label="Alt text"
          className="flex-1 bg-transparent p-2"
          placeholder="Describe the image"
          disabled={decorative}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button
          type="submit"
          aria-label="Save alt text"
          variant="silent"
          size="sm"
        >
          <CheckIcon className="h-4 w-4" />
        </Button>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={decorative}
          onChange={(event) => setDecorative(event.target.checked)}
        />
        Decorative image
      </label>
    </form>
  );
}
