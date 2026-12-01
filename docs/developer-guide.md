# useSend developer guide

This guide covers sending email (REST API, `usesend-js` SDK, SMTP), receiving email, calendar RSVP replies, webhooks, and the MCP server. Examples use the deployed instance `https://sendg.up.railway.app`. Replace it with your own base URL.

Placeholders used below:

| Placeholder | Meaning |
| --- | --- |
| `us_xxx` | An API key from **Dev settings → API keys** |
| `whsec_xxx` | A webhook signing secret, shown when you create a webhook |
| `app.hireg.ai` | A domain verified in **Domains** |

The sending address must belong to a verified domain. For example, `noreply@app.hireg.ai` works once `app.hireg.ai` is verified.

---

## 1. Authentication

Every API request needs an API key in the `Authorization` header:

```
Authorization: Bearer us_xxx
```

Keep keys server-side. Anyone with a key can send mail as your team.

---

## 2. REST API

Base path: `/api/v1`.

### Send an email

```bash
curl -X POST https://sendg.up.railway.app/api/v1/emails \
  -H "Authorization: Bearer us_xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "from": "noreply@app.hireg.ai",
    "to": ["user@example.com"],
    "subject": "Welcome",
    "html": "<p>Hello from useSend</p>",
    "text": "Hello from useSend"
  }'
```

Response:

```json
{ "emailId": "cmx4sh20b0001kk3goq9k1op6" }
```

Common fields:

| Field | Type | Notes |
| --- | --- | --- |
| `from` | string | Required. Address on a verified domain |
| `to` | string or string[] | Required |
| `subject` | string | Required unless `templateId` is set |
| `html` / `text` | string | At least one is needed unless using a template |
| `cc`, `bcc`, `replyTo` | string or string[] | Optional |
| `headers` | object | Custom headers |
| `attachments` | array | Each item has `filename` and content |
| `templateId`, `variables` | string, object | Send a dashboard template |
| `scheduledAt` | string | Schedule for later |

When `templateId` is set, the template's subject and body are used. `variables` fill `{{KEY}}` placeholders in both. The body depends on how the template was made:

- Templates built in the dashboard editor render from their editor content.
- Templates created as HTML (for example through `POST /api/v1/templates` or migrated from another provider) have no editor content. Their stored HTML is sent as-is, with `{{KEY}}` placeholders filled from `variables`.

Placeholders are matched exactly, so use `{{KEY}}`. Resend-style triple braces (`{{{KEY}}}`) leave stray `{` and `}` around the value.

### Get an email

```bash
curl https://sendg.up.railway.app/api/v1/emails/cmx4sh20b0001kk3goq9k1op6 \
  -H "Authorization: Bearer us_xxx"
```

The response includes `emailEvents`, for example `SENT` then `DELIVERED`, with SES delivery details.

### List emails

```bash
curl "https://sendg.up.railway.app/api/v1/emails?page=1&limit=20" \
  -H "Authorization: Bearer us_xxx"
```

Query parameters: `page`, `limit`, `startDate`, `endDate`, `domainId`.

### Send a batch

The body is an array of send requests, each with the same fields as a single send.

```bash
curl -X POST https://sendg.up.railway.app/api/v1/emails/batch \
  -H "Authorization: Bearer us_xxx" \
  -H "Content-Type: application/json" \
  -d '[
    { "from": "noreply@app.hireg.ai", "to": ["a@example.com"], "subject": "Hi A", "text": "Hello A" },
    { "from": "noreply@app.hireg.ai", "to": ["b@example.com"], "subject": "Hi B", "text": "Hello B" }
  ]'
```

### Cancel a scheduled email

```bash
curl -X POST https://sendg.up.railway.app/api/v1/emails/EMAIL_ID/cancel \
  -H "Authorization: Bearer us_xxx"
```

### Other endpoints

`/v1/domains`, `/v1/contactBooks`, `/v1/campaigns`, and `/v1/analytics/*` are documented in `apps/docs/api-reference/openapi.json`.

### Node.js (fetch)

```ts
const res = await fetch("https://sendg.up.railway.app/api/v1/emails", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.USESEND_API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    from: "noreply@app.hireg.ai",
    to: ["user@example.com"],
    subject: "Welcome",
    text: "Hello from useSend",
  }),
});
const { emailId } = await res.json();
```

---

## 3. SDK (`usesend-js`)

The official SDK is published as **`usesend-js`**. The README refers to a package named `usesend`, which is not on npm. Install `usesend-js`.

```bash
npm install usesend-js
```

### Send

```ts
import { UseSend } from "usesend-js";

const usesend = new UseSend(process.env.USESEND_API_KEY!, "https://sendg.up.railway.app");

const { data, error } = await usesend.emails.send({
  from: "noreply@app.hireg.ai",
  to: "user@example.com",
  subject: "Welcome",
  text: "Hello from the SDK",
});

if (error) throw new Error(JSON.stringify(error));
console.log(data.emailId);
```

The second argument is the base URL. Leave it out to use the default.

### Verify webhooks with the SDK

See [section 6](#6-webhooks) for the signature rules. With the SDK:

```ts
const webhooks = usesend.webhooks(process.env.USESEND_WEBHOOK_SECRET!);
const event = webhooks.constructEvent(rawBody, { headers: req.headers });
```

`constructEvent` checks the signature and the timestamp, then returns the typed event. Pass the raw body string, not parsed JSON.

---

## 4. SMTP

Use SMTP when an application or library only supports SMTP. The SMTP server forwards each message to the REST API, so the same rules apply: the sender must be on a verified domain.

### Connection settings

| Setting | Value |
| --- | --- |
| Host | Your SMTP host |
| Port | `587` or `2587` with STARTTLS. `465` or `2465` with implicit TLS |
| Username | `usesend` (set by `SMTP_AUTH_USERNAME`) |
| Password | Your API key (`us_xxx`) |
| Security | STARTTLS (`requireTLS: true`) |

The SMTP server reads these environment variables:

| Variable | Purpose |
| --- | --- |
| `USESEND_BASE_URL` | Base URL of the web app, for example `https://sendg.up.railway.app` |
| `SMTP_AUTH_USERNAME` | Username clients use. Defaults to `usesend` |
| `USESEND_API_KEY_PATH`, `USESEND_API_CERT_PATH` | TLS key and certificate files |

### Node.js (nodemailer)

```ts
import nodemailer from "nodemailer";

const transport = nodemailer.createTransport({
  host: "smtp.example.com",
  port: 587,
  requireTLS: true,
  auth: { user: "usesend", pass: process.env.USESEND_API_KEY },
});

await transport.sendMail({
  from: "noreply@app.hireg.ai",
  to: "user@example.com",
  subject: "Welcome",
  text: "Hello over SMTP",
});
```

### Python (smtplib)

```python
import smtplib
from email.message import EmailMessage

msg = EmailMessage()
msg["From"] = "noreply@app.hireg.ai"
msg["To"] = "user@example.com"
msg["Subject"] = "Welcome"
msg.set_content("Hello over SMTP")

with smtplib.SMTP("smtp.example.com", 587) as s:
    s.starttls()
    s.login("usesend", "us_xxx")
    s.send_message(msg)
```

### Test locally

```bash
cd apps/smtp-server
pnpm exec tsup
USESEND_BASE_URL=https://sendg.up.railway.app \
SMTP_AUTH_USERNAME=usesend \
node dist/server.js
```

The built-in TLS certificate is for local testing only. It may be rejected by some clients. Provide your own certificate with `USESEND_API_KEY_PATH` and `USESEND_API_CERT_PATH` for anything beyond testing.

---

## 5. Receiving email (inbound)

Inbound mail is stored when it arrives at an address on a verified domain. Mail is stored in the database and shown in the dashboard. A webhook is sent for each message (`email.received`).

### How it works

1. The domain's MX record points to Amazon SES inbound: `inbound-smtp.<region>.amazonaws.com`.
2. An SES receipt rule writes the raw message to an S3 bucket and sends a notification to an SNS topic.
3. SNS calls `POST /api/ses_inbound`. The app verifies the AWS signature, reads the raw message from S3, parses it, stores it, and sends webhooks.

### Setup

1. **Verify the domain** in **Domains** (for example `app.hireg.ai`).
2. **Create the S3 bucket and SNS topic** in the same region as SES.
3. **Create an SES receipt rule set** that is active in that region. The rule should cover your domain and use these actions:
   - S3 action: your bucket, prefix `inbound/`, with the SNS topic set as the notification topic
   - Scan enabled, so spam and virus verdicts are recorded
4. **Subscribe the SNS topic** to `https://YOUR_HOST/api/ses_inbound` (protocol `https`). The app confirms the subscription automatically.
5. **Set environment variables** on the web app:

   ```
   SES_INBOUND_BUCKET=your-bucket
   SES_INBOUND_TOPIC_ARN=arn:aws:sns:REGION:ACCOUNT:your-topic
   ```

6. **Point the MX record** of the domain at SES inbound:

   ```
   app.hireg.ai.  MX  10  inbound-smtp.ap-south-1.amazonaws.com.
   ```

> **Warning:** an MX record on a domain receives all mail for it. If the domain already receives mail elsewhere (for example Zoho or Google Workspace), that mail stops arriving at the old provider. Use a dedicated subdomain for inbound if you need to keep existing mail.

### What is stored

Each message stores the sender, recipients, subject, text and HTML bodies, the SES message ID, and calendar RSVP fields when present. Messages that fail the SES spam or virus check are dropped.

### Replies to sent email

useSend does not link a received message to the email it answers. The inbound record does not store the `In-Reply-To` or `References` headers, and nothing matches them to a sent email or a contact. So `email.received` cannot tell you which customer or sent email a reply belongs to.

To attribute replies per customer today, send each email with a reply address that encodes the customer, then route on `to` in the webhook. Any local part works on a domain that receives mail, so no code change is needed:

```bash
curl -X POST https://sendg.up.railway.app/api/v1/emails \
  -H "Authorization: Bearer us_xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "from": "noreply@app.hireg.ai",
    "replyTo": "reply-cust_123@app.hireg.ai",
    "to": ["customer@example.com"],
    "subject": "Your invoice",
    "text": "Reply to this email with questions."
  }'
```

When the customer replies, the `email.received` payload has `"to": ["reply-cust_123@app.hireg.ai"]`. Map that address to the customer in your system. Keep the local part to letters, digits, `-`, and `_`.

Threading by `In-Reply-To` or `References`, and linking replies to the sent `emailId`, are not supported yet.

### Reading received mail

- **Dashboard:** open **Inbound** in the sidebar. Click a row to read the message. HTML renders in a sandboxed frame.
- **API:** list and read received mail with the REST endpoints below. The `email.received` webhook still pushes each message as it arrives.

List received mail, newest first. The list omits bodies. Filter by domain with `domainId`:

```bash
curl "https://sendg.up.railway.app/api/v1/inbound?page=1&limit=20&domainId=2" \
  -H "Authorization: Bearer us_xxx"
```

Read one message, including `text` and `html`:

```bash
curl https://sendg.up.railway.app/api/v1/inbound/42 \
  -H "Authorization: Bearer us_xxx"
```

A key restricted to one domain only sees mail for that domain. Other messages return `404`.

Files attached to a message are stored by useSend. The read endpoint lists them in `attachments` (`id`, `filename`, `contentType`, `size`). Inline images in the HTML body are not listed. Download one file as raw bytes:

```bash
curl -OJ https://sendg.up.railway.app/api/v1/inbound/42/attachments/7 \
  -H "Authorization: Bearer us_xxx"
```

Up to 10 files are stored per message, each up to 20 MB. Larger or extra files are skipped, but the message is still stored.

---

## 6. Webhooks

### Create a webhook

In the dashboard, open **Webhooks**, add an endpoint URL, and pick the events. Copy the signing secret (`whsec_...`). It is shown when the webhook is created.

### Events

| Event | When it fires |
| --- | --- |
| `email.queued`, `email.sent`, `email.delivered` | Delivery lifecycle of a sent email |
| `email.delivery_delayed`, `email.bounced`, `email.complained` | Delivery problems |
| `email.failed`, `email.rejected`, `email.cancelled`, `email.suppressed` | Other outcomes |
| `email.opened`, `email.clicked` | Recipient engagement |
| `email.received` | Mail was received on a verified domain |
| `email.rsvp` | A received message is a calendar reply (accept, maybe, decline) |
| `contact.created`, `contact.updated`, `contact.deleted` | Contact changes |
| `domain.created`, `domain.verified`, `domain.updated`, `domain.deleted` | Domain changes |
| `webhook.test` | Sent when you test a webhook |

### Request headers

| Header | Value |
| --- | --- |
| `X-UseSend-Event` | Event type, for example `email.received` |
| `X-UseSend-Call` | Unique call ID. Use it to deduplicate |
| `X-UseSend-Timestamp` | Milliseconds since the epoch when the request was signed |
| `X-UseSend-Signature` | `v1=` followed by the hex HMAC |
| `X-UseSend-Retry` | `true` on retries |

### Signature

The signature is an HMAC-SHA256 of `timestamp + "." + body`, using the signing secret as the key:

```
v1=HEX(HMAC_SHA256(secret, "<X-UseSend-Timestamp>.<raw body>"))
```

Verify it on the **raw** body before parsing JSON. Reject requests whose timestamp is more than 5 minutes from the current time.

### Verify in Node.js (without the SDK)

```ts
import crypto from "node:crypto";

export function verifyUseSendWebhook(rawBody: string, headers: Headers, secret: string) {
  const timestamp = headers.get("x-usesend-timestamp");
  const signature = headers.get("x-usesend-signature");
  if (!timestamp || !signature) return false;

  // Reject old or replayed requests (5 minute window).
  if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) return false;

  const expected =
    "v1=" +
    crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

### Handler (Next.js App Router)

```ts
// app/api/usesend-webhook/route.ts
export async function POST(req: Request) {
  const rawBody = await req.text();

  if (!verifyUseSendWebhook(rawBody, req.headers, process.env.USESEND_WEBHOOK_SECRET!)) {
    return new Response("Invalid signature", { status: 401 });
  }

  const event = JSON.parse(rawBody);

  switch (event.type) {
    case "email.received":
      // store or route the message
      break;
    case "email.rsvp":
      // update the meeting attendee status
      break;
  }

  return new Response("ok");
}
```

### Handler with the SDK (Express)

```ts
import express from "express";
import { UseSend } from "usesend-js";

const usesend = new UseSend(process.env.USESEND_API_KEY!);
const webhooks = usesend.webhooks(process.env.USESEND_WEBHOOK_SECRET!);
const app = express();

app.post("/usesend-webhook", express.raw({ type: "application/json" }), (req, res) => {
  try {
    const event = webhooks.constructEvent(req.body, { headers: req.headers });
    if (event.type === "email.delivered") {
      console.log("delivered", event.data.id);
    }
    res.sendStatus(200);
  } catch {
    res.sendStatus(401);
  }
});
```

Respond with a `2xx` status once you have handled the event. Other responses are retried with backoff.

### `email.received` payload

```json
{
  "id": "clx...",
  "type": "email.received",
  "version": "2026-01-18",
  "createdAt": "2026-12-01T14:30:00.000Z",
  "teamId": 1,
  "attempt": 1,
  "data": {
    "id": 42,
    "domainId": 3,
    "from": "guest@example.com",
    "to": ["support@app.hireg.ai"],
    "subject": "Question about pricing",
    "receivedAt": "2026-12-01T14:29:58.000Z",
    "rsvp": null,
    "attachments": [
      { "id": 7, "filename": "resume.pdf", "contentType": "application/pdf", "size": 183422 }
    ]
  }
}
```

`attachments` is an empty array when the message has no files. Download a file with `GET /api/v1/inbound/{id}/attachments/{attachmentId}`.

Top-level fields: `id` is the webhook call ID (the same value as `X-UseSend-Call`), `type` is the event name, `createdAt` is when the event was created, `teamId` is the team that owns the webhook, and `attempt` counts delivery attempts starting at 1. `data` is the event-specific payload.

### `email.rsvp` payload

`email.rsvp` is sent in addition to `email.received`, and only for calendar replies. `rsvp` is always set.

```json
{
  "id": "clx...",
  "type": "email.rsvp",
  "version": "2026-01-18",
  "createdAt": "2026-12-01T14:30:00.000Z",
  "teamId": 1,
  "attempt": 1,
  "data": {
    "id": 43,
    "domainId": 3,
    "from": "guest@example.com",
    "to": ["host@app.hireg.ai"],
    "subject": "Accepted: Standup",
    "receivedAt": "2026-12-01T14:29:58.000Z",
    "rsvp": {
      "method": "REPLY",
      "status": "accepted",
      "eventUid": "standup-123@example.com",
      "attendee": "guest@example.com"
    }
  }
}
```

`rsvp.status` is one of `accepted`, `tentative`, or `declined`. Invitations and cancellations are not reported as RSVPs.

### Other payloads

Email, domain, and contact payloads are described in [`apps/docs/guides/webhooks.mdx`](../apps/docs/guides/webhooks.mdx).

---

## 7. Calendar RSVP

When someone responds to a calendar invitation sent to an address on a verified domain, the reply arrives as an email with a `text/calendar` part (`METHOD:REPLY`). useSend reads that part and records the answer.

What is captured:

| Field | Source |
| --- | --- |
| `status` | `PARTSTAT` of the replying `ATTENDEE`: `ACCEPTED`, `TENTATIVE`, `DECLINED` |
| `attendee` | Address of the person who replied |
| `eventUid` | `UID` of the event |
| `method` | Always `REPLY` for RSVPs |

Not captured: new invitations (`METHOD:REQUEST`) and cancellations. These are stored as ordinary inbound mail with `rsvp: null`.

To receive RSVPs, subscribe your webhook to `email.rsvp`. Use `email.received` if you want every message.

---

## 8. MCP server

The MCP server lets AI assistants and MCP clients call the useSend API as tools. It is hosted with the web app.

| Setting | Value |
| --- | --- |
| Endpoint | `https://sendg.up.railway.app/api/mcp` |
| Transport | MCP Streamable HTTP. The server is stateless and issues no session ID |
| Auth | `Authorization: Bearer us_xxx`, the same API key as the REST API |

Each tool call runs the matching REST endpoint with the same authentication, validation, and rate limits. If the API rejects a call, the tool result contains the API's error body and `isError` is `true`.

### Client configuration

Clients that take a remote server URL and headers use this format. Cursor's `mcp.json` is one example.

```json
{
  "mcpServers": {
    "usesend": {
      "url": "https://sendg.up.railway.app/api/mcp",
      "headers": { "Authorization": "Bearer us_xxx" }
    }
  }
}
```

### Tools

Each REST operation is one tool, generated from the public API's OpenAPI document. Tool names combine the HTTP method and path, for example `post_emails`, `get_emails_emailId`, and `get_templates_id`.

Each tool takes one JSON object. It combines the path parameters, the query parameters, and the request body fields. Path parameters are required.

The current tools cover:

| Area | Operations |
| --- | --- |
| Emails | Send, send batch, get, list, update, cancel scheduled |
| Domains | List, create, get, verify, delete |
| Contact books and contacts | Full CRUD, bulk create and delete |
| Campaigns | List, create, get, delete, schedule, pause, resume |
| Analytics | Email time series, reputation metrics |
| Templates | List, create, get, update, delete |
| Inbound | List received mail, get one message |

Webhooks, suppressions, and API key management are not exposed as tools yet.

### Example session

The server uses Server-Sent Events framing for responses. Each response is an `event: message` line followed by a `data:` line that holds the JSON-RPC response. MCP clients handle this for you. The raw HTTP calls below show the protocol.

Every request needs these headers:

```
Authorization: Bearer us_xxx
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2025-06-18
```

List the tools:

```bash
curl -X POST https://sendg.up.railway.app/api/mcp \
  -H "Authorization: Bearer us_xxx" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2025-06-18" \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }'
```

Send an email with the `post_emails` tool:

```bash
curl -X POST https://sendg.up.railway.app/api/mcp \
  -H "Authorization: Bearer us_xxx" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2025-06-18" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "post_emails",
      "arguments": {
        "from": "noreply@app.hireg.ai",
        "to": ["user@example.com"],
        "subject": "Welcome",
        "text": "Hello from MCP"
      }
    }
  }'
```

The tool result contains the same JSON that the REST endpoint returns, such as `{"emailId": "..."}`.

### Errors

| Case | Response |
| --- | --- |
| No key, or a wrong key | HTTP `401` with a `WWW-Authenticate` header |
| Unknown tool name | Tool result with `isError: true` |
| Missing path parameter | Tool result with `isError: true` and the parameter name |
| REST API rejects the request | Tool result with `isError: true` and the API's error body |

---

## 9. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `401` from the API | Missing or wrong `Authorization` header |
| `401` from `/api/mcp` | Missing or invalid Bearer key |
| MCP tool result has `isError: true` | The REST API rejected the call. Read the error body in the result |
| MCP tool is missing | It is not exposed yet. See the limits in section 8 |
| Send fails with a domain error | The `from` domain is not verified |
| Webhook signature check fails | Verifying parsed JSON instead of the raw body, or the wrong secret |
| Webhook timestamp rejected | Server clock is off by more than 5 minutes |
| `Invalid signature` on `/api/ses_inbound` | SNS message not from the configured topic |
| No inbound mail | MX record missing, receipt rule not active, or region mismatch |
| SMTP TLS handshake fails | Client does not support the server certificate. Provide your own certificate |
| Old callback URL shown in Admin → SES | The database label is stale. Sending and callbacks use the SNS subscription, which is correct |
