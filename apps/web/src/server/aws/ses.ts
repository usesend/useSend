import {
  SESv2Client,
  CreateEmailIdentityCommand,
  DeleteEmailIdentityCommand,
  GetEmailIdentityCommand,
  PutEmailIdentityMailFromAttributesCommand,
  SendEmailCommand,
  CreateConfigurationSetEventDestinationCommand,
  CreateConfigurationSetCommand,
  EventType,
  GetAccountCommand,
  CreateTenantResourceAssociationCommand,
  DeleteTenantResourceAssociationCommand,
  DeleteSuppressedDestinationCommand,
} from "@aws-sdk/client-sesv2";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { generateKeyPairSync } from "crypto";
import nodemailer from "nodemailer";
import { env } from "~/env";
import { getAwsCredentialOptions } from "~/server/aws/credentials";
import type { EmailContent } from "~/types";
import { logger } from "../logger/log";
import { buildHeaders } from "~/server/utils/email-headers";
import { parseFromAddress } from "~/server/utils/from-address";
import { addSesNoTrackToUnsubscribeLinks } from "~/server/utils/ses-tracking-html";

let accountId: string | undefined = undefined;

async function getAccountId(region: string) {
  if (accountId) {
    return accountId;
  }

  const stsClient = new STSClient({
    region: region,
    ...getAwsCredentialOptions(),
  });
  const command = new GetCallerIdentityCommand({});
  const response = await stsClient.send(command);
  accountId = response.Account;
  return accountId;
}

async function getIdentityArn(domain: string, region: string) {
  const accountId = await getAccountId(region);
  return `arn:aws:ses:${region}:${accountId}:identity/${domain}`;
}

function getSesClient(region: string) {
  return new SESv2Client({
    region: region,
    endpoint: env.AWS_SES_ENDPOINT,
    ...getAwsCredentialOptions(),
  });
}

function generateKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 1024, // Length of your key in bits
    publicKeyEncoding: {
      type: "spki", // Recommended to be 'spki' by the Node.js docs
      format: "pem",
    },
    privateKeyEncoding: {
      type: "pkcs8", // Recommended to be 'pkcs8' by the Node.js docs
      format: "pem",
    },
  });

  const base64PrivateKey = privateKey
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\n/g, "");

  const base64PublicKey = publicKey
    .replace("-----BEGIN PUBLIC KEY-----", "")
    .replace("-----END PUBLIC KEY-----", "")
    .replace(/\n/g, "");

  return { privateKey: base64PrivateKey, publicKey: base64PublicKey };
}

export async function addDomain(
  domain: string,
  region: string,
  sesTenantId?: string,
  dkimSelector: string = "usesend"
) {
  const sesClient = getSesClient(region);

  const { privateKey, publicKey } = generateKeyPair();
  const command = new CreateEmailIdentityCommand({
    EmailIdentity: domain,
    DkimSigningAttributes: {
      DomainSigningSelector: dkimSelector,
      DomainSigningPrivateKey: privateKey,
    },
  });
  const response = await sesClient.send(command);

  const emailIdentityCommand = new PutEmailIdentityMailFromAttributesCommand({
    EmailIdentity: domain,
    MailFromDomain: `mail.${domain}`,
  });

  const emailIdentityResponse = await sesClient.send(emailIdentityCommand);

  if (sesTenantId) {
    const tenantResourceAssociationCommand =
      new CreateTenantResourceAssociationCommand({
        TenantName: sesTenantId,
        ResourceArn: await getIdentityArn(domain, region),
      });

    const tenantResourceAssociationResponse = await sesClient.send(
      tenantResourceAssociationCommand
    );

    if (tenantResourceAssociationResponse.$metadata.httpStatusCode !== 200) {
      logger.error(
        { tenantResourceAssociationResponse },
        "Failed to associate domain with tenant"
      );
      throw new Error("Failed to associate domain with tenant");
    }
  }

  if (
    response.$metadata.httpStatusCode !== 200 ||
    emailIdentityResponse.$metadata.httpStatusCode !== 200
  ) {
    logger.error(
      { response, emailIdentityResponse },
      "Failed to create domain identity"
    );
    throw new Error("Failed to create domain identity");
  }

  return publicKey;
}

export async function deleteDomain(
  domain: string,
  region: string,
  sesTenantId?: string
) {
  const sesClient = getSesClient(region);

  if (sesTenantId) {
    try {
      const tenantResourceAssociationCommand =
        new DeleteTenantResourceAssociationCommand({
          TenantName: sesTenantId,
          ResourceArn: await getIdentityArn(domain, region),
        });

      const tenantResourceAssociationResponse = await sesClient.send(
        tenantResourceAssociationCommand
      );

      if (tenantResourceAssociationResponse.$metadata.httpStatusCode !== 200) {
        logger.error(
          { domain, region, sesTenantId, tenantResourceAssociationResponse },
          "[ses.deleteDomain] non-200 from DeleteTenantResourceAssociation"
        );
        throw new Error("Failed to delete tenant resource association");
      }
    } catch (error: any) {
      if (error?.name === "NotFoundException") {
        logger.warn(
          { domain, region, sesTenantId, errorName: error.name },
          "[ses.deleteDomain] tenant association already gone, continuing"
        );
      } else {
        logger.error(
          { err: error, domain, region, sesTenantId },
          "[ses.deleteDomain] DeleteTenantResourceAssociation failed"
        );
        throw error;
      }
    }
  }

  try {
    const command = new DeleteEmailIdentityCommand({
      EmailIdentity: domain,
    });
    const response = await sesClient.send(command);
    if (response.$metadata.httpStatusCode !== 200) {
      logger.error(
        { domain, region, response },
        "[ses.deleteDomain] non-200 from DeleteEmailIdentity"
      );
      return false;
    }
    return true;
  } catch (error: any) {
    if (error?.name === "NotFoundException") {
      logger.warn(
        { domain, region, errorName: error.name },
        "[ses.deleteDomain] identity already gone on SES, continuing"
      );
      return true;
    }
    logger.error(
      { err: error, domain, region },
      "[ses.deleteDomain] DeleteEmailIdentity failed"
    );
    throw error;
  }
}

export async function getDomainIdentity(domain: string, region: string) {
  const sesClient = getSesClient(region);
  const command = new GetEmailIdentityCommand({
    EmailIdentity: domain,
  });
  const response = await sesClient.send(command);
  return response;
}

export async function sendRawEmail({
  to,
  from,
  subject,
  replyTo,
  cc,
  bcc,
  text,
  html,
  attachments,
  region,
  configurationSetName,
  unsubUrl,
  isBulk,
  inReplyToMessageId,
  emailId,
  sesTenantId,
  headers,
}: Partial<EmailContent> & {
  region: string;
  configurationSetName: string;
  cc?: string[];
  bcc?: string[];
  replyTo?: string[];
  to?: string[];
  unsubUrl?: string;
  isBulk?: boolean;
  inReplyToMessageId?: string;
  emailId?: string;
}) {
  const sesClient = getSesClient(region);

  const parsedFrom = from ? parseFromAddress(from) : undefined;
  if (!parsedFrom) {
    throw new Error("From email is invalid");
  }

  const { message: messageStream } = await nodemailer
    .createTransport({ streamTransport: true })
    .sendMail({
      from: { name: parsedFrom.name, address: parsedFrom.address },
      to,
      subject,
      html: isBulk && html ? addSesNoTrackToUnsubscribeLinks(html) : html,
      attachments: attachments?.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content,
        encoding: "base64",
        ...(attachment.contentId && {
          cid: attachment.contentId,
          contentType: attachment.contentType,
          contentDisposition: "inline",
        }),
      })),
      text,
      replyTo,
      cc,
      bcc,
      headers: buildHeaders({
        emailId,
        headers,
        unsubUrl,
        isBulk,
        inReplyToMessageId,
      }),
    });

  const chunks = [];
  for await (const chunk of messageStream) {
    chunks.push(chunk);
  }
  const finalMessageData = Buffer.concat(chunks);

  const command = new SendEmailCommand({
    Content: {
      Raw: {
        Data: finalMessageData,
      },
    },
    ConfigurationSetName: configurationSetName,
    TenantName: sesTenantId ? sesTenantId : undefined,
  });

  try {
    const response = await sesClient.send(command);
    logger.info({ messageId: response.MessageId }, "Email sent!");
    return response.MessageId;
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : "UnknownError" },
      "Failed to send email"
    );
    // It's better to throw the original error or a new error with more context
    // throw new Error("Failed to send email");
    throw error;
  }
}

export async function getAccount(region: string) {
  const client = getSesClient(region);
  const input = new GetAccountCommand({});
  const response = await client.send(input);
  return response;
}

export async function addWebhookConfiguration(
  configName: string,
  topicArn: string,
  eventTypes: EventType[],
  region: string
) {
  const sesClient = getSesClient(region);

  const configSetCommand = new CreateConfigurationSetCommand({
    ConfigurationSetName: configName,
  });

  const configSetResponse = await sesClient.send(configSetCommand);

  if (configSetResponse.$metadata.httpStatusCode !== 200) {
    throw new Error("Failed to create configuration set");
  }

  const command = new CreateConfigurationSetEventDestinationCommand({
    ConfigurationSetName: configName, // required
    EventDestinationName: "usesend_destination", // required
    EventDestination: {
      Enabled: true,
      MatchingEventTypes: eventTypes,
      SnsDestination: {
        TopicArn: topicArn,
      },
    },
  });

  const response = await sesClient.send(command);
  return response.$metadata.httpStatusCode === 200;
}

/**
 * Remove email from AWS SES account-level suppression list
 * Returns true if successful or email wasn't suppressed, false on error
 */
export async function deleteFromSesSuppressionList(
  email: string,
  region: string
): Promise<boolean> {
  const sesClient = getSesClient(region);
  try {
    const command = new DeleteSuppressedDestinationCommand({
      EmailAddress: email,
    });
    await sesClient.send(command);
    logger.info({ region }, "Removed email from SES suppression list");
    return true;
  } catch (error: any) {
    // NotFoundException means email wasn't in SES suppression list - that's fine
    if (error.name === "NotFoundException") {
      logger.debug(
        { region },
        "Email not in SES suppression list (already removed or never added)"
      );
      return true;
    }
    logger.error(
      { region, errorName: error.name },
      "Failed to remove email from SES suppression list"
    );
    return false;
  }
}
