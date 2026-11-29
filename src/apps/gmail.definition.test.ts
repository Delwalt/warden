import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAppRegistry } from "./registry";

describe("Gmail definition", () => {
  it("loads the complete Gmail OAuth and tool contract from its JSON definition", async () => {
    const { registry, errors } = await loadAppRegistry(
      resolve(process.cwd(), "apps"),
    );

    expect(errors).toEqual([]);
    expect(registry.getApp("gmail")).toEqual({
      id: "gmail",
      metadata: {
        name: "Gmail",
        description: "Search, read, draft, send, and organize Gmail messages.",
        icon: "mail",
        version: "v1",
        homepage: "https://developers.google.com/workspace/gmail/api",
      },
      toolPrefix: "gmail_",
      authentication: {
        type: "oauth2",
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scopes: ["https://www.googleapis.com/auth/gmail.modify"],
        // Without access_type=offline Google returns no refresh token, and the
        // connection dies an hour after every Connect.
        authorizationParams: { access_type: "offline", prompt: "consent" },
        redirectUri: "http://localhost:3000/api/oauth/callback",
        revocationUrl: "https://oauth2.googleapis.com/revoke",
        pkce: false,
        tokenEndpointAuth: "client_secret_post",
        // Merged into prompt=consent, never replacing it: see OAuthFlow.start.
        accountChooser: { param: "prompt", value: "select_account" },
      },
      // Who a Gmail account is, so the card can say which mailbox acts and
      // the same one cannot be added twice.
      identity: {
        method: "GET",
        url: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
        headers: { Authorization: "Bearer {{auth}}" },
        show: "emailAddress",
        key: "emailAddress",
      },
      tools: expect.any(Array),
    });

    // Other registry-defined apps (Calendar, Slack) load from the same
    // directory; assert Gmail is present rather than that it is exclusive.
    expect(registry.listApps()).toContainEqual(
      expect.objectContaining({ id: "gmail" }),
    );
    const authorizationHeader = { Authorization: "Bearer {{auth}}" };
    expect(registry.getApp("gmail")?.tools).toMatchObject([
      {
        name: "gmail_search",
        execution: {
          method: "GET",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/messages",
          headers: authorizationHeader,
          query: {
            q: "{{parameters.query}}",
            maxResults: "{{parameters.maxResults}}",
            pageToken: "{{parameters.pageToken}}",
          },
        },
      },
      {
        name: "gmail_read",
        execution: {
          method: "GET",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/{{parameters.messageId}}",
          headers: authorizationHeader,
        },
      },
      {
        name: "gmail_get_attachment",
        execution: {
          method: "GET",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/{{parameters.messageId}}/attachments/{{parameters.attachmentId}}",
          headers: authorizationHeader,
        },
      },
      {
        name: "gmail_draft",
        execution: {
          method: "POST",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/drafts",
          headers: authorizationHeader,
          body: { message: { raw: "{{parameters.raw}}" } },
        },
      },
      {
        name: "gmail_send",
        execution: {
          method: "POST",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
          headers: authorizationHeader,
          body: { raw: "{{parameters.raw}}" },
        },
      },
      {
        name: "gmail_list_labels",
        execution: {
          method: "GET",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/labels",
          headers: authorizationHeader,
        },
      },
    ]);

    for (const tool of registry.getApp("gmail")?.tools ?? []) {
      expect(tool.description).not.toBe("");
      expect(registry.getTool(tool.name)).toEqual({ appId: "gmail", tool });
    }
  });
});
