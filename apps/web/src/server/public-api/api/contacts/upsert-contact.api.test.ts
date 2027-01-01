import { expect, it, vi } from "vitest";
import { getApp } from "~/server/public-api/hono";
import upsertContact from "~/server/public-api/api/contacts/upsert-contact";
import { addOrUpdateContact } from "~/server/service/contact-service";

vi.mock("~/server/public-api/auth", () => ({
  getTeamFromToken: async () => ({ id: 1, apiKey: { permission: "FULL" } }),
}));
vi.mock("~/server/public-api/rate-limit", () => ({
  enforceApiRateLimit: vi.fn(),
}));
vi.mock("~/server/db", () => ({
  db: { contactBook: { findUnique: async () => ({ id: "book" }) } },
}));
vi.mock("~/server/service/contact-service", () => ({
  addOrUpdateContact: vi.fn(async () => ({ id: "actual" })),
}));

it("keeps PUT matching by book and email with an arbitrary legacy path ID", async () => {
  const app = getApp();
  upsertContact(app);
  const body = { email: "subscriber@example.com" };
  const response = await app.request("/api/v1/contactBooks/book/contacts/x", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ contactId: "actual" });
  expect(addOrUpdateContact).toHaveBeenCalledWith("book", body, 1);
});
