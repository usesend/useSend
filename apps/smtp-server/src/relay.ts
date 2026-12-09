export interface RelayEmailData {
  to?: string | string[];
  from?: string;
  subject?: string;
  text?: string;
  html?: string | false;
  replyTo?: string;
  cc?: string | string[];
  bcc?: string | string[];
  headers?: Record<string, string>;
  attachments?: Array<{
    filename: string;
    content: string;
  }>;
}

export interface RelayLogMetadata {
  recipientCount: number;
  toCount: number;
  ccCount: number;
  bccCount: number;
  attachmentCount: number;
}

function countAddresses(field?: string | string[]): number {
  if (!field) return 0;
  const values = Array.isArray(field) ? field : [field];
  return values
    .flatMap((entry) => entry.replace(/"[^"]*"/g, "").split(","))
    .map((entry) => entry.trim())
    .filter(Boolean).length;
}

export function summarizeEmailForLog(
  emailData: RelayEmailData,
): RelayLogMetadata {
  const toCount = countAddresses(emailData.to);
  const ccCount = countAddresses(emailData.cc);
  const bccCount = countAddresses(emailData.bcc);

  return {
    recipientCount: toCount + ccCount + bccCount,
    toCount,
    ccCount,
    bccCount,
    attachmentCount: emailData.attachments?.length ?? 0,
  };
}

export async function sendEmailToUseSend(
  emailData: RelayEmailData,
  apiKey: string,
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
) {
  try {
    const apiEndpoint = "/api/v1/emails";
    const url = new URL(apiEndpoint, baseUrl);
    console.log("Sending email to useSend API at:", url.href);

    const response = await fetchImpl(url.href, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(emailData),
    });

    if (!response.ok) {
      const errorData = await response.text();
      console.error("useSend API error response:", {
        status: response.status,
        error: errorData || "Unknown error from server",
        ...summarizeEmailForLog(emailData),
      });
      throw new Error(
        `Failed to send email: ${errorData || "Unknown error from server"}`,
      );
    }

    const responseData: unknown = await response.json();
    console.log("useSend API response:", responseData);
    return responseData;
  } catch (error) {
    if (error instanceof Error) {
      console.error("Error message:", error.message);
      throw new Error(`Failed to send email: ${error.message}`);
    } else {
      console.error("Unexpected error:", error);
      throw new Error("Failed to send email: Unexpected error occurred");
    }
  }
}
