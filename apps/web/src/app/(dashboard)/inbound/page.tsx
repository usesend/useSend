"use client";

import { useState } from "react";
import { format } from "date-fns";
import { api } from "~/trpc/react";
import { H1 } from "@usesend/ui";
import { Badge } from "@usesend/ui/src/badge";
import { Button } from "@usesend/ui/src/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@usesend/ui/src/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@usesend/ui/src/table";
import Spinner from "@usesend/ui/src/spinner";

const rsvpVariant = {
  accepted: "default",
  tentative: "secondary",
  declined: "destructive",
} as const;

export default function InboundPage() {
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const listQuery = api.inbound.list.useQuery({ page, limit: 20 });

  return (
    <div>
      <div className="mb-10">
        <H1>Inbound</H1>
        <p className="mt-2 text-sm text-muted-foreground">
          Mail received on your verified domains. Calendar replies show the
          attendee&apos;s answer.
        </p>
      </div>

      {listQuery.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : !listQuery.data || listQuery.data.emails.length === 0 ? (
        <div className="rounded-lg border p-10 text-center text-sm text-muted-foreground">
          No mail received yet. Point the MX record of a verified domain at
          Amazon SES inbound to start receiving.
        </div>
      ) : (
        <>
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Received</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>Subject</TableHead>
                  <TableHead>RSVP</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listQuery.data.emails.map((email) => (
                  <TableRow
                    key={email.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedId(email.id)}
                  >
                    <TableCell className="whitespace-nowrap">
                      {format(new Date(email.receivedAt), "MMM d, HH:mm")}
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate">
                      {email.fromAddress}
                    </TableCell>
                    <TableCell className="max-w-[220px] truncate">
                      {email.toAddresses.join(", ")}
                    </TableCell>
                    <TableCell className="max-w-[320px] truncate">
                      {email.subject || "(no subject)"}
                    </TableCell>
                    <TableCell>
                      {email.rsvpStatus ? (
                        <Badge
                          variant={
                            rsvpVariant[
                              email.rsvpStatus as keyof typeof rsvpVariant
                            ] ?? "outline"
                          }
                        >
                          {email.rsvpStatus}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="mt-4 flex items-center justify-between text-sm">
            <span className="text-muted-foreground">
              {listQuery.data.pagination.totalCount} messages
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!listQuery.data.pagination.hasPrev}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!listQuery.data.pagination.hasNext}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}

      <InboundDetailDialog
        id={selectedId}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}

function InboundDetailDialog({
  id,
  onClose,
}: {
  id: number | null;
  onClose: () => void;
}) {
  const detailQuery = api.inbound.get.useQuery(
    { id: id ?? 0 },
    { enabled: id !== null },
  );
  const email = detailQuery.data;

  return (
    <Dialog open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{email?.subject || "(no subject)"}</DialogTitle>
        </DialogHeader>

        {detailQuery.isLoading || !email ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <div className="space-y-1 text-muted-foreground">
              <div>From: {email.fromAddress}</div>
              <div>To: {email.toAddresses.join(", ")}</div>
              <div>
                Received: {format(new Date(email.receivedAt), "PPpp")}
              </div>
              {email.rsvpStatus && (
                <div>
                  Calendar reply: <strong>{email.rsvpStatus}</strong>
                  {email.rsvpAttendee ? ` by ${email.rsvpAttendee}` : ""}
                </div>
              )}
            </div>

            {email.html ? (
              // Sandboxed with no permissions, so scripts in the mail cannot run.
              <iframe
                title="Message body"
                sandbox=""
                srcDoc={email.html}
                className="h-[420px] w-full rounded border bg-white"
              />
            ) : (
              <pre className="whitespace-pre-wrap rounded border p-4 font-sans">
                {email.text || "(empty message)"}
              </pre>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
