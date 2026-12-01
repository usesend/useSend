import { env } from "~/env";
import { logger } from "~/server/logger/log";
import {
  isTrustedSnsUrl,
  verifySnsMessageSignature,
} from "~/server/aws/sns-message-validator";
import {
  storeInboundNotification,
  type SesInboundNotification,
} from "~/server/service/inbound-email-service";
import { SnsNotificationMessage } from "~/types/aws-types";

export const dynamic = "force-dynamic";

/**
 * Receives SNS notifications from the SES inbound receipt rule. Subscription
 * confirmation and message delivery both come through this endpoint.
 */
export async function POST(req: Request) {
  if (!env.SES_INBOUND_TOPIC_ARN) {
    return Response.json(
      { data: "Inbound email is not configured" },
      { status: 503 },
    );
  }

  let data: SnsNotificationMessage;
  try {
    data = (await req.json()) as SnsNotificationMessage;
  } catch {
    return Response.json({ data: "Invalid payload" }, { status: 400 });
  }

  // Only the inbound topic is accepted, and the AWS signature must be valid.
  if (data.TopicArn !== env.SES_INBOUND_TOPIC_ARN) {
    logger.warn({ topicArn: data.TopicArn }, "Rejected inbound SNS topic");
    return Response.json({ data: "Unknown topic" }, { status: 401 });
  }

  const signatureOk = await verifySnsMessageSignature(data);
  if (!signatureOk) {
    logger.error(
      { messageId: data.MessageId, type: data.Type },
      "Rejected inbound SNS message with invalid signature",
    );
    return Response.json({ data: "Invalid signature" }, { status: 401 });
  }

  if (data.Type === "SubscriptionConfirmation") {
    return confirmSubscription(data);
  }

  if (data.Type !== "Notification") {
    return Response.json({ data: "Ignored" });
  }

  let notification: SesInboundNotification;
  try {
    notification = JSON.parse(data.Message) as SesInboundNotification;
  } catch {
    // A malformed body will not succeed on retry, so acknowledge it.
    return Response.json({ data: "Invalid message body" });
  }

  if (notification.notificationType !== "Received") {
    return Response.json({ data: "Ignored" });
  }

  try {
    const result = await storeInboundNotification(notification);
    return Response.json({ data: result });
  } catch (e) {
    // Non-2xx makes SNS retry, which is wanted for transient S3 or DB errors.
    logger.error(
      { err: e, messageId: notification.mail?.messageId },
      "Failed to store inbound email",
    );
    return Response.json({ data: "Failed to store email" }, { status: 500 });
  }
}

async function confirmSubscription(message: SnsNotificationMessage) {
  const subscribeUrl = message.SubscribeURL;

  if (!subscribeUrl || !isTrustedSnsUrl(subscribeUrl, message.TopicArn)) {
    logger.warn({ subscribeUrl }, "Rejected untrusted SNS SubscribeURL");
    return Response.json({ data: "Invalid subscription URL" }, { status: 400 });
  }

  await fetch(subscribeUrl, {
    method: "GET",
    // The confirmation URL must stay on the AWS SNS host.
    redirect: "error",
  });

  logger.info({ topicArn: message.TopicArn }, "Confirmed inbound SNS subscription");
  return Response.json({ data: "Success" });
}
