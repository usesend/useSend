import { useState, type ReactNode } from "react";

export function ImageRecovery({
  original,
  children,
}: {
  original?: string;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  if (!original) return children;
  return (
    <>
      <div
        role="alert"
        className="mx-auto mb-4 max-w-[700px] rounded-lg border p-4 text-sm"
      >
        <p className="mb-2">
          Some images are no longer available. Reinsert them on the blank lines.
          Saving your edits will replace the original draft.
        </p>
        <DraftDownload source={original} />
        {!editing && (
          <button
            type="button"
            className="ml-4 underline"
            onClick={() => setEditing(true)}
          >
            Edit without broken images
          </button>
        )}
      </div>
      {editing && children}
    </>
  );
}

export function DraftDownload({ source }: { source: string }) {
  return (
    <button
      type="button"
      className="underline"
      onClick={() => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob([source], { type: "application/json" }),
        );
        link.download = "email-draft.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }}
    >
      Download draft JSON
    </button>
  );
}

export function DraftRecovery({ source }: { source: string }) {
  return (
    <div
      role="alert"
      className="mx-auto max-w-[700px] rounded-lg border p-4 text-sm"
    >
      <p className="mb-2 font-medium">This draft couldn’t be opened safely.</p>
      <p className="mb-2">
        The original content is unchanged. Download a copy for recovery.
      </p>
      <DraftDownload source={source} />
    </div>
  );
}
