"use client";

import { api } from "~/trpc/react";
import { Spinner } from "@usesend/ui/src/spinner";
import { readDraft, serializeDraft } from "@usesend/email-editor/src/draft";
import {
  DraftRecovery,
  ImageRecovery,
} from "~/components/email-editor/DraftRecovery";
import { Input } from "@usesend/ui/src/input";
import { Editor } from "@usesend/email-editor";
import { use, useMemo, useRef, useState } from "react";
import { Campaign } from "@prisma/client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@usesend/ui/src/select";
import { toast } from "@usesend/ui/src/toaster";
import { useDraftSave } from "~/components/email-editor/useDraftSave";
import { formatDistanceToNow } from "date-fns";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@usesend/ui/src/accordion";
import ScheduleCampaign from "~/app/(dashboard)/campaigns/schedule-campaign";
import { useRouter } from "next/navigation";
import {
  CAMPAIGN_AUDIENCE_LOCKED,
  canScheduleCampaign,
  getCampaignEditorVariables,
} from "~/lib/constants/campaign";

const IMAGE_SIZE_LIMIT = 10 * 1024 * 1024;

export default function EditCampaignPage({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}) {
  const { campaignId } = use(params);

  const {
    data: campaign,
    isLoading,
    error,
  } = api.campaign.getCampaign.useQuery(
    { campaignId },
    {
      enabled: !!campaignId,
    },
  );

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
        <p className="text-red-500">Failed to load campaign</p>
      </div>
    );
  }

  if (!campaign) {
    return <div>Campaign not found</div>;
  }

  return (
    <CampaignEditor
      key={`${campaign.teamId}:${campaign.id}`}
      campaign={campaign}
    />
  );
}

function CampaignEditor({
  campaign,
}: {
  campaign: Campaign & {
    imageUploadSupported: boolean;
    canChangeAudience: boolean;
  };
}) {
  const router = useRouter();
  const isApiCampaign = campaign.isApi;
  const contactBooksQuery = api.contacts.getContactBooks.useQuery({});
  const utils = api.useUtils();

  const [draft] = useState(() => readDraft(campaign.content, campaign.html));
  const [needsRepair, setNeedsRepair] = useState(
    draft.kind === "visual" && !!draft.original,
  );
  const pendingUploads = useRef(false);
  const [uploading, setUploading] = useState(false);
  const metadataWrites = useRef(0);
  const [savingDetails, setSavingDetails] = useState(false);
  const [name, setName] = useState(campaign.name);
  const [subject, setSubject] = useState(campaign.subject);
  const [from, setFrom] = useState(campaign.from);
  const [contactBookId, setContactBookId] = useState(campaign.contactBookId);
  const [replyTo, setReplyTo] = useState(campaign.replyTo.join("\n"));
  const [previewText, setPreviewText] = useState<string | null>(
    campaign.previewText,
  );

  const scope = { id: `campaign:${campaign.id}` };
  const updateCampaignMutation = api.campaign.updateCampaign.useMutation({
    scope,
    onMutate: () => {
      metadataWrites.current++;
      setSavingDetails(true);
    },
    onSettled: () => {
      metadataWrites.current--;
      setSavingDetails(metadataWrites.current > 0);
    },
    onSuccess: () => {
      utils.campaign.getCampaign.invalidate();
    },
  });
  const updateBody = api.campaign.updateCampaign.useMutation({
    scope,
    onSuccess: () => {
      setNeedsRepair(false);
      utils.campaign.getCampaign.invalidate();
    },
  });
  const getUploadUrl = api.campaign.generateImagePresignedUrl.useMutation();

  const body = useDraftSave((content) =>
    updateBody.mutateAsync({ campaignId: campaign.id, content }),
  );
  const blocked = uploading
    ? "Finish or remove pending image uploads before scheduling."
    : savingDetails
      ? "Saving campaign details…"
      : undefined;

  async function prepareSchedule() {
    if (pendingUploads.current || metadataWrites.current) return false;
    const saved = await body.flush();
    return (
      saved &&
      !body.isDirty() &&
      !pendingUploads.current &&
      !metadataWrites.current
    );
  }

  const handleFileChange = async (file: File) => {
    if (file.size > IMAGE_SIZE_LIMIT) {
      throw new Error(
        `File should be less than ${IMAGE_SIZE_LIMIT / 1024 / 1024}MB`,
      );
    }

    const { uploadUrl, imageUrl } = await getUploadUrl.mutateAsync({
      name: file.name,
      type: file.type,
      campaignId: campaign.id,
    });

    const response = await fetch(uploadUrl, {
      method: "PUT",
      body: file,
    });

    if (!response.ok) {
      throw new Error("Failed to upload file");
    }

    return imageUrl;
  };

  const contactBook = contactBooksQuery.data?.find(
    (book) => book.id === contactBookId,
  );
  const editorVariables = useMemo(
    () => getCampaignEditorVariables(contactBook?.variables),
    [contactBook],
  );
  const variableSuggestionsHelperText = contactBookId
    ? undefined
    : "Select the contact book for related variable";

  return (
    <div className="p-4 container mx-auto ">
      <div className="mx-auto">
        <div className="mb-4 flex justify-between items-center w-[700px] mx-auto">
          <Input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className=" border-0 focus:ring-0 focus:outline-none px-0.5 w-[300px]"
            disabled={isApiCampaign}
            readOnly={isApiCampaign}
            onBlur={() => {
              if (isApiCampaign) {
                return;
              }
              if (name === campaign.name || !name) {
                return;
              }
              updateCampaignMutation.mutate(
                {
                  campaignId: campaign.id,
                  name,
                },
                {
                  onError: (e) => {
                    toast.error(`${e.message}. Reverting changes.`);
                    setName(campaign.name);
                  },
                },
              );
            }}
          />
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 whitespace-nowrap text-sm text-gray-500">
              {body.status === "failed" ? (
                <button
                  type="button"
                  onClick={() => void body.flush()}
                  className="text-destructive underline"
                >
                  Save failed. Retry
                </button>
              ) : body.status === "saving" ? (
                <span role="status">Saving draft…</span>
              ) : (
                <>
                  <div className="h-2 w-2 bg-emerald-500 rounded-full" />
                  {formatDistanceToNow(campaign.updatedAt) ===
                  "less than a minute"
                    ? "just now"
                    : `${formatDistanceToNow(campaign.updatedAt)} ago`}
                </>
              )}
            </div>

            {draft.kind !== "recovery" &&
              !needsRepair &&
              canScheduleCampaign(campaign.status) && (
                <ScheduleCampaign
                  campaign={campaign}
                  blocked={blocked}
                  beforeSchedule={prepareSchedule}
                  onScheduled={() => {
                    router.push(`/campaigns/${campaign.id}`);
                  }}
                />
              )}
          </div>
        </div>

        <Accordion type="single" collapsible>
          <AccordionItem value="item-1">
            <div className="flex flex-col border shadow rounded-lg mt-12 mb-12 p-4 w-[700px] mx-auto z-50">
              <div className="flex items-center gap-4">
                <label className="block text-sm  w-[80px] text-muted-foreground">
                  Subject
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                  }}
                  onBlur={() => {
                    if (isApiCampaign) {
                      return;
                    }
                    if (subject === campaign.subject || !subject) {
                      return;
                    }
                    updateCampaignMutation.mutate(
                      {
                        campaignId: campaign.id,
                        subject,
                      },
                      {
                        onError: (e) => {
                          toast.error(`${e.message}. Reverting changes.`);
                          setSubject(campaign.subject);
                        },
                      },
                    );
                  }}
                  className="mt-1 py-1 text-sm block w-full outline-none border-b border-transparent  focus:border-border bg-transparent"
                  disabled={isApiCampaign}
                  readOnly={isApiCampaign}
                />
                <AccordionTrigger
                  className="py-0"
                  aria-label="Campaign details"
                />
              </div>

              <AccordionContent className=" flex flex-col gap-4">
                <div className=" flex items-center gap-4 mt-4">
                  <label className=" text-sm  w-[80px] text-muted-foreground">
                    From
                  </label>
                  <input
                    type="text"
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value);
                    }}
                    className="mt-1 py-1 w-full text-sm outline-none border-b border-transparent  focus:border-border bg-transparent"
                    placeholder="Friendly name<hello@example.com>"
                    onBlur={() => {
                      if (isApiCampaign) {
                        return;
                      }
                      if (from === campaign.from || !from) {
                        return;
                      }
                      updateCampaignMutation.mutate(
                        {
                          campaignId: campaign.id,
                          from,
                        },
                        {
                          onError: (e) => {
                            toast.error(`${e.message}. Reverting changes.`);
                            setFrom(campaign.from);
                          },
                        },
                      );
                    }}
                    disabled={isApiCampaign}
                    readOnly={isApiCampaign}
                  />
                </div>
                <div className="flex items-center gap-4">
                  <label
                    htmlFor="reply-to"
                    className="block text-sm  w-[80px] text-muted-foreground"
                  >
                    Reply To
                  </label>
                  <textarea
                    id="reply-to"
                    rows={Math.min(5, replyTo.split("\n").length)}
                    value={replyTo}
                    onChange={(e) => {
                      setReplyTo(e.target.value);
                    }}
                    className="mt-1 py-1 text-sm block w-full outline-none border-b border-transparent bg-transparent focus:border-border"
                    placeholder="One reply address per line"
                    onBlur={() => {
                      if (isApiCampaign) {
                        return;
                      }
                      if (replyTo === campaign.replyTo.join("\n")) {
                        return;
                      }
                      updateCampaignMutation.mutate(
                        {
                          campaignId: campaign.id,
                          replyTo: replyTo
                            .split("\n")
                            .map((address) => address.trim())
                            .filter(Boolean),
                        },
                        {
                          onError: (e) => {
                            toast.error(`${e.message}. Reverting changes.`);
                            setReplyTo(campaign.replyTo.join("\n"));
                          },
                        },
                      );
                    }}
                    disabled={isApiCampaign}
                    readOnly={isApiCampaign}
                  />
                </div>

                <div className="flex items-center gap-4">
                  <label
                    htmlFor="preview-text"
                    className="block text-sm  w-[80px] text-muted-foreground"
                  >
                    Preview
                  </label>
                  <input
                    id="preview-text"
                    type="text"
                    value={previewText ?? ""}
                    onChange={(e) => {
                      setPreviewText(e.target.value || null);
                    }}
                    onBlur={() => {
                      if (isApiCampaign) {
                        return;
                      }
                      if (previewText === campaign.previewText) {
                        return;
                      }
                      updateCampaignMutation.mutate(
                        {
                          campaignId: campaign.id,
                          previewText,
                        },
                        {
                          onError: (e) => {
                            toast.error(`${e.message}. Reverting changes.`);
                            setPreviewText(campaign.previewText);
                          },
                        },
                      );
                    }}
                    className="mt-1 py-1 text-sm block w-full outline-none border-b border-transparent bg-transparent  focus:border-border"
                    disabled={isApiCampaign}
                    readOnly={isApiCampaign}
                  />
                </div>
                <div className=" flex items-center gap-2">
                  <label className="block text-sm  w-[80px] text-muted-foreground">
                    To
                  </label>
                  {contactBooksQuery.isLoading ? (
                    <Spinner className="w-6 h-6" />
                  ) : (
                    <Select
                      value={contactBookId ?? ""}
                      disabled={isApiCampaign || !campaign.canChangeAudience}
                      onValueChange={(val) => {
                        if (isApiCampaign || !campaign.canChangeAudience) {
                          return;
                        }
                        // Update the campaign's contactBookId
                        updateCampaignMutation.mutate(
                          {
                            campaignId: campaign.id,
                            contactBookId: val,
                          },
                          {
                            onError: (error) => {
                              toast.error(error.message);
                              utils.campaign.getCampaign.invalidate();
                              setContactBookId(campaign.contactBookId);
                            },
                          },
                        );
                        setContactBookId(val);
                      }}
                    >
                      <SelectTrigger
                        className="w-[300px]"
                        aria-label="Contact book"
                        aria-describedby={
                          campaign.canChangeAudience
                            ? undefined
                            : "audience-hint"
                        }
                      >
                        {contactBook
                          ? `${contactBook.emoji} ${contactBook.name}`
                          : "Select a contact book"}
                      </SelectTrigger>
                      <SelectContent>
                        {contactBooksQuery.data?.map((book) => (
                          <SelectItem key={book.id} value={book.id}>
                            {book.emoji} {book.name}{" "}
                            <span className="text-xs text-muted-foreground ml-4">
                              {" "}
                              {book._count.contacts} contacts
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {!campaign.canChangeAudience && (
                  <p
                    id="audience-hint"
                    className="ml-[88px] -mt-2 text-xs text-muted-foreground"
                  >
                    {CAMPAIGN_AUDIENCE_LOCKED}
                  </p>
                )}
              </AccordionContent>
            </div>
          </AccordionItem>
        </Accordion>

        {draft.kind === "recovery" ? (
          <DraftRecovery source={draft.original} />
        ) : draft.kind === "html" ? (
          <div className="mx-auto w-[700px]">
            <p className="mb-4 text-center text-sm text-muted-foreground">
              Read-only HTML preview. To edit visually, recreate this campaign
              in the editor.
            </p>
            <iframe
              className="min-h-[600px] w-full rounded-lg border bg-white"
              title="Campaign email preview"
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={draft.html}
            />
          </div>
        ) : isApiCampaign ? (
          <p className="text-sm text-center text-muted-foreground">
            This campaign was created via the API and is read-only here.
          </p>
        ) : (
          <ImageRecovery original={draft.original}>
            <div className=" rounded-lg bg-gray-50 w-[700px] mx-auto p-10">
              <div className="w-[600px] mx-auto">
                <Editor
                  key={`campaign:${campaign.teamId}:${campaign.id}`}
                  initialContent={draft.content}
                  onUpdate={(content) => {
                    body.queue(serializeDraft(content.getJSON()));
                  }}
                  onPendingUploadsChange={(pending) => {
                    pendingUploads.current = pending;
                    setUploading(pending);
                  }}
                  variables={editorVariables}
                  variableSuggestionsHelperText={variableSuggestionsHelperText}
                  uploadImage={
                    campaign.imageUploadSupported ? handleFileChange : undefined
                  }
                />
              </div>
            </div>
          </ImageRecovery>
        )}
      </div>
    </div>
  );
}
