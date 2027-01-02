"use client";

import { Editor } from "@usesend/email-editor";
import { readDraft, serializeDraft } from "@usesend/email-editor/src/draft";
import {
  DraftDownload,
  DraftRecovery,
  ImageRecovery,
} from "~/components/email-editor/DraftRecovery";
import { Spinner } from "@usesend/ui/src/spinner";
import { Input } from "@usesend/ui/src/input";
import { toast } from "@usesend/ui/src/toaster";
import { formatDistanceToNow } from "date-fns";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { use, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDraftSave } from "~/components/email-editor/useDraftSave";
import {
  DEFAULT_DOUBLE_OPT_IN_SUBJECT,
  DOUBLE_OPT_IN_EDITOR_VARIABLES,
  DEFAULT_DOUBLE_OPT_IN_CONTENT,
  hasDoubleOptInUrlPlaceholder,
} from "~/lib/constants/double-opt-in";
import { api } from "~/trpc/react";

export default function DoubleOptInEditorPage({
  params,
}: {
  params: Promise<{ contactBookId: string }>;
}) {
  const { contactBookId } = use(params);

  const {
    data: contactBook,
    isLoading,
    error,
  } = api.contacts.getContactBookDetails.useQuery({
    contactBookId,
  });

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-full">
        <Spinner className="w-6 h-6" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex justify-center items-center h-full">
        <p className="text-red">Failed to load double opt-in settings</p>
      </div>
    );
  }

  if (!contactBook) {
    return <div>Contact book not found</div>;
  }

  return <DoubleOptInEditor key={contactBook.id} contactBook={contactBook} />;
}

function DoubleOptInEditor({
  contactBook,
}: {
  contactBook: {
    id: string;
    name: string;
    updatedAt: Date;
    doubleOptInFrom: string | null;
    doubleOptInSubject: string | null;
    doubleOptInContent: string | null;
  };
}) {
  const utils = api.useUtils();

  const [draft] = useState(() =>
    readDraft(contactBook.doubleOptInContent || DEFAULT_DOUBLE_OPT_IN_CONTENT),
  );
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const router = useRouter();
  const navigation = useRef(0);
  const updateContactBook = api.contacts.updateContactBook.useMutation({
    onSuccess: async () => {
      await utils.contacts.getContactBookDetails.invalidate({
        contactBookId: contactBook.id,
      });
    },
  });
  const body = useDraftSave(
    (doubleOptInContent) =>
      updateContactBook.mutateAsync({
        contactBookId: contactBook.id,
        doubleOptInContent,
      }),
    { flushOnUnmount: true },
  );
  useEffect(
    () => () => {
      navigation.current++;
    },
    [],
  );
  useEffect(() => {
    if (!incomplete && body.status === "saved") return;
    function warn(event: BeforeUnloadEvent) {
      if (!incomplete && !body.isDirty()) return;
      event.preventDefault();
      event.returnValue = true;
      if (!incomplete && body.status === "saving") void body.flush();
    }
    // Next.js handles internal links without triggering beforeunload.
    function guardNavigation(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self") ||
        link.origin !== location.origin ||
        (link.pathname === location.pathname && link.search === location.search)
      )
        return;
      if (!incomplete && !body.isDirty()) return;
      if (!incomplete && body.status !== "failed") {
        event.preventDefault();
        event.stopPropagation();
        const id = ++navigation.current;
        const target = link.href;
        void body.flush().then((saved) => {
          if (saved && id === navigation.current && !body.isDirty())
            router.push(target);
        });
      } else if (!window.confirm("Leave and discard unsaved edits?")) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guardNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guardNavigation, true);
    };
  }, [body, incomplete, router]);
  const [subject, setSubject] = useState(
    contactBook.doubleOptInSubject ?? DEFAULT_DOUBLE_OPT_IN_SUBJECT,
  );
  const [from, setFrom] = useState(contactBook.doubleOptInFrom ?? "");

  if (draft.kind === "recovery")
    return <DraftRecovery source={draft.original} />;

  return (
    <div className="p-4 container mx-auto">
      <div className="mx-auto">
        <div className="mb-4 flex justify-between items-center w-full sm:w-[700px] mx-auto">
          <div className="flex items-center gap-3">
            <Link href={`/contacts/${contactBook.id}`}>
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <div className="text-sm text-muted-foreground">
                Double opt-in email
              </div>
              <div className="text-base font-medium">{contactBook.name}</div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap">
            {incomplete ? (
              <span>Unsaved changes</span>
            ) : body.status === "failed" ? (
              <button
                type="button"
                className="underline text-destructive"
                onClick={() => void body.flush()}
              >
                Save failed. Retry
              </button>
            ) : body.status === "saving" || updateContactBook.isPending ? (
              <span role="status">Saving changes…</span>
            ) : (
              <>
                <div className="h-2 w-2 bg-green rounded-full" />
                {formatDistanceToNow(contactBook.updatedAt) ===
                "less than a minute"
                  ? "just now"
                  : `${formatDistanceToNow(contactBook.updatedAt)} ago`}
              </>
            )}
          </div>
        </div>

        <div className="flex flex-col mt-4 mb-4 p-4 w-full sm:w-[700px] mx-auto z-50 border rounded-lg shadow">
          <div className="flex items-center gap-4">
            <label className="block text-sm w-[80px] text-muted-foreground">
              Subject
            </label>
            <Input
              type="text"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
              }}
              onBlur={() => {
                const normalizedSubject =
                  subject.trim() || DEFAULT_DOUBLE_OPT_IN_SUBJECT;
                const currentSubject =
                  contactBook.doubleOptInSubject ??
                  DEFAULT_DOUBLE_OPT_IN_SUBJECT;

                if (normalizedSubject === currentSubject) {
                  return;
                }

                updateContactBook.mutate(
                  {
                    contactBookId: contactBook.id,
                    doubleOptInSubject: normalizedSubject,
                  },
                  {
                    onError: (error) => {
                      toast.error(error.message);
                      setSubject(
                        contactBook.doubleOptInSubject ??
                          DEFAULT_DOUBLE_OPT_IN_SUBJECT,
                      );
                    },
                  },
                );
              }}
              className="mt-1 py-1 text-sm block w-full outline-none border-b border-transparent focus:border-border bg-transparent"
            />
          </div>
          <div className="flex items-center gap-4 mt-4">
            <label className="block text-sm w-[80px] text-muted-foreground">
              From
            </label>
            <Input
              type="text"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
              onBlur={() => {
                const normalizedFrom = from.trim();
                const currentFrom = contactBook.doubleOptInFrom ?? "";

                if (normalizedFrom === currentFrom) {
                  return;
                }

                updateContactBook.mutate(
                  {
                    contactBookId: contactBook.id,
                    doubleOptInFrom: normalizedFrom || null,
                  },
                  {
                    onError: (error) => {
                      toast.error(error.message);
                      setFrom(contactBook.doubleOptInFrom ?? "");
                    },
                  },
                );
              }}
              placeholder="Friendly name<hello@example.com>"
              className="mt-1 py-1 text-sm block w-full outline-none border-b border-transparent focus:border-border bg-transparent"
            />
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            Use the variable <code>{"{{doubleOptInUrl}}"}</code> for the
            confirmation link.
          </p>
        </div>

        {incomplete && (
          <div
            role="alert"
            className="mx-auto mb-4 max-w-[700px] rounded-lg border p-4 text-sm"
          >
            <p className="mb-2">
              Changes are only in this tab. Restore the confirmation link{" "}
              <code>{"{{doubleOptInUrl}}"}</code> to resume saving, or download
              your edits before leaving.
            </p>
            <DraftDownload source={incomplete} />
          </div>
        )}
        <div className="rounded-lg bg-gray-50 w-full sm:w-[700px] mx-auto p-4 sm:p-10">
          <div className="w-full sm:w-[600px] mx-auto">
            <ImageRecovery
              original={draft.kind === "visual" ? draft.original : undefined}
            >
              <Editor
                initialContent={draft.content}
                onUpdate={(content) => {
                  navigation.current++;
                  const serializedContent = serializeDraft(content.getJSON());

                  if (!hasDoubleOptInUrlPlaceholder(serializedContent)) {
                    body.cancelPending();
                    setIncomplete(serializedContent);
                    return;
                  }

                  setIncomplete(null);
                  body.queue(serializedContent);
                }}
                variables={DOUBLE_OPT_IN_EDITOR_VARIABLES}
              />
            </ImageRecovery>
          </div>
        </div>
      </div>
    </div>
  );
}
