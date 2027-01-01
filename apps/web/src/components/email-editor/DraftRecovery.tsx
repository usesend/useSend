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
