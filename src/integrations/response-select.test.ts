import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { appDefinitionSchema } from "../apps/schema";
import { DefinitionIntegration, decodedContent, selected } from "./definition";

// A repository listing arrived in Courier's context as nineteen kilobytes of avatar URLs and
// notification-email addresses, seven times in one conversation, for eight lines of answer.
// The operator noticed before we did: "the size of commits is too long, you should ask for
// the shorter version."

async function giteaApp() {
  return appDefinitionSchema.parse(
    JSON.parse(await readFile("apps/gitea.json", "utf8")),
  );
}

/** One repository as Gitea actually sends it, trimmed to the shape that matters here. */
const giteaRepo = {
  id: 9,
  name: "site",
  full_name: "personal/site",
  private: true,
  language: "TypeScript",
  size: 3584,
  open_issues_count: 0,
  default_branch: "main",
  updated_at: "2026-09-10T04:37:44Z",
  html_url: "https://git.octo.cv/personal/site",
  description: null,
  owner: {
    id: 1,
    login: "personal",
    email: "personal@noreply.git.octo.cv",
    avatar_url: "https://git.octo.cv/avatars/4444ba69faa9240d7ec86ed0",
    followers_count: 0,
    is_admin: false,
  },
  permissions: { admin: true, push: true, pull: true },
  internal_tracker: { enable_time_tracker: true },
  ssh_url: "git@git.octo.cv:personal/site.git",
  clone_url: "https://git.octo.cv/personal/site.git",
};

describe("narrowing a provider's response", () => {
  it("keeps the named paths, keyed by path so a nested name cannot collide", () => {
    expect(
      selected([giteaRepo], {
        fields: ["full_name", "owner.login", "language"],
      }),
    ).toEqual([
      {
        full_name: "personal/site",
        "owner.login": "personal",
        language: "TypeScript",
      },
    ]);
  });

  it("leaves out a field the provider did not send rather than sending null", () => {
    // `description` is null here, which is a value; `stars` was never sent, which is not.
    const [only] = selected([giteaRepo], {
      fields: ["name", "description", "stars"],
    }) as Record<string, unknown>[];
    expect(only).toEqual({ name: "site", description: null });
    expect("stars" in only).toBe(false);
  });

  it("narrows the array inside an envelope and keeps the envelope", () => {
    expect(
      selected(
        {
          kind: "calendar#events",
          nextPageToken: "x",
          items: [{ id: "e1", etag: "junk" }],
        },
        { items: "items", fields: ["id"] },
      ),
    ).toEqual({
      kind: "calendar#events",
      nextPageToken: "x",
      items: [{ id: "e1" }],
    });
  });

  it("passes a body through when it is not the shape the definition assumed", () => {
    // A definition asking for fields of a number is a mistake in the definition; swallowing
    // the response would hide it.
    expect(selected(42, { fields: ["name"] })).toBe(42);
    expect(
      selected({ items: "not an array" }, { items: "items", fields: ["id"] }),
    ).toEqual({
      items: "not an array",
    });
  });

  it("passes everything through when a definition asks for nothing", () => {
    expect(selected([giteaRepo], undefined)).toEqual([giteaRepo]);
  });

  it("shrinks a real gitea_list_repos response through the app definition", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([giteaRepo, giteaRepo, giteaRepo]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const integration = new DefinitionIntegration(await giteaApp(), {
      fetch: request,
    });

    const result = await integration.execute(
      "gitea_list_repos",
      { limit: 20 },
      { type: "bearer", token: "t" } as never,
    );

    expect(result.ok).toBe(true);
    const before = JSON.stringify([giteaRepo, giteaRepo, giteaRepo]).length;
    const after = JSON.stringify(result.ok ? result.data : null).length;
    expect(after).toBeLessThan(before / 2);
    // The fields Courier actually read survive; the avatar URL and notification address do not.
    const body = JSON.stringify(result.ok ? result.data : null);
    expect(body).toContain("personal/site");
    expect(body).toContain("TypeScript");
    expect(body).not.toContain("avatar_url");
    expect(body).not.toContain("noreply.git.octo.cv");
    expect(body).not.toContain("ssh_url");
  });
});

describe("file contents", () => {
  const b64 = (text: string) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(text)));

  it("hands a text file over decoded, including multi-byte characters", () => {
    const source = "def hello():\n    return 'héllo → world'\n";
    expect(
      decodedContent({
        path: "a.py",
        encoding: "base64",
        content: b64(source),
      }),
    ).toEqual({ path: "a.py", encoding: "utf-8", content: source });
  });

  it("accepts base64 wrapped across lines, as GitHub sends it", () => {
    const wrapped = b64("x".repeat(120)).replace(/(.{60})/g, "$1\n");
    expect(
      decodedContent({ encoding: "base64", content: wrapped }),
    ).toMatchObject({
      content: "x".repeat(120),
    });
  });

  it("leaves a binary file, and anything else, as it came", () => {
    const png = {
      encoding: "base64",
      content: btoa("\x89PNG\r\n\x1a\n\x00\x00"),
    };
    expect(decodedContent(png)).toBe(png);
    const listing = [{ encoding: "base64", content: "aGk=" }];
    expect(decodedContent(listing)).toBe(listing);
    expect(decodedContent(null)).toBe(null);
  });
});
