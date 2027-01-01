import { type SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { simpleParser } from "mailparser";
import { afterAll, describe, expect, it, vi } from "vitest";
import { db } from "~/server/db";
import sendBatch from "~/server/public-api/api/emails/batch-email";
import sendEmail from "~/server/public-api/api/emails/send-email";
import { getApp } from "~/server/public-api/hono";
import { addApiKey } from "~/server/service/api-service";
import { EmailQueueService } from "~/server/service/email-queue-service";
import { createTeam } from "~/test/factories/core";
import {
  inlineImage,
  inlineImageHtml,
  inlineImageText,
  ordinaryPdf,
} from "~/test/fixtures/inline-attachments";
import {
  closeIntegrationConnections,
  integrationEnabled,
  resetDatabase,
  resetRedis,
} from "~/test/integration/helpers";

describe.skipIf(!integrationEnabled)(
  "inline attachments on the public API",
  () => {
    afterAll(async () => {
      await Promise.all(
        [
          ...EmailQueueService["transactionalWorker"].values(),
          ...EmailQueueService["marketingWorker"].values(),
        ].map((worker) => worker.close()),
      );
      await Promise.all(
        [
          ...EmailQueueService.transactionalQueue.values(),
          ...EmailQueueService.marketingQueue.values(),
        ].map((queue) => queue.close()),
      );
      await closeIntegrationConnections();
    });

    it("persists and delivers the same attachments for single and batch sends", async () => {
      const ses = vi
        .spyOn(SESv2Client.prototype, "send")
        .mockResolvedValueOnce({ MessageId: "synthetic-single-id" } as never)
        .mockResolvedValueOnce({ MessageId: "synthetic-batch-id" } as never);
      await resetDatabase();
      await resetRedis();
      const team = await createTeam({
        name: "Inline image tests",
        apiRateLimit: 20,
        freePlanAllowed: true,
      });
      const domain = await db.domain.create({
        data: {
          name: "example.com",
          teamId: team.id,
          publicKey: "test",
          status: "SUCCESS",
        },
      });
      const apiKey = await addApiKey({
        name: "synthetic",
        permission: "SENDING",
        domainId: domain.id,
        teamId: team.id,
      });
      const template = await db.template.create({
        data: {
          name: "Inline image template",
          teamId: team.id,
          subject: "Report",
          content: JSON.stringify({
            type: "doc",
            content: [{ type: "image", attrs: { src: "cid:banner" } }],
          }),
        },
      });
      await db.sesSetting.create({
        data: {
          region: domain.region,
          idPrefix: "test",
          topic: "test",
          callbackUrl: "http://localhost",
          configGeneral: "synthetic-config",
        },
      });

      await EmailQueueService.init();
      const queue = EmailQueueService.transactionalQueue.get(domain.region);
      if (!queue) throw new Error("Transactional queue did not initialize");
      await queue.pause();

      const app = getApp();
      sendEmail(app);
      sendBatch(app);
      const imageWithInferredType = {
        filename: inlineImage.filename,
        content: inlineImage.content,
        contentId: inlineImage.contentId,
      };
      const payload = {
        to: "reader@example.net",
        from: "sender@example.com",
        attachments: [imageWithInferredType, ordinaryPdf],
      };
      const single = await app.request("/api/v1/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...payload,
          subject: template.subject,
          html: inlineImageHtml,
          text: inlineImageText,
        }),
      });
      expect(single.status).toBe(200);
      const { emailId } = await single.json();

      const batch = await app.request("/api/v1/emails/batch", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([{ ...payload, templateId: template.id }]),
      });
      expect(batch.status).toBe(200);
      const {
        data: [{ emailId: batchId }],
      } = await batch.json();
      expect(batchId).not.toBe(emailId);

      const storedHtml = new Map<string, string>();
      for (const id of [emailId, batchId]) {
        const stored = await db.email.findUniqueOrThrow({ where: { id } });
        expect(JSON.parse(stored.attachments!)).toEqual([
          { ...imageWithInferredType, contentType: inlineImage.contentType },
          ordinaryPdf,
        ]);
        if (id === emailId) {
          expect(stored.html).toBe(inlineImageHtml);
        } else {
          expect(stored.html).toContain('src="cid:banner"');
        }
        storedHtml.set(id, stored.html!);
        expect((await queue.getJob(id))?.data.emailId).toBe(id);
      }

      await queue.resume();
      await vi.waitFor(
        async () => {
          expect(
            await db.email.count({
              where: {
                id: { in: [emailId, batchId] },
                sesEmailId: {
                  in: ["synthetic-single-id", "synthetic-batch-id"],
                },
                attachments: null,
              },
            }),
          ).toBe(2);
        },
        { timeout: 5_000 },
      );
      expect(ses).toHaveBeenCalledTimes(2);
      for (const [call] of ses.mock.calls) {
        const command = call as unknown as SendEmailCommand;
        const raw = Buffer.from(command.input.Content!.Raw!.Data!);
        const decoded = await simpleParser(raw, { skipImageLinks: true });
        const id = String(decoded.headers.get("x-usesend-email-id"));
        expect(storedHtml.has(id)).toBe(true);
        expect(decoded.html).toBe(storedHtml.get(id));
        if (id === emailId) expect(decoded.text).toBe(inlineImageText);
        expect(decoded.attachments).toMatchObject([
          { contentId: "<banner>", contentDisposition: "inline" },
          { filename: ordinaryPdf.filename, contentDisposition: "attachment" },
        ]);
      }
    }, 15_000);
  },
);
