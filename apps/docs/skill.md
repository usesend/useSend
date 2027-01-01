---
name: usesend
description: Integrate useSend to send and track email, verify domains, manage contacts and campaigns, and validate signed webhook deliveries.
metadata:
  version: "1.0"
---

# useSend

Read the [API contract](https://docs.usesend.com/api-reference/openapi.json) for exact paths, schemas and status codes. The cloud REST base URL is `https://app.usesend.com/api`. For self-hosted REST requests use the instance origin followed by `/api`. The TypeScript and Python SDKs take the origin alone. Go's `WithBaseURL` requires the `/api/v1` suffix, for example `https://mail.example.com/api/v1`.

## Access and setup

- Ask a team admin to provision an API key in [Developer Settings](https://app.usesend.com/dev-settings/api-keys). Keep it server-side in `USESEND_API_KEY`. Send `Authorization: Bearer <key>`. Never put the secret in logs or client code.
- `SENDING` permits only `POST /v1/emails` and `POST /v1/emails/batch`. Other operations require `FULL`. Domain restrictions still apply. Check credentials and permissions on 401 or 403.
- Use a verified sending domain. With an unrestricted `FULL` key, create a domain using `POST /v1/domains` with `name` and a configured SES `region`. Have the DNS owner publish the returned records, then `PUT /v1/domains/{id}/verify`. Check `GET /v1/domains/{id}` for `SUCCESS` or inspect `verificationError` and record statuses.

## Send and verify

1. Confirm the intended recipients before sending real mail. Supply `from`, `to`, `subject` or `templateId`, and at least one of `text` or `html` even with a template. Reserved headers and unsafe values are filtered. Use UTC timestamps ending in `Z` for scheduling.
2. With [Node.js](https://docs.usesend.com/get-started/nodejs.md), call `await usesend.emails.send(payload, { idempotencyKey })` and check both `error` and `data?.emailId`. Only single and batch sends accept `Idempotency-Key`. Use a distinct key per team and logical send or batch. Retry an unchanged request with the same key within 24 hours. On 409, wait for an in-flight request or resolve the body mismatch. On 429, honor `Retry-After`.
3. Check the dashboard or use a `FULL` key to inspect `emailEvents` at `GET /v1/emails/{emailId}`. Report delivery only after `DELIVERED`. Investigate `FAILED`, `SUPPRESSED` or bounces before considering another send.

## Contacts, campaigns and webhooks

- Contact books default to double opt-in. Check subscription status before sending a campaign. Contact upserts match by book and body email, even on the PUT route with a contact ID. Campaigns need `content` or `html` with an unsubscribe placeholder. Confirm the audience and timing before scheduling.
- A team admin manages [webhooks](https://docs.usesend.com/guides/webhooks.md) in the dashboard. Use the endpoint signing secret with `Webhooks.constructEvent` on the original request body and headers. Reject missing, invalid or stale signatures, deduplicate by call ID and respond within 10 seconds. **Test webhook** sends `webhook.test`. A bounce diagnostic can describe just one recipient.
- See the [documentation index](https://docs.usesend.com/llms.txt) for additional SDK, SMTP and self-hosting guides.
