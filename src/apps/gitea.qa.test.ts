import { describe, expect, it, vi } from "vitest";
import { loadAppRegistry } from "./index";
import { DefinitionIntegration } from "../integrations/definition";
import type { RegisteredApp } from "./registry";

// The shipped Gitea connector.
//
// These assert what the definition *is*, not that Gitea is reachable: the real
// endpoints are probed against the live hub separately. What can go wrong here
// and nowhere else is the shaping — a path parameter that never gets
// substituted, a credential sent with the wrong scheme word, a destructive tool
// quietly present. All three are silent failures in production and loud here.

async function giteaApp(): Promise<RegisteredApp> {
  const { registry, errors } = await loadAppRegistry("./apps");
  expect(errors).toEqual([]);
  const app = registry.getApp("gitea");
  if (!app) throw new Error("gitea definition did not load");
  return app;
}

function integrationWith(app: RegisteredApp) {
  const fetchSpy = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
  const integration = new DefinitionIntegration(app, {
    fetch: fetchSpy as unknown as typeof globalThis.fetch,
  });
  return { integration, fetchSpy };
}

const CREDENTIALS = { type: "token" as const, token: "warden-pat" };

describe("the Gitea connector", () => {
  it("defines the ordinary development loop, and nothing that destroys unrecoverably", async () => {
    const names = (await giteaApp()).tools.map((tool) => tool.name).sort();

    expect(names).toEqual([
      "gitea_close_issue",
      "gitea_comment_issue",
      "gitea_create_issue",
      "gitea_create_pull",
      "gitea_delete_branch",
      "gitea_get_issue",
      "gitea_get_pull",
      "gitea_list_branches",
      "gitea_list_commits",
      "gitea_list_files",
      "gitea_list_issues",
      "gitea_list_pulls",
      "gitea_list_repos",
      "gitea_merge_pull",
      "gitea_read_file",
      "gitea_update_pull_branch",
    ]);

    // File mutation and branch creation happen in Courier's repository task. Warden
    // keeps only API actions the worktree boundary cannot perform.
    expect(names.join(" ")).not.toMatch(/create_file|write_file|delete_file/u);
    expect(names).not.toContain("gitea_create_branch");
    expect(names.join(" ")).not.toMatch(/repo_delete|delete_repo|force|purge/u);
    // Deletion is confined to branch cleanup, never files or a repository.
    for (const name of names.filter((n) => n.includes("delete")))
      expect(name).toBe("gitea_delete_branch");
  });

  it("makes merge available only behind Warden's intrinsic approval floor", async () => {
    const app = await giteaApp();
    expect(
      app.tools.find((tool) => tool.name === "gitea_merge_pull")?.approval,
    ).toBe("required");
    expect(
      new DefinitionIntegration(app)
        .getTools()
        .find((tool) => tool.name === "gitea_merge_pull")?._meta,
    ).toMatchObject({ "warden/approvalRequired": true });
  });

  it("can update a pull-request branch", async () => {
    const app = await giteaApp();
    const { integration, fetchSpy } = integrationWith(app);
    await integration.execute(
      "gitea_update_pull_branch",
      { owner: "acme", repo: "site", index: 4, style: "rebase" },
      CREDENTIALS,
    );
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://gitea.com/api/v1/repos/acme/site/pulls/4/update?style=rebase",
    );
    expect(init?.method).toBe("POST");
  });

  it("keeps pull-request base optional because it targets rather than writes it", async () => {
    const app = await giteaApp();
    const tool = app.tools.find(
      (candidate) => candidate.name === "gitea_create_pull",
    );
    expect(tool?.parameters.base?.required).toBe(false);
  });

  it("shapes the tools that carry a number, a branch name, or a fixed body", async () => {
    const app = await giteaApp();

    // A literal body, not a parameter: closing is the only state this tool sets,
    // so an approval card reading "close issue 12" cannot turn out to reopen one.
    {
      const { integration, fetchSpy } = integrationWith(app);
      await integration.execute(
        "gitea_close_issue",
        { owner: "acme", repo: "site", index: 12 },
        CREDENTIALS,
      );
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(String(url)).toBe(
        "https://gitea.com/api/v1/repos/acme/site/issues/12",
      );
      expect(init?.method).toBe("PATCH");
      expect(JSON.parse(String(init?.body))).toEqual({ state: "closed" });
    }

    // A branch name reaches the path as ONE segment, and DELETE still carries no
    // stray body. This assertion used to expect `branches/agent/tidy-up`, which froze
    // the bug: Gitea 1.25 routes `{branch}` as a single segment, so that URL matched
    // no route and answered "404 page not found" — every agent/ branch undeletable,
    // and the failure indistinguishable from a missing repository.
    {
      const { integration, fetchSpy } = integrationWith(app);
      await integration.execute(
        "gitea_delete_branch",
        { owner: "acme", repo: "site", branch: "agent/tidy-up" },
        CREDENTIALS,
      );
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(String(url)).toBe(
        "https://gitea.com/api/v1/repos/acme/site/branches/agent%2Ftidy-up",
      );
      expect(init?.method).toBe("DELETE");
      expect(init?.body).toBeUndefined();
    }
  });

  it("substitutes owner, repo and path into the request URL", async () => {
    const { integration, fetchSpy } = integrationWith(await giteaApp());

    await integration.execute(
      "gitea_read_file",
      { owner: "acme", repo: "site", path: "docs/README.md" },
      CREDENTIALS,
    );

    const [url] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://gitea.com/api/v1/repos/acme/site/contents/docs/README.md",
    );
    // A nested file path keeps its separators; encoding them would address a
    // file that does not exist.
    expect(String(url)).toContain("/contents/docs/README.md");
  });

  it("sends the credential as Gitea's scheme word, not Bearer", async () => {
    const { integration, fetchSpy } = integrationWith(await giteaApp());

    await integration.execute("gitea_list_repos", { limit: 5 }, CREDENTIALS);

    const [, init] = fetchSpy.mock.calls[0]!;
    expect(init.headers.Authorization).toBe("token warden-pat");
  });

  it("will not let a parameter rewrite the request into a different one", async () => {
    const { integration, fetchSpy } = integrationWith(await giteaApp());

    await integration.execute(
      "gitea_read_file",
      { owner: "acme", repo: "site", path: "a?ref=secret#x" },
      CREDENTIALS,
    );

    const url = new URL(String(fetchSpy.mock.calls[0]![0]));
    // The `?` and `#` are encoded into the path rather than starting a query or
    // a fragment, so the parameter cannot smuggle in a different request.
    expect(url.pathname).toContain("a%3Fref%3Dsecret%23x");
    expect(url.searchParams.get("ref")).toBeNull();
  });
});
