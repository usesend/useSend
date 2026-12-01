import type { CalendarRsvp } from "@usesend/lib/src/webhook/webhook-events";

const PARTSTAT_TO_STATUS: Record<string, CalendarRsvp["status"]> = {
  ACCEPTED: "accepted",
  TENTATIVE: "tentative",
  DECLINED: "declined",
};

/** Joins RFC 5545 folded lines: a continuation line starts with a space or tab. */
function unfoldLines(ics: string): string[] {
  const lines: string[] = [];
  for (const raw of ics.split(/\r?\n/)) {
    if (raw.length === 0) continue;
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += raw.slice(1);
    } else {
      lines.push(raw);
    }
  }
  return lines;
}

/**
 * Reads an invitation reply (METHOD:REPLY) from a text/calendar part and
 * returns the attendee's answer. Returns null for anything else, such as a
 * new invitation (REQUEST) or a cancellation.
 */
export function parseCalendarRsvp(ics: string): CalendarRsvp | null {
  let method: string | null = null;
  let eventUid: string | null = null;
  let attendee: string | null = null;
  let partstat: string | null = null;

  for (const line of unfoldLines(ics)) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;

    const [name, ...params] = line.slice(0, colon).split(";");
    const value = line.slice(colon + 1).trim();
    const key = (name ?? "").trim().toUpperCase();

    if (key === "METHOD" && method === null) {
      method = value.toUpperCase();
    } else if (key === "UID" && eventUid === null) {
      eventUid = value;
    } else if (key === "ATTENDEE" && partstat === null) {
      const param = params.find((p) =>
        p.trim().toUpperCase().startsWith("PARTSTAT="),
      );
      if (param) {
        partstat = param.split("=")[1]?.trim().toUpperCase() ?? null;
        attendee = value.replace(/^mailto:/i, "");
      }
    }
  }

  if (method !== "REPLY" || !partstat) return null;

  const status = PARTSTAT_TO_STATUS[partstat];
  if (!status) return null;

  return { method, status, eventUid, attendee };
}
