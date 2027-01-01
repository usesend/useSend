import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { deleteContactInContactBook } from "~/server/service/contact-service";
import { getContactBook } from "../../api-utils";
import { UnsendApiError } from "../../api-error";

const route = createRoute({
  operationId: "deleteContact",
  summary: "Delete a contact",
  security: bearerSecurity,
  method: "delete",
  path: "/v1/contactBooks/{contactBookId}/contacts/{contactId}",
  request: {
    params: z.object({
      contactBookId: z.string().openapi({
        param: {
          name: "contactBookId",
          in: "path",
        },
        example: "cuiwqdj74rygf74",
      }),
      contactId: z.string().openapi({
        param: {
          name: "contactId",
          in: "path",
        },
        example: "cuiwqdj74rygf74",
      }),
    }),
  },
  responses: {
    ...apiErrors,
    400: errorResponse("BadRequest"),
    404: errorResponse("NotFound"),
    200: {
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean() }),
        },
      },
      description: "Contact deleted successfully",
    },
  },
});

function deleteContactHandler(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;

    const contactBook = await getContactBook(c, team.id);
    const contactId = c.req.param("contactId");

    const deletedContact = await deleteContactInContactBook(
      contactId,
      contactBook.id,
      team.id,
    );

    if (!deletedContact) {
      throw new UnsendApiError({
        code: "NOT_FOUND",
        message: "Contact not found",
      });
    }

    return c.json({ success: true });
  });
}

export default deleteContactHandler;
