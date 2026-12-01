import { PublicAPIApp } from "~/server/public-api/hono";
import { getInboundAttachment } from "~/server/service/inbound-read-service";

/**
 * Downloads one file attached to a received message. The response body is the
 * raw file, not JSON. Auth and domain restriction are applied by the app's
 * middleware, the same as for the other inbound routes.
 */
function getInboundAttachmentHandler(app: PublicAPIApp) {
  app.get("/v1/inbound/:id/attachments/:attachmentId", async (c) => {
    const team = c.var.team;
    const emailId = Number(c.req.param("id"));
    const attachmentId = Number(c.req.param("attachmentId"));

    if (!Number.isInteger(emailId) || !Number.isInteger(attachmentId)) {
      return c.json({ error: { code: "NOT_FOUND", message: "Inbound attachment not found" } }, 404);
    }

    const file = await getInboundAttachment(
      team.id,
      emailId,
      attachmentId,
      team.apiKey.domainId,
    );

    const safeName = file.filename.replace(/[\r\n"]/g, "_");
    return c.body(file.body, 200, {
      "Content-Type": file.contentType,
      "Content-Length": String(file.body.byteLength),
      "Content-Disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    });
  });
}

export default getInboundAttachmentHandler;
