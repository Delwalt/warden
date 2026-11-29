import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { CredentialService, type CredentialSet } from "../credentials/service";
import { MemoryOAuthStateStore, OAuthFlow } from "../oauth/service";
import { loadAppRegistry } from "./registry";

const definitionsDirectory = fileURLToPath(
  new URL("../../apps", import.meta.url),
);

describe("Google Calendar definition", () => {
  it("loads the Google Calendar catalog entry and every declared tool", async () => {
    const { registry, errors } = await loadAppRegistry(definitionsDirectory);

    expect(errors).toEqual([]);
    expect(registry.getApp("google-calendar")).toMatchObject({
      id: "google-calendar",
      metadata: {
        name: "Google Calendar",
        description: "Read and manage events in Google Calendar.",
      },
      authentication: {
        type: "oauth2",
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scopes: ["https://www.googleapis.com/auth/calendar"],
        authorizationParams: { access_type: "offline", prompt: "consent" },
        redirectUri: "http://localhost:3000/api/oauth/callback",
      },
    });
    expect(
      registry.getApp("google-calendar")?.tools.map(({ name }) => name),
    ).toEqual([
      "google_calendar_list_calendars",
      "google_calendar_list_events",
      "google_calendar_get_event",
      "google_calendar_create_event",
      "google_calendar_update_event",
      "google_calendar_delete_event",
    ]);
  });

  it("expresses each Calendar API mapping in the definition", async () => {
    const definition = JSON.parse(
      await readFile(`${definitionsDirectory}/google-calendar.json`, "utf8"),
    ) as { tools: Array<{ name: string; execution: unknown }> };

    expect(
      Object.fromEntries(
        definition.tools.map((tool) => [tool.name, tool.execution]),
      ),
    ).toEqual({
      google_calendar_list_calendars: {
        method: "GET",
        url: "https://www.googleapis.com/calendar/v3/users/me/calendarList",
        headers: { Authorization: "Bearer {{auth}}" },
        query: {
          maxResults: "{{parameters.max_results}}",
          pageToken: "{{parameters.page_token}}",
        },
      },
      google_calendar_list_events: expect.objectContaining({
        method: "GET",
        url: "https://www.googleapis.com/calendar/v3/calendars/{{parameters.calendar_id}}/events",
        headers: { Authorization: "Bearer {{auth}}" },
        query: expect.objectContaining({
          singleEvents: "true",
          orderBy: "startTime",
        }),
      }),
      google_calendar_get_event: {
        method: "GET",
        url: "https://www.googleapis.com/calendar/v3/calendars/{{parameters.calendar_id}}/events/{{parameters.event_id}}",
        headers: { Authorization: "Bearer {{auth}}" },
      },
      google_calendar_create_event: expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer {{auth}}" },
      }),
      google_calendar_update_event: expect.objectContaining({
        method: "PATCH",
        headers: { Authorization: "Bearer {{auth}}" },
      }),
      google_calendar_delete_event: {
        method: "DELETE",
        url: "https://www.googleapis.com/calendar/v3/calendars/{{parameters.calendar_id}}/events/{{parameters.event_id}}",
        headers: { Authorization: "Bearer {{auth}}" },
      },
    });
  });

  it("uses the shared OAuth flow and stores credentials under the first Calendar connection", async () => {
    const { registry } = await loadAppRegistry(definitionsDirectory);
    const credentials = {
      store: vi.fn(),
      replace: vi.fn(),
      // Configured in the console, not connected: the client credentials are
      // saved beside the app, and the app's own record is still empty.
      load: vi.fn((appId: string) =>
        appId === "google-calendar:oauth-client"
          ? {
              type: "oauth2" as const,
              clientId: "calendar-client-id",
              clientSecret: "calendar-client-secret",
            }
          : null,
      ),
    } as unknown as CredentialService;
    const request = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "calendar-access-token",
          refresh_token: "calendar-refresh-token",
          expires_in: 3600,
        }),
        { status: 200 },
      ),
    );
    const flow = new OAuthFlow({
      registry,
      credentials,
      fetch: request,
      now: () => 10_000,
      stateStore: new MemoryOAuthStateStore(),
    });

    const authorization = flow.start("google-calendar");
    expect(authorization.origin).toBe("https://accounts.google.com");
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      client_id: "calendar-client-id",
      redirect_uri: "http://localhost:3000/api/oauth/callback",
      response_type: "code",
      scope: "https://www.googleapis.com/auth/calendar",
      access_type: "offline",
    });

    await flow.callback({
      state: authorization.searchParams.get("state")!,
      code: "provider-code",
    });
    // Stored under the connection's slug, not the app id: the first Calendar
    // connection is `google_calendar`, after the prefix of its tool names.
    expect(credentials.store).toHaveBeenCalledWith(
      "google_calendar",
      expect.objectContaining({
        type: "oauth2",
        accessToken: "calendar-access-token",
        refreshToken: "calendar-refresh-token",
      } satisfies Partial<CredentialSet>),
    );
    expect(request).toHaveBeenCalledWith(
      "https://oauth2.googleapis.com/token",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
