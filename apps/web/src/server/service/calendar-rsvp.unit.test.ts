import { describe, expect, it } from "vitest";
import { parseCalendarRsvp } from "~/server/service/calendar-rsvp";

const reply = (partstat: string) =>
  [
    "BEGIN:VCALENDAR",
    "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
    "VERSION:2.0",
    "METHOD:REPLY",
    "BEGIN:VEVENT",
    "UID:abc123@google.com",
    "DTSTART:20261205T100000Z",
    "ORGANIZER;CN=Host:mailto:host@example.com",
    `ATTENDEE;PARTSTAT=${partstat};CN=Guest:mailto:guest@example.com`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

describe("parseCalendarRsvp", () => {
  it.each([
    ["ACCEPTED", "accepted"],
    ["TENTATIVE", "tentative"],
    ["DECLINED", "declined"],
  ] as const)("maps %s to %s", (partstat, status) => {
    expect(parseCalendarRsvp(reply(partstat))).toEqual({
      method: "REPLY",
      status,
      eventUid: "abc123@google.com",
      attendee: "guest@example.com",
    });
  });

  it("returns null for an invitation (METHOD:REQUEST)", () => {
    const ics = reply("NEEDS-ACTION").replace("METHOD:REPLY", "METHOD:REQUEST");
    expect(parseCalendarRsvp(ics)).toBeNull();
  });

  it("returns null when the attendee has not answered", () => {
    expect(parseCalendarRsvp(reply("NEEDS-ACTION"))).toBeNull();
  });

  it("joins folded lines before reading properties", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "METHOD:REPLY",
      "BEGIN:VEVENT",
      "UID:folded-uid-",
      " 999@example.com",
      "ATTENDEE;PARTSTAT=ACCEPTED:",
      " mailto:guest@example.com",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseCalendarRsvp(ics)).toMatchObject({
      status: "accepted",
      eventUid: "folded-uid-999@example.com",
    });
  });

  it("returns null for text that is not a calendar", () => {
    expect(parseCalendarRsvp("hello world")).toBeNull();
  });
});
