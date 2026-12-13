interface RelayEmailData {
  to?: string;
  from?: string;
  subject?: string;
  text?: string;
  html?: string | false;
  replyTo?: string;
  cc?: string;
  bcc?: string;
  headers?: Record<string, string>;
  attachments?: Array<{ filename: string; content: string }>;
}

export async function sendEmailToUseSend(
  emailData: RelayEmailData,
  apiKey: string,
  baseUrl: string,
  envelopeRecipientCount: number,
) {
  const counts = {
    envelopeRecipientCount,
    attachmentCount: emailData.attachments?.length ?? 0,
  };

  // Both API responses and fetch errors can echo message data or credentials.
  let response: Response;
  try {
    response = await fetch(new URL("/api/v1/emails", baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(emailData),
    });
    if (response.ok) await response.json();
    else await response.body?.cancel();
  } catch {
    console.error("useSend API request failed", counts);
    throw new Error("Failed to send email: useSend API request failed");
  }

  const metadata = { status: response.status, ...counts };
  if (!response.ok) {
    console.error("useSend API rejected email", metadata);
    throw new Error(
      `Failed to send email: useSend API returned ${response.status}`,
    );
  }
  console.log("Email sent successfully", metadata);
}
