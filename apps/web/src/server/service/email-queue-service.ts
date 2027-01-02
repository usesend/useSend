import { Queue, UnrecoverableError, Worker } from "bullmq";
import { env } from "~/env";
import { EmailAttachment } from "~/types";
import { toEmailText } from "~/server/utils/email-content";
import { getConfigurationSetName } from "~/utils/ses-utils";
import { db } from "../db";
import { sendRawEmail } from "../aws/ses";
import { getRedis, BULL_PREFIX } from "../redis";
import { DEFAULT_QUEUE_OPTIONS } from "../queue/queue-constants";
import { logger } from "../logger/log";
import { parseMailboxes } from "~/server/utils/from-address";
import { createWorkerHandler, TeamJob } from "../queue/bullmq-context";
import { LimitService } from "./limit-service";
import {
  BUILT_IN_CONTACT_VARIABLES,
  replaceContactVariables,
} from "../utils/contact-variable-replacement";
// Notifications about limits are handled inside LimitService.

type QueueEmailJob = TeamJob<{
  subjectResolved?: true;
  emailId: string;
  timestamp: number;
  unsubUrl?: string;
  isBulk?: boolean;
  /** The body, when it isn't stored on the email (system emails). */
  content?: { text?: string; html?: string };
}>;

// A queued email is retried only when SES explicitly refused it for sending
// too fast: then SES definitely didn't accept it, so a retry can't send it
// twice. Anything else (a server error, a dropped connection, a timeout) may
// have been accepted already, and SES has no idempotency key, so it's still
// recorded as FAILED rather than risk a duplicate to the customer's recipient.
const EMAIL_MAX_ATTEMPTS = 3;
const EMAIL_BASE_BACKOFF_MS = 5_000;

const EMAIL_JOB_OPTIONS = {
  ...DEFAULT_QUEUE_OPTIONS,
  attempts: EMAIL_MAX_ATTEMPTS,
  // Jitter spreads retries out, so a throttled burst doesn't retry in lockstep.
  backoff: { type: "exponential", delay: EMAIL_BASE_BACKOFF_MS, jitter: 0.5 },
};

/** Marks the one failure the queue may retry: SES throttled the send. */
export class ThrottledSendError extends Error {
  constructor(readonly original: unknown) {
    super(
      `SES throttled the send: ${String((original as Error)?.message ?? original)}`,
    );
    this.name = "ThrottledSendError";
  }
}

/**
 * Only a throttled send goes back to the queue for a retry. Anything else
 * that escapes (e.g. SES accepted the email but saving that failed) must never
 * be retried: the retry would send the email again.
 */
async function executeEmailOnce(job: QueueEmailJob) {
  try {
    await executeEmail(job);
  } catch (error) {
    if (error instanceof ThrottledSendError) throw error;
    throw new UnrecoverableError(
      `[EmailQueueService]: not retried: ${(error as Error)?.message ?? String(error)}`,
    );
  }
}

/** SES refused the send for the account's send rate: it wasn't accepted. */
export function isThrottledSendError(error: any): boolean {
  const name = String(error?.name ?? error?.Code ?? "");
  return (
    name === "TooManyRequestsException" ||
    name === "ThrottlingException" ||
    name === "Throttling" ||
    error?.$metadata?.httpStatusCode === 429
  );
}

function createQueueAndWorker(region: string, quota: number, suffix: string) {
  const connection = getRedis();

  const queueName = `${region}-${suffix}`;

  const queue = new Queue(queueName, {
    connection,
    prefix: BULL_PREFIX,
    skipVersionCheck: true,
  });

  // TODO: Add team context to job data when queueing
  const worker = new Worker(queueName, createWorkerHandler(executeEmailOnce), {
    concurrency: quota,
    connection,
    prefix: BULL_PREFIX,
    skipVersionCheck: true,
  });

  return { queue, worker };
}

export class EmailQueueService {
  private static initialized = false;
  public static transactionalQueue = new Map<string, Queue<QueueEmailJob>>();
  private static transactionalWorker = new Map<string, Worker>();
  public static marketingQueue = new Map<string, Queue<QueueEmailJob>>();
  private static marketingWorker = new Map<string, Worker>();

  public static initializeQueue(
    region: string,
    quota: number,
    transactionalQuotaPercentage: number,
  ) {
    logger.info(
      { region },
      `[EmailQueueService]: Initializing queue for region`,
    );

    const transactionalQuota = Math.floor(
      (quota * transactionalQuotaPercentage) / 100,
    );
    const marketingQuota = quota - transactionalQuota;

    if (this.transactionalQueue.has(region)) {
      logger.info(
        { region, transactionalQuota },
        `[EmailQueueService]: Updating transactional quota for region`,
      );
      const transactionalWorker = this.transactionalWorker.get(region);
      if (transactionalWorker) {
        transactionalWorker.concurrency =
          transactionalQuota !== 0 ? transactionalQuota : 1;
      }
    } else {
      logger.info(
        { region, transactionalQuota },
        `[EmailQueueService]: Creating transactional queue for region`,
      );
      const { queue: transactionalQueue, worker: transactionalWorker } =
        createQueueAndWorker(
          region,
          transactionalQuota !== 0 ? transactionalQuota : 1,
          "transaction",
        );
      this.transactionalQueue.set(region, transactionalQueue);
      this.transactionalWorker.set(region, transactionalWorker);
    }

    if (this.marketingQueue.has(region)) {
      logger.info(
        { region, marketingQuota },
        `[EmailQueueService]: Updating marketing quota for region`,
      );
      const marketingWorker = this.marketingWorker.get(region);
      if (marketingWorker) {
        marketingWorker.concurrency = marketingQuota !== 0 ? marketingQuota : 1;
      }
    } else {
      logger.info(
        { region, marketingQuota },
        `[EmailQueueService]: Creating marketing queue for region`,
      );
      const { queue: marketingQueue, worker: marketingWorker } =
        createQueueAndWorker(
          region,
          marketingQuota !== 0 ? marketingQuota : 1,
          "marketing",
        );
      this.marketingQueue.set(region, marketingQueue);
      this.marketingWorker.set(region, marketingWorker);
    }
  }

  public static async queueEmail(
    emailId: string,
    teamId: number,
    region: string,
    transactional: boolean,
    unsubUrl?: string,
    delay?: number,
    content?: { text?: string; html?: string },
    subjectResolved?: true,
  ) {
    if (!this.initialized) {
      await this.init();
    }
    const queue = transactional
      ? this.transactionalQueue.get(region)
      : this.marketingQueue.get(region);
    const isBulk = !transactional;
    if (!queue) {
      throw new Error(`Queue for region ${region} not found`);
    }
    await queue.add(
      emailId,
      {
        emailId,
        timestamp: Date.now(),
        unsubUrl,
        isBulk,
        teamId,
        content,
        subjectResolved,
      },
      { jobId: emailId, delay, ...EMAIL_JOB_OPTIONS },
    );
  }

  /**
   * Efficiently queues multiple pre-defined email jobs using BullMQ's addBulk.
   * Jobs are grouped by region and type (transactional/marketing) before queuing.
   *
   * @param jobs - Array of job details to queue.
   * @returns A promise that resolves when all bulk additions are attempted.
   */
  public static async queueBulk(
    jobs: {
      emailId: string;
      teamId: number;
      region: string;
      transactional: boolean;
      unsubUrl?: string;
      delay?: number;
      timestamp?: number; // Optional: pass timestamp if needed for data
    }[],
  ): Promise<void> {
    if (jobs.length === 0) {
      logger.info("[EmailQueueService]: No jobs provided for bulk queue.");
      return;
    }

    if (!this.initialized) {
      await this.init();
    }

    logger.info(
      { count: jobs.length },
      `[EmailQueueService]: Starting bulk queue for jobs.`,
    );

    // Group jobs by region and type
    const groupedJobs = jobs.reduce(
      (acc, job) => {
        const key = `${job.region}-${job.transactional ? "transactional" : "marketing"}`;
        if (!acc[key]) {
          acc[key] = {
            queue: job.transactional
              ? this.transactionalQueue.get(job.region)
              : this.marketingQueue.get(job.region),
            region: job.region,
            transactional: job.transactional,
            jobDetails: [],
          };
        }
        acc[key]?.jobDetails.push(job);
        return acc;
      },
      {} as Record<
        string,
        {
          queue: Queue | undefined;
          region: string;
          transactional: boolean;
          jobDetails: typeof jobs;
        }
      >,
    );

    const bulkAddPromises: Promise<any>[] = [];

    for (const groupKey in groupedJobs) {
      const group = groupedJobs[groupKey];
      if (!group || !group.queue) {
        logger.error(
          { groupKey, count: group?.jobDetails?.length ?? 0 },
          `[EmailQueueService]: Queue not found for group during bulk add. Skipping jobs.`,
        );
        // Optionally: handle these skipped jobs (e.g., mark corresponding emails as failed)
        continue;
      }

      const queue = group.queue;
      const isBulk = !group.transactional;
      const bulkData = group.jobDetails.map((job) => ({
        name: job.emailId, // Use emailId as job name (matches single queue logic)
        data: {
          emailId: job.emailId,
          timestamp: job.timestamp ?? Date.now(),
          unsubUrl: job.unsubUrl,
          isBulk,
          teamId: job.teamId,
        },
        opts: {
          jobId: job.emailId, // Use emailId as jobId
          delay: job.delay,
          ...EMAIL_JOB_OPTIONS, // Retries a transient send failure
        },
      }));

      logger.info(
        { count: bulkData.length, queue: queue.name },
        `[EmailQueueService]: Adding jobs to queue`,
      );
      bulkAddPromises.push(
        queue.addBulk(bulkData).catch((error) => {
          logger.error(
            { err: error, queue: queue.name },
            `[EmailQueueService]: Failed to add bulk jobs to queue`,
          );
          // Optionally: handle bulk add failure (e.g., mark corresponding emails as failed)
        }),
      );
    }

    await Promise.allSettled(bulkAddPromises);
    logger.info(
      "[EmailQueueService]: Finished processing bulk queue requests.",
    );
  }

  public static async changeDelay(
    emailId: string,
    region: string,
    transactional: boolean,
    delay: number,
  ) {
    if (!this.initialized) {
      await this.init();
    }
    const queue = transactional
      ? this.transactionalQueue.get(region)
      : this.marketingQueue.get(region);
    if (!queue) {
      throw new Error(`Queue for region ${region} not found`);
    }

    const job = await queue.getJob(emailId);
    if (!job) {
      throw new Error(`Job ${emailId} not found`);
    }
    await job.changeDelay(delay);
  }

  public static async chancelEmail(
    emailId: string,
    region: string,
    transactional: boolean,
  ) {
    if (!this.initialized) {
      await this.init();
    }
    const queue = transactional
      ? this.transactionalQueue.get(region)
      : this.marketingQueue.get(region);
    if (!queue) {
      throw new Error(`Queue for region ${region} not found`);
    }

    const job = await queue.getJob(emailId);
    if (!job) {
      throw new Error(`Job ${emailId} not found`);
    }
    await job.remove();
  }

  public static async init() {
    const sesSettings = await db.sesSetting.findMany();
    for (const sesSetting of sesSettings) {
      this.initializeQueue(
        sesSetting.region,
        sesSetting.sesEmailRateLimit,
        sesSetting.transactionalQuota,
      );
    }
    this.initialized = true;
  }
}

async function executeEmail(job: QueueEmailJob) {
  logger.info(
    { emailId: job.data.emailId, elapsed: Date.now() - job.data.timestamp },
    `[EmailQueueService]: Executing email job`,
  );

  const email = await db.email.findUnique({
    where: { id: job.data.emailId },
  });

  const domain = email?.domainId
    ? await db.domain.findUnique({
        where: { id: email?.domainId },
      })
    : null;

  if (!email) {
    logger.info(
      { emailId: job.data.emailId },
      `[EmailQueueService]: Email not found, skipping`,
    );
    return;
  }

  const attachments: Array<EmailAttachment> = email.attachments
    ? JSON.parse(email.attachments)
    : [];

  logger.info({ domain }, `Domain`);

  const content = job.data.content;
  // SES click events would expose links from queue-only mail in logs and webhooks.
  const configurationSetName = await getConfigurationSetName(
    !content && (domain?.clickTracking ?? false),
    domain?.openTracking ?? false,
    domain?.region ?? env.AWS_DEFAULT_REGION,
  );

  if (!configurationSetName) {
    return;
  }

  logger.info({ emailId: email.id }, `[EmailQueueService]: Sending email`);
  const unsubUrl = job.data.unsubUrl;
  const isBulk = job.data.isBulk;

  const html = content ? content.html : (email.html ?? undefined);
  const text = content
    ? content.text
    : email.campaignId && email.html
      ? toEmailText(email.html)
      : email.text || undefined;
  let subject = email.subject;

  if (
    !job.data.subjectResolved &&
    email.campaignId &&
    email.contactId &&
    subject.includes("{{")
  ) {
    const contact = await db.contact.findUnique({
      where: { id: email.contactId },
      include: {
        contactBook: {
          select: { variables: true },
        },
      },
    });

    if (contact) {
      subject = replaceContactVariables(subject, contact, [
        ...BUILT_IN_CONTACT_VARIABLES,
        ...contact.contactBook.variables,
      ]);

      if (subject !== email.subject) {
        await db.email.update({
          where: { id: email.id },
          data: { subject },
        });
      }
    }
  }

  let inReplyToMessageId: string | undefined = undefined;

  if (email.inReplyToId) {
    const replyEmail = await db.email.findUnique({
      where: {
        id: email.inReplyToId,
      },
    });

    if (replyEmail && replyEmail.sesEmailId) {
      inReplyToMessageId = replyEmail.sesEmailId;
    }
  }

  try {
    // Check limits right before sending (cloud-only)
    const recipients = parseMailboxes([
      ...email.to,
      ...(email.cc ?? []),
      ...(email.bcc ?? []),
    ]);
    const limitCheck = await LimitService.checkEmailLimit(
      email.teamId,
      recipients,
      {
        id: email.id,
        // Mailboxes as Nodemailer will send them, not array entries.
        recipients: recipients.length,
      },
    );
    logger.info({ limitCheck }, `[EmailQueueService]: Limit check`);
    if (limitCheck.isLimitReached) {
      await db.emailEvent.create({
        data: {
          emailId: email.id,
          status: "FAILED",
          data: {
            error: "Email sending limit reached",
            reason: limitCheck.reason,
            limit: limitCheck.limit,
          },
          teamId: email.teamId,
        },
      });
      await db.email.update({
        where: { id: email.id },
        data: { latestStatus: "FAILED" },
      });
      return;
    }

    const customHeaders = email.headers ? JSON.parse(email.headers) : undefined;

    const messageId = await sendRawEmail({
      to: email.to,
      from: email.from,
      subject,
      replyTo: email.replyTo ?? undefined,
      bcc: email.bcc,
      cc: email.cc,
      text,
      html,
      region: domain?.region ?? env.AWS_DEFAULT_REGION,
      configurationSetName,
      attachments: attachments.length > 0 ? attachments : undefined,
      unsubUrl,
      isBulk,
      inReplyToMessageId,
      emailId: email.id,
      sesTenantId: domain?.sesTenantId,
      headers: customHeaders,
    });

    logger.info(
      { emailId: email.id, sesEmailId: messageId },
      `[EmailQueueService]: Email sent`,
    );

    // Delete attachments and headers after sending the email. A body that
    // came with the job isn't stored on the email, so it isn't written back.
    await db.email.update({
      where: { id: email.id },
      data: {
        sesEmailId: messageId,
        ...(content ? {} : { text }),
        attachments: null,
        headers: null,
      },
    });
  } catch (error: any) {
    const attempt = job.attemptsMade + 1;
    const attempts = job.opts.attempts ?? 1;

    // A transient send failure is thrown back to the queue while the job has
    // attempts left, so the queue retries the email after its backoff. The
    // email is recorded as FAILED only when the error is terminal or this was
    // the last attempt.
    if (isThrottledSendError(error) && attempt < attempts) {
      logger.warn(
        { emailId: email.id, attempt, attempts, err: error },
        `[EmailQueueService]: SES throttled the send, the queue will retry the email`,
      );
      throw new ThrottledSendError(error);
    }

    await db.emailEvent.create({
      data: {
        emailId: email.id,
        status: "FAILED",
        data: {
          error: error.toString(),
        },
        teamId: email.teamId,
      },
    });
    await db.email.update({
      where: { id: email.id },
      data: { latestStatus: "FAILED" },
    });
  }
}
