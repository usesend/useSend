import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/db", () => ({
  db: {
    inboundEmail: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      findFirst: vi.fn().mockResolvedValue(null),
    },
  },
}));

import { db } from "~/server/db";
import {
  getInboundEmail,
  listInboundEmails,
} from "~/server/service/inbound-read-service";

const row = {
  id: 7,
  fromAddress: "guest@example.com",
  toAddresses: ["host@app.hireg.ai"],
  subject: "Accepted: Standup",
  receivedAt: new Date("2026-12-01T14:30:00.000Z"),
  calendarMethod: "REPLY",
  rsvpStatus: "accepted",
  rsvpAttendee: "guest@example.com",
  domain: { id: 2, name: "app.hireg.ai" },
  text: "hi",
  html: "<p>hi</p>",
  eventUid: "uid-1",
};

describe("listInboundEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.inboundEmail.findMany).mockResolvedValue([row] as never);
    vi.mocked(db.inboundEmail.count).mockResolvedValue(1);
  });

  it("returns the team's mail with API field names and pagination", async () => {
    const result = await listInboundEmails(1, { page: 1, limit: 20 });

    expect(db.inboundEmail.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { teamId: 1 },
        skip: 0,
        take: 20,
        orderBy: { receivedAt: "desc" },
      }),
    );
    expect(result.emails[0]).toEqual({
      id: 7,
      from: "guest@example.com",
      to: ["host@app.hireg.ai"],
      subject: "Accepted: Standup",
      receivedAt: new Date("2026-12-01T14:30:00.000Z"),
      domain: { id: 2, name: "app.hireg.ai" },
      calendarMethod: "REPLY",
      rsvpStatus: "accepted",
      rsvpAttendee: "guest@example.com",
    });
    expect(result.emails[0]).not.toHaveProperty("text");
    expect(result.pagination).toEqual({
      page: 1,
      limit: 20,
      totalCount: 1,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    });
  });

  it("filters by domainId when given", async () => {
    await listInboundEmails(1, { page: 1, limit: 20, domainId: 3 });
    expect(db.inboundEmail.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: 1, domainId: 3 } }),
    );
  });

  it("restricts a domain-scoped key to its own domain", async () => {
    await listInboundEmails(1, {
      page: 1,
      limit: 20,
      restrictedDomainId: 2,
    });
    expect(db.inboundEmail.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: 1, domainId: 2 } }),
    );
  });

  it("returns an empty page when a scoped key asks for another domain", async () => {
    const result = await listInboundEmails(1, {
      page: 1,
      limit: 20,
      domainId: 9,
      restrictedDomainId: 2,
    });
    expect(db.inboundEmail.findMany).not.toHaveBeenCalled();
    expect(result.emails).toEqual([]);
    expect(result.pagination.totalCount).toBe(0);
  });

  it("computes hasNext for later pages", async () => {
    vi.mocked(db.inboundEmail.count).mockResolvedValue(45);
    const result = await listInboundEmails(1, { page: 2, limit: 20 });
    expect(result.pagination).toMatchObject({
      totalPages: 3,
      hasNext: true,
      hasPrev: true,
    });
  });
});

describe("getInboundEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the message with text, html and eventUid", async () => {
    vi.mocked(db.inboundEmail.findFirst).mockResolvedValue(row as never);
    const result = await getInboundEmail(1, 7);
    expect(db.inboundEmail.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 7, teamId: 1 } }),
    );
    expect(result).toMatchObject({
      id: 7,
      text: "hi",
      html: "<p>hi</p>",
      eventUid: "uid-1",
      from: "guest@example.com",
    });
  });

  it("scopes a domain-restricted key to its domain", async () => {
    vi.mocked(db.inboundEmail.findFirst).mockResolvedValue(row as never);
    await getInboundEmail(1, 7, 2);
    expect(db.inboundEmail.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 7, teamId: 1, domainId: 2 } }),
    );
  });

  it("throws NOT_FOUND when the message is not visible to the key", async () => {
    vi.mocked(db.inboundEmail.findFirst).mockResolvedValue(null);
    await expect(getInboundEmail(1, 7, 2)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
