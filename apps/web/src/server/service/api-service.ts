import { ApiPermission } from "@prisma/client";
import { db } from "../db";
import { randomBytes } from "crypto";
import { smallNanoid } from "../nanoid";
import { createSecureHash, verifySecureHash } from "../crypto";
import { logger } from "../logger/log";
import { env } from "~/env";

export async function addApiKey({
  name,
  permission,
  teamId,
  actorUserId,
  domainId,
}: {
  name: string;
  permission: ApiPermission;
  teamId: number;
  actorUserId?: number;
  domainId?: number;
}) {
  try {
    // Validate domain ownership if domainId is provided
    if (domainId !== undefined) {
      const domain = await db.domain.findUnique({
        where: { 
          id: domainId,
          teamId: teamId 
        },
        select: { id: true },
      });
      
      if (!domain) {
        throw new Error("DOMAIN_NOT_FOUND");
      }
    }

    const clientId = smallNanoid(10);
    const token = randomBytes(16).toString("hex");
    const hashedToken = await createSecureHash(token);

    const apiKey = `us_${clientId}_${token}`;

    const data = {
      name,
      permission,
      teamId,
      domainId,
      tokenHash: hashedToken,
      partialToken: `${apiKey.slice(0, 6)}...${apiKey.slice(-3)}`,
      clientId,
    };
    if (!env.NEXT_PUBLIC_IS_CLOUD) {
      await db.apiKey.create({ data });
      return apiKey;
    }

    await db.$transaction(async (tx) => {
      const key = await tx.apiKey.create({ data, select: { id: true } });
      await tx.teamAction.create({
        data: {
          teamId,
          action: "ALERT",
          actor: actorUserId === undefined ? "system" : `user:${actorUserId}`,
          reason: `Created API key #${key.id}`,
          details: { scope: "apiKey", apiKeyId: key.id, permission },
        },
      });
    });
    return apiKey;
  } catch (error) {
    if (!(error instanceof Error && error.message === "DOMAIN_NOT_FOUND")) {
      logger.error({ err: error }, "Error adding API key");
    }

    throw error;
  }
}

export async function getTeamAndApiKey(apiKey: string) {
  const [, clientId, token] = apiKey.split("_");

  if (!clientId || !token) {
    return null;
  }

  const apiKeyRow = await db.apiKey.findUnique({
    where: {
      clientId,
    },
    include: {
      domain: {
        select: { id: true, name: true },
      },
    },
  });

  if (!apiKeyRow) {
    return null;
  }

  try {
    const isValid = await verifySecureHash(token, apiKeyRow.tokenHash);
    if (!isValid) {
      return null;
    }

    const team = await db.team.findUnique({
      where: {
        id: apiKeyRow.teamId,
      },
    });

    return { team, apiKey: apiKeyRow };
  } catch (error) {
    logger.error({ err: error }, "Error verifying API key");
    return null;
  }
}

export async function updateApiKey({
  id,
  teamId,
  name,
  domainId,
}: {
  id: number;
  teamId: number;
  name?: string;
  domainId?: number | null;
}) {
  try {
    if (domainId !== undefined && domainId !== null) {
      const domain = await db.domain.findUnique({
        where: {
          id: domainId,
          teamId: teamId,
        },
        select: { id: true },
      });

      if (!domain) {
        throw new Error("DOMAIN_NOT_FOUND");
      }
    }

    return await db.apiKey.update({
      where: { id, teamId },
      data: {
        ...(name !== undefined && { name }),
        ...(domainId !== undefined && { domainId }),
      },
    });
  } catch (error) {
    if (!(error instanceof Error && error.message === "DOMAIN_NOT_FOUND")) {
      logger.error({ err: error }, "Error updating API key");
    }
    throw error;
  }
}

export async function deleteApiKey(id: number) {
  try {
    await db.apiKey.delete({
      where: {
        id,
      },
    });
  } catch (error) {
    logger.error({ err: error }, "Error deleting API key");
    throw error;
  }
}
