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

const ALLOWLISTED_API_ERROR_CODES = new Set([
  "BAD_REQUEST",
  "FORBIDDEN",
  "INTERNAL_SERVER_ERROR",
  "NOT_FOUND",
  "NOT_UNIQUE",
  "RATE_LIMITED",
  "UNAUTHORIZED",
  "METHOD_NOT_ALLOWED",
]);

function statusToErrorCode(status: number): string {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 405:
      return "METHOD_NOT_ALLOWED";
    case 409:
      return "NOT_UNIQUE";
    case 429:
      return "RATE_LIMITED";
    default:
      return status >= 500 ? "INTERNAL_SERVER_ERROR" : "API_ERROR";
  }
}

export function extractAllowlistedErrorCode(
  responseBody: string,
  status: number,
): string {
  try {
    const parsed: unknown = JSON.parse(responseBody);
    const code =
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof (parsed as { error?: unknown }).error === "object" &&
      (parsed as { error?: unknown }).error !== null &&
      "code" in ((parsed as { error: Record<string, unknown> }).error)
        ? (parsed as { error: { code?: unknown } }).error.code
        : undefined;

    if (typeof code === "string" && ALLOWLISTED_API_ERROR_CODES.has(code)) {
      return code;
    }
  } catch {
    // Non-JSON error body; fall back to HTTP status mapping.
  }

  return statusToErrorCode(status);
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
      const errorBody = await response.text();
      const errorCode = extractAllowlistedErrorCode(errorBody, response.status);
      console.error("useSend API error response:", {
        status: response.status,
        errorCode,
        ...summarizeEmailForLog(emailData),
      });
      throw new Error(
        `useSend API rejected email (status ${response.status}, code ${errorCode})`,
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
