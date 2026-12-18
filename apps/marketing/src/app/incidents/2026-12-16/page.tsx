import type { Metadata } from "next";
import UpdateLayout from "~/app/update/layout";
import Report from "./report.mdx";

const title =
  "Incident report: unauthorized account access (December 15–16, 2026) – useSend";
const description =
  "What happened during the December 15–16 useSend Cloud incident, how we responded, and what Cloud customers and self-hosted users should do.";
const url = "/incidents/2026-12-16";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: url },
  openGraph: { title, description, url, type: "article" },
  twitter: { title, description, card: "summary" },
};

export default function IncidentPage() {
  return (
    <UpdateLayout>
      <div className="space-y-4 [&_h2]:mt-8 [&_ul]:list-outside [&_ul]:pl-6 [&_ul]:space-y-2 [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2">
        <Report />
      </div>
    </UpdateLayout>
  );
}
