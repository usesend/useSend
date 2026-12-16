import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb, mockEnv } = vi.hoisted(() => ({
  mockEnv: { NEXT_PUBLIC_IS_CLOUD: true },
  mockDb: {
    apiKey: {
      create: vi.fn(),
      findUnique: vi.fn(),
    },
    teamAction: { create: vi.fn() },
    $transaction: vi.fn(),
    team: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));
vi.mock("~/env", () => ({ env: mockEnv }));

import { createSecureHash } from "~/server/crypto";
import { addApiKey, getTeamAndApiKey } from "~/server/service/api-service";

it("records the cloud API key id and creator without copying key material into the audit record", async () => {
  mockEnv.NEXT_PUBLIC_IS_CLOUD = true;
  mockDb.$transaction.mockImplementationOnce((run) => run(mockDb));
  mockDb.apiKey.create.mockResolvedValueOnce({ id: 42 });
  await addApiKey({
    name: "test key",
    teamId: 3,
    actorUserId: 7,
    permission: "SENDING",
  });
  expect(mockDb.teamAction.create).toHaveBeenCalledWith({
    data: {
      teamId: 3,
      action: "ALERT",
      actor: "user:7",
      reason: "Created API key #42",
      details: { scope: "apiKey", apiKeyId: 42, permission: "SENDING" },
    },
  });
});

it("creates self-hosted API keys without an audit record", async () => {
  mockEnv.NEXT_PUBLIC_IS_CLOUD = false;
  vi.clearAllMocks();
  await addApiKey({
    name: "test key",
    teamId: 3,
    actorUserId: 7,
    permission: "SENDING",
  });
  expect(mockDb.apiKey.create).toHaveBeenCalledOnce();
  expect(mockDb.$transaction).not.toHaveBeenCalled();
  expect(mockDb.teamAction.create).not.toHaveBeenCalled();
});

describe("getTeamAndApiKey", () => {
  beforeEach(() => {
    mockDb.apiKey.findUnique.mockReset();
    mockDb.team.findUnique.mockReset();
  });

  it("returns null without querying the database when the token has no client id", async () => {
    const result = await getTeamAndApiKey("not-a-usesend-token");

    expect(result).toBeNull();
    expect(mockDb.apiKey.findUnique).not.toHaveBeenCalled();
  });

  it("returns null without querying the database when the token has no secret", async () => {
    const result = await getTeamAndApiKey("us_onlyclientid");

    expect(result).toBeNull();
    expect(mockDb.apiKey.findUnique).not.toHaveBeenCalled();
  });

  it("returns null without querying the database when the client id is empty", async () => {
    const result = await getTeamAndApiKey("us__secret");

    expect(result).toBeNull();
    expect(mockDb.apiKey.findUnique).not.toHaveBeenCalled();
  });

  it("looks up the client id for an unknown but well-formed key", async () => {
    mockDb.apiKey.findUnique.mockResolvedValue(null);

    const result = await getTeamAndApiKey(`us_unknownclient_${"a".repeat(32)}`);

    expect(result).toBeNull();
    expect(mockDb.apiKey.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clientId: "unknownclient" } }),
    );
    expect(mockDb.team.findUnique).not.toHaveBeenCalled();
  });

  it("returns the team for a well-formed key that matches", async () => {
    const token = "b".repeat(32);
    const tokenHash = await createSecureHash(token);
    const apiKeyRow = { id: 7, teamId: 3, tokenHash, domainId: null };
    mockDb.apiKey.findUnique.mockResolvedValue(apiKeyRow);
    mockDb.team.findUnique.mockResolvedValue({ id: 3 });

    const result = await getTeamAndApiKey(`us_matchclient_${token}`);

    expect(mockDb.apiKey.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clientId: "matchclient" } }),
    );
    expect(result).toEqual({ team: { id: 3 }, apiKey: apiKeyRow });
  });
});
