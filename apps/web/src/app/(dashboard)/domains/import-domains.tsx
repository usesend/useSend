"use client";

import { Button } from "@usesend/ui/src/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@usesend/ui/src/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@usesend/ui/src/select";
import Spinner from "@usesend/ui/src/spinner";
import { toast } from "@usesend/ui/src/toaster";
import { Download } from "lucide-react";
import { useSession } from "next-auth/react";
import { useState } from "react";
import { api } from "~/trpc/react";
import { isCloud } from "~/utils/common";
import { DomainStatusBadge } from "./domain-badge";

/**
 * Lets the admin of a self-hosted instance add SES domain identities that
 * already exist in the AWS account, e.g. because another tool uses them.
 */
export default function ImportDomains() {
  const { data: session } = useSession();

  if (isCloud() || !session?.user.isAdmin) {
    return null;
  }

  return <ImportDomainsDialog />;
}

function ImportDomainsDialog() {
  const [open, setOpen] = useState(false);
  const [selectedRegion, setSelectedRegion] = useState<string>();
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());

  const utils = api.useUtils();
  const regionQuery = api.domain.getAvailableRegions.useQuery(undefined, {
    enabled: open,
  });
  const region = selectedRegion ?? regionQuery.data?.[0];

  const identitiesQuery = api.domain.listImportableIdentities.useQuery(
    { region: region ?? "" },
    { enabled: open && Boolean(region) },
  );
  const importMutation = api.domain.importIdentities.useMutation();

  const identities = identitiesQuery.data ?? [];
  // Only names still in the list count, e.g. after a partly failed import.
  const selected = identities
    .map((identity) => identity.name)
    .filter((name) => selectedNames.has(name));
  const allSelected =
    identities.length > 0 && selected.length === identities.length;

  function onOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSelectedNames(new Set());
    }
  }

  function toggleName(name: string) {
    setSelectedNames((current) => {
      const next = new Set(current);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  }

  function toggleAll() {
    setSelectedNames(
      allSelected
        ? new Set()
        : new Set(identities.map((identity) => identity.name)),
    );
  }

  function onImport() {
    if (!region || selected.length === 0) {
      return;
    }

    importMutation.mutate(
      { region, names: selected },
      {
        onSuccess: async ({ imported, failed }) => {
          await Promise.all([
            utils.domain.domains.invalidate(),
            utils.domain.listImportableIdentities.invalidate(),
          ]);

          if (imported.length > 0) {
            toast.success(
              `Imported ${imported.length} domain${imported.length === 1 ? "" : "s"}`,
            );
          }

          if (failed.length > 0) {
            toast.error(
              `Could not import ${failed
                .map((failure) => `${failure.name} (${failure.error})`)
                .join(", ")}`,
            );
            const failedNames = new Set(failed.map((failure) => failure.name));
            setSelectedNames(
              new Set(
                selected.filter((name) => failedNames.has(name.toLowerCase())),
              ),
            );
            return;
          }

          onOpenChange(false);
        },
        onError: (error) => {
          toast.error(error.message);
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Download className="h-4 w-4 mr-1" />
          Import from SES
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import existing SES identities</DialogTitle>
          <DialogDescription>
            Add domains that are already verified in your AWS account. They keep
            their DKIM and MAIL FROM setup, so no DNS changes are needed.
            Deleting an imported domain in useSend keeps the identity in SES.
          </DialogDescription>
        </DialogHeader>

        {(regionQuery.data?.length ?? 0) > 1 ? (
          <Select
            value={region}
            onValueChange={(value) => {
              setSelectedRegion(value);
              setSelectedNames(new Set());
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select region" />
            </SelectTrigger>
            <SelectContent>
              {regionQuery.data?.map((option) => (
                <SelectItem value={option} key={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        <div className="rounded-lg border max-h-80 overflow-y-auto">
          {regionQuery.isLoading || identitiesQuery.isLoading ? (
            <div className="flex justify-center py-8">
              <Spinner className="w-5 h-5" innerSvgClass="stroke-primary" />
            </div>
          ) : identitiesQuery.error ? (
            <p className="p-4 text-sm text-red">
              {identitiesQuery.error.message}
            </p>
          ) : identities.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              {region
                ? `No domain identities in ${region} that aren't in useSend yet.`
                : "SES is not set up for any region yet."}
            </p>
          ) : (
            <ul className="divide-y">
              <li className="flex items-center gap-3 px-4 py-2 bg-muted/30">
                <input
                  id="import-select-all"
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={allSelected}
                  onChange={toggleAll}
                />
                <label
                  htmlFor="import-select-all"
                  className="text-sm font-medium"
                >
                  Select all
                </label>
              </li>
              {identities.map((identity) => {
                const id = `import-${identity.name}`;
                return (
                  <li
                    key={identity.name}
                    className="flex items-center gap-3 px-4 py-2"
                  >
                    <input
                      id={id}
                      type="checkbox"
                      className="h-4 w-4 accent-primary"
                      checked={selectedNames.has(identity.name)}
                      onChange={() => toggleName(identity.name)}
                    />
                    <label htmlFor={id} className="flex-1 text-sm font-mono">
                      {identity.name}
                    </label>
                    <DomainStatusBadge status={identity.verificationStatus} />
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogFooter>
          <Button
            onClick={onImport}
            disabled={selected.length === 0}
            isLoading={importMutation.isPending}
          >
            Import
            {selected.length > 0 ? ` ${selected.length}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
