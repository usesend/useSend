import { Prisma } from "@prisma/client";
import { logger } from "~/server/logger/log";

const retryDelaysMs = [200, 600];
const connectionCodes = new Set(["P1017", "P1001", "P1002"]);

function prismaErrorCode(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return error.errorCode;
  }
}

/** Only for reads that are safe to repeat. The caller logs terminal failures. */
export async function withTransientDbRetry<T>(
  read: () => Promise<T>,
): Promise<T> {
  let code: string | undefined;
  for (let retries = 0; ; retries++) {
    let result: T;
    try {
      result = await read();
    } catch (error) {
      code = prismaErrorCode(error);
      const delay = retryDelaysMs[retries];
      if (delay === undefined || !code || !connectionCodes.has(code)) {
        throw error;
      }

      const jitter = Math.floor(Math.random() * 100);
      await new Promise((resolve) => setTimeout(resolve, delay + jitter));
      continue;
    }

    if (retries > 0) {
      logger.warn({ code, retries }, "Database read recovered after retry");
    }
    return result;
  }
}
