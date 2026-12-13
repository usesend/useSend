"use client";

import { Button } from "@usesend/ui/src/button";
import { Card, CardContent, CardHeader, CardTitle } from "@usesend/ui/src/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@usesend/ui/src/dialog";
import { Input } from "@usesend/ui/src/input";
import { Label } from "@usesend/ui/src/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@usesend/ui/src/select";
import Spinner from "@usesend/ui/src/spinner";
import { toast } from "@usesend/ui/src/toaster";
import { Pencil, Plus, Trash2, Users2 } from "lucide-react";
import { useState } from "react";
import { useDebounce } from "use-debounce";
import {
  contactSegmentDefinitionSchema,
  contactSegmentOperatorRequiresValue,
  describeContactSegmentDefinition,
  type ContactSegmentCondition,
  type ContactSegmentDefinition,
  type ContactSegmentOperator,
} from "~/lib/contact-segments";
import { api } from "~/trpc/react";

const DEFAULT_OPERATOR: ContactSegmentOperator = "equals";

type SegmentEditorState = {
  id?: string;
  name: string;
  conditions: Array<ContactSegmentCondition & { id: string }>;
};

function createEmptyCondition(
  contactBookVariables: string[],
): ContactSegmentCondition & { id: string } {
  return {
    id: crypto.randomUUID(),
    field: contactBookVariables[0] ?? "",
    operator: DEFAULT_OPERATOR,
    value: "",
  };
}

function createEmptyState(contactBookVariables: string[]): SegmentEditorState {
  return {
    name: "",
    conditions: [createEmptyCondition(contactBookVariables)],
  };
}

export default function ContactSegmentsManager({
  contactBookId,
  contactBookVariables,
}: {
  contactBookId: string;
  contactBookVariables: string[];
}) {
  const utils = api.useUtils();
  const [open, setOpen] = useState(false);
  const [editorState, setEditorState] = useState<SegmentEditorState>(() =>
    createEmptyState(contactBookVariables),
  );

  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(
    null,
  );

  const segmentsQuery = api.contacts.listSegments.useQuery({ contactBookId });
  const [conditions] = useDebounce(editorState.conditions, 500);
  const preview = contactSegmentDefinitionSchema.safeParse({ conditions });
  const audience = api.contacts.previewSegment.useQuery(
    {
      contactBookId,
      definition: preview.success ? preview.data : { conditions: [] },
    },
    {
      enabled: open && preview.success && conditions === editorState.conditions,
      trpc: { abortOnUnmount: true },
      refetchInterval: (query) => (query.state.data === null ? 1200 : false),
      retry: false,
    },
  );

  const invalidate = async () => {
    await Promise.all([
      utils.contacts.listSegments.invalidate({ contactBookId }),
      utils.contacts.contacts.invalidate({ contactBookId }),
      utils.contacts.exportContacts.invalidate({ contactBookId }),
      utils.contacts.getContactBookDetails.invalidate({ contactBookId }),
      utils.campaign.getCampaign.invalidate(),
      utils.campaign.getCampaignAudience.invalidate(),
    ]);
  };

  const createSegmentMutation = api.contacts.createSegment.useMutation({
    onSuccess: async () => {
      await invalidate();
      toast.success("Segment created");
      setOpen(false);
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const updateSegmentMutation = api.contacts.updateSegment.useMutation({
    onSuccess: async () => {
      await invalidate();
      toast.success("Segment updated");
      setOpen(false);
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const deleteSegmentMutation = api.contacts.deleteSegment.useMutation({
    onSuccess: async () => {
      await invalidate();
      toast.success("Segment deleted");
      setDeleting(null);
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const saveSegment = () => {
    if (contactBookVariables.length === 0 && !editorState.id) {
      toast.error(
        "Add custom variables on this contact book before creating segments.",
      );
      return;
    }

    const definition: ContactSegmentDefinition = {
      conditions: editorState.conditions.map(({ field, operator, value }) => ({
        field,
        operator,
        ...(value ? { value } : {}),
      })),
    };

    const parsed = contactSegmentDefinitionSchema.safeParse(definition);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Invalid segment");
      return;
    }

    if (editorState.id) {
      updateSegmentMutation.mutate({
        contactBookId,
        segmentId: editorState.id,
        name: editorState.name,
        definition: parsed.data,
      });
      return;
    }

    createSegmentMutation.mutate({
      contactBookId,
      name: editorState.name,
      definition: parsed.data,
    });
  };

  const upsertCondition = (
    conditionId: string,
    patch: Partial<ContactSegmentCondition>,
  ) => {
    setEditorState((current) => ({
      ...current,
      conditions: current.conditions.map((condition) =>
        condition.id === conditionId ? { ...condition, ...patch } : condition,
      ),
    }));
  };

  return (
    <>
      <Card className="mt-6">
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Users2 className="h-4 w-4" />
            Segments
          </CardTitle>
          <Button
            size="sm"
            disabled={contactBookVariables.length === 0}
            onClick={() => {
              setEditorState(createEmptyState(contactBookVariables));
              setOpen(true);
            }}
          >
            <Plus className="mr-2 h-4 w-4" />
            New segment
          </Button>
        </CardHeader>
        <CardContent>
          {contactBookVariables.length === 0 ? (
            <div className="mb-4 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              Add custom variables on this contact book before creating new
              segments.
            </div>
          ) : null}
          {segmentsQuery.isLoading ? (
            <div className="flex justify-center py-6">
              <Spinner className="h-5 w-5" />
            </div>
          ) : segmentsQuery.isError ? (
            <p className="text-sm text-destructive">Could not load segments.</p>
          ) : segmentsQuery.data && segmentsQuery.data.length > 0 ? (
            <div className="grid gap-3 md:grid-cols-2">
              {segmentsQuery.data.map((segment) => (
                <div
                  key={segment.id}
                  className="rounded-lg border p-4 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-2 min-w-0 break-words">
                      <div className="font-medium">{segment.name}</div>
                      <p className="text-sm text-muted-foreground">
                        {describeContactSegmentDefinition(segment.filters)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit segment ${segment.name}`}
                        onClick={() => {
                          setEditorState({
                            id: segment.id,
                            name: segment.name,
                            conditions: segment.filters.conditions.map(
                              (condition) => ({
                                ...condition,
                                id: crypto.randomUUID(),
                              }),
                            ),
                          });
                          setOpen(true);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete segment ${segment.name}`}
                        disabled={deleteSegmentMutation.isPending}
                        onClick={() => setDeleting(segment)}
                      >
                        <Trash2 className="h-4 w-4 text-red" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              No segments yet. Create one to target campaigns with a subset of
              this list.
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">
              Delete {deleting?.name}?
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Drafts using this segment will need a new audience. Scheduled
            campaigns keep their original rules. Contacts won’t be deleted.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteSegmentMutation.isPending}
              onClick={() =>
                deleting &&
                deleteSegmentMutation.mutate({
                  contactBookId,
                  segmentId: deleting.id,
                })
              }
            >
              Delete segment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editorState.id ? "Edit segment" : "Create segment"}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="segment-name">Name</Label>
              <Input
                id="segment-name"
                maxLength={100}
                value={editorState.name}
                onChange={(event) => {
                  setEditorState((current) => ({
                    ...current,
                    name: event.target.value,
                  }));
                }}
                placeholder="Paid users"
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium">Conditions</div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    All rules must match for a contact to be included.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    editorState.conditions.length >= 20 ||
                    !contactBookVariables.length
                  }
                  onClick={() => {
                    setEditorState((current) => ({
                      ...current,
                      conditions: [
                        ...current.conditions,
                        createEmptyCondition(contactBookVariables),
                      ],
                    }));
                  }}
                >
                  <Plus className="mr-2 h-4 w-4" />
                  Add rule
                </Button>
              </div>

              {editorState.conditions.map((condition, index) => (
                <div
                  key={condition.id}
                  className="grid gap-3 rounded-lg border p-3 md:grid-cols-[1.3fr_1fr_1.2fr_auto]"
                >
                  <Label
                    id={`segment-condition-field-label-${condition.id}`}
                    htmlFor={`segment-condition-field-${condition.id}`}
                    className="sr-only"
                  >
                    Field for rule {index + 1}
                  </Label>
                  <Select
                    value={condition.field}
                    onValueChange={(value) => {
                      upsertCondition(condition.id, { field: value });
                    }}
                  >
                    <SelectTrigger
                      id={`segment-condition-field-${condition.id}`}
                      aria-labelledby={`segment-condition-field-label-${condition.id}`}
                    >
                      {condition.field || "Select field"}
                    </SelectTrigger>
                    <SelectContent>
                      {contactBookVariables.map((variable) => (
                        <SelectItem key={variable} value={variable}>
                          {variable}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Label
                    id={`segment-condition-operator-label-${condition.id}`}
                    htmlFor={`segment-condition-operator-${condition.id}`}
                    className="sr-only"
                  >
                    Operator for rule {index + 1}
                  </Label>
                  <Select
                    value={condition.operator}
                    onValueChange={(value) => {
                      const operator = value as ContactSegmentOperator;
                      upsertCondition(condition.id, {
                        operator,
                        value: contactSegmentOperatorRequiresValue(operator)
                          ? (condition.value ?? "")
                          : "",
                      });
                    }}
                  >
                    <SelectTrigger
                      id={`segment-condition-operator-${condition.id}`}
                      aria-labelledby={`segment-condition-operator-label-${condition.id}`}
                    >
                      {condition.operator === "isSet"
                        ? "is set"
                        : condition.operator === "isNotSet"
                          ? "is not set"
                          : condition.operator}
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="equals">equals</SelectItem>
                      <SelectItem value="contains">contains</SelectItem>
                      <SelectItem value="isSet">is set</SelectItem>
                      <SelectItem value="isNotSet">is not set</SelectItem>
                    </SelectContent>
                  </Select>

                  {contactSegmentOperatorRequiresValue(condition.operator) ? (
                    <>
                      <Label
                        htmlFor={`segment-condition-value-${condition.id}`}
                        className="sr-only"
                      >
                        Value for rule {index + 1}
                      </Label>
                      <Input
                        id={`segment-condition-value-${condition.id}`}
                        value={condition.value ?? ""}
                        onChange={(event) => {
                          upsertCondition(condition.id, {
                            value: event.target.value,
                          });
                        }}
                        placeholder="Value"
                      />
                    </>
                  ) : (
                    <div className="flex items-center text-sm text-muted-foreground">
                      No value needed
                    </div>
                  )}

                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove rule ${index + 1}`}
                    disabled={editorState.conditions.length === 1}
                    onClick={() => {
                      setEditorState((current) => ({
                        ...current,
                        conditions: current.conditions.filter(
                          (entry) => entry.id !== condition.id,
                        ),
                      }));
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <DialogFooter className="items-center">
            <p
              aria-live="polite"
              className="mr-auto text-sm text-muted-foreground"
            >
              {conditions !== editorState.conditions ||
              audience.isFetching ||
              audience.data === null
                ? "Counting…"
                : preview.success &&
                    audience.data !== undefined &&
                    !audience.isError
                  ? `${audience.data.toLocaleString()} matching subscribers`
                  : ""}
            </p>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={saveSegment}
              disabled={
                !editorState.name.trim() ||
                createSegmentMutation.isPending ||
                updateSegmentMutation.isPending
              }
            >
              {createSegmentMutation.isPending ||
              updateSegmentMutation.isPending
                ? "Saving..."
                : editorState.id
                  ? "Save changes"
                  : "Create segment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
