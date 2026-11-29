import { describe, expect, it } from "vitest";
import { loadAppRegistry } from "./registry";

describe("Slack app definition", () => {
  it("loads Slack as a registry-defined OAuth application", async () => {
    const { registry, errors } = await loadAppRegistry("apps");

    expect(errors).toEqual([]);
    expect(registry.getApp("slack")).toMatchObject({
      id: "slack",
      metadata: { name: "Slack", version: "1.0.0" },
      authentication: {
        type: "oauth2",
        authorizationUrl: "https://slack.com/oauth/v2/authorize",
        tokenUrl: "https://slack.com/api/oauth.v2.access",
        scopes: ["channels:read", "channels:history", "chat:write"],
      },
    });
  });
});
