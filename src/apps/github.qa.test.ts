import { describe, expect, it, vi } from "vitest";
import { loadAppRegistry } from "./index";
import { DefinitionIntegration } from "../integrations/definition";
import type { RegisteredApp } from "./registry";

async function githubApp(): Promise<RegisteredApp> {
  const { registry, errors } = await loadAppRegistry("./apps");
  expect(errors).toEqual([]);
  const app = registry.getApp("github");
  if (!app) throw new Error("github definition did not load");
  return app;
}

const CREDENTIALS = { type: "token" as const, token: "github_pat_x" };

async function call(
  tool: string,
  parameters: Record<string, unknown>,
  options: { config?: Record<string, string>; reply?: unknown } = {},
) {
  const app = await githubApp();
  const fetchSpy = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify(options.reply ?? {}), { status: 200 }),
    );
  const integration = new DefinitionIntegration(app, {
    fetch: fetchSpy as unknown as typeof globalThis.fetch,
    ...(options.config
      ? {
          connection: {
            slug: "github",
            name: "GitHub",
            config: options.config,
            account: null,
          },
        }
      : {}),
  });
  const result = await integration.execute(tool, parameters, CREDENTIALS);
  const [url, init] = fetchSpy.mock.calls[0]!;
  return {
    result,
    url: String(url),
    method: init?.method as string,
    headers: init?.headers as Record<string, string>,
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
  };
}

const REPO = { owner: "octo", repo: "warden" };
const API = "https://api.github.com/repos/octo/warden";

describe("the GitHub connector", () => {
  it("mirrors Gitea's development loop, plus files, branches, Actions runs and the account's profile and stars", async () => {
    const names = (await githubApp()).tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "github_close_issue",
      "github_comment_issue",
      "github_create_branch",
      "github_create_issue",
      "github_create_pull",
      "github_delete_branch",
      "github_get_issue",
      "github_get_profile",
      "github_get_pull",
      "github_list_branches",
      "github_list_commits",
      "github_list_files",
      "github_list_issues",
      "github_list_pulls",
      "github_list_repos",
      "github_list_starred",
      "github_list_workflow_runs",
      "github_merge_pull",
      "github_read_file",
      "github_star_repo",
      "github_unstar_repo",
      "github_update_profile",
      "github_update_pull_branch",
      "github_write_file",
    ]);
    expect(names.join(" ")).not.toMatch(/delete_repo|delete_file|force/u);
  });

  it("sends GitHub's token scheme, media type and API version on every call", async () => {
    const { headers } = await call("github_list_repos", {});
    expect(headers).toMatchObject({
      Authorization: "Bearer github_pat_x",
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "warden",
    });
  });

  it.each([
    [
      "github_list_repos",
      { limit: 5 },
      "GET",
      "https://api.github.com/user/repos?per_page=5&sort=updated",
    ],
    [
      "github_list_files",
      { ...REPO, ref: "main" },
      "GET",
      `${API}/git/trees/main?recursive=1`,
    ],
    [
      "github_read_file",
      { ...REPO, path: "src/app/page.tsx", ref: "dev" },
      "GET",
      `${API}/contents/src/app/page.tsx?ref=dev`,
    ],
    ["github_list_branches", REPO, "GET", `${API}/branches?per_page=100`],
    [
      "github_list_commits",
      { ...REPO, sha: "main", limit: 10 },
      "GET",
      `${API}/commits?sha=main&per_page=10`,
    ],
    [
      "github_list_issues",
      { ...REPO, state: "all" },
      "GET",
      `${API}/issues?state=all`,
    ],
    ["github_get_issue", { ...REPO, index: 7 }, "GET", `${API}/issues/7`],
    ["github_list_pulls", REPO, "GET", `${API}/pulls`],
    ["github_get_pull", { ...REPO, index: 3 }, "GET", `${API}/pulls/3`],
    [
      "github_list_workflow_runs",
      { ...REPO, branch: "agent/fix" },
      "GET",
      `${API}/actions/runs?branch=agent%2Ffix`,
    ],
    [
      "github_delete_branch",
      { ...REPO, branch: "agent/fix" },
      "DELETE",
      `${API}/git/refs/heads/agent/fix`,
    ],
    [
      "github_update_pull_branch",
      { ...REPO, index: 3 },
      "PUT",
      `${API}/pulls/3/update-branch`,
    ],
  ])("%s goes to the right endpoint", async (tool, parameters, method, url) => {
    const sent = await call(tool, parameters);
    expect(sent.method).toBe(method);
    expect(sent.url).toBe(url);
  });

  it.each([
    [
      "github_create_issue",
      { ...REPO, title: "Broken", body: "Steps" },
      "POST",
      `${API}/issues`,
      { title: "Broken", body: "Steps" },
    ],
    [
      "github_comment_issue",
      { ...REPO, index: 7, body: "Fixed in #8" },
      "POST",
      `${API}/issues/7/comments`,
      { body: "Fixed in #8" },
    ],
    [
      "github_close_issue",
      { ...REPO, index: 7 },
      "PATCH",
      `${API}/issues/7`,
      { state: "closed" },
    ],
    [
      "github_create_branch",
      { ...REPO, branch: "agent/fix", sha: "abc123" },
      "POST",
      `${API}/git/refs`,
      { ref: "refs/heads/agent/fix", sha: "abc123" },
    ],
    [
      "github_create_pull",
      { ...REPO, head: "agent/fix", base: "main", title: "Fix", draft: true },
      "POST",
      `${API}/pulls`,
      { head: "agent/fix", base: "main", title: "Fix", draft: true },
    ],
    [
      "github_merge_pull",
      { ...REPO, index: 3, method: "squash" },
      "PUT",
      `${API}/pulls/3/merge`,
      { merge_method: "squash" },
    ],
  ])(
    "%s sends only the fields it was given",
    async (tool, parameters, method, url, body) => {
      const sent = await call(tool, parameters);
      expect(sent.method).toBe(method);
      expect(sent.url).toBe(url);
      expect(sent.body).toEqual(body);
    },
  );

  it.each([
    ["github_get_profile", {}, "GET", "https://api.github.com/user"],
    [
      "github_list_starred",
      { limit: 10 },
      "GET",
      "https://api.github.com/user/starred?per_page=10&sort=created",
    ],
    [
      "github_star_repo",
      REPO,
      "PUT",
      "https://api.github.com/user/starred/octo/warden",
    ],
    [
      "github_unstar_repo",
      REPO,
      "DELETE",
      "https://api.github.com/user/starred/octo/warden",
    ],
  ])(
    "%s acts on the signed-in account",
    async (tool, parameters, method, url) => {
      const sent = await call(tool, parameters);
      expect(sent.method).toBe(method);
      expect(sent.url).toBe(url);
    },
  );

  it("changes only the profile fields it was given, and can clear one", async () => {
    const sent = await call("github_update_profile", {
      bio: "Builds Warden",
      company: "",
    });
    expect(sent.method).toBe("PATCH");
    expect(sent.url).toBe("https://api.github.com/user");
    expect(sent.body).toEqual({ bio: "Builds Warden", company: "" });
  });

  it("encodes write_file content as base64, so the model writes plain text", async () => {
    const sent = await call("github_write_file", {
      ...REPO,
      path: "notes/todo.md",
      content: "Ship it ✓\n",
      message: "Add todo",
      branch: "agent/fix",
      sha: "f00d",
    });
    expect(sent.method).toBe("PUT");
    expect(sent.url).toBe(`${API}/contents/notes/todo.md`);
    expect(sent.body).toEqual({
      message: "Add todo",
      content: Buffer.from("Ship it ✓\n").toString("base64"),
      branch: "agent/fix",
      sha: "f00d",
    });
  });

  it("refuses a path that climbs out of the repository", async () => {
    const app = await githubApp();
    const fetchSpy = vi.fn();
    const result = await new DefinitionIntegration(app, {
      fetch: fetchSpy as unknown as typeof globalThis.fetch,
    }).execute(
      "github_read_file",
      { ...REPO, path: "../../user/keys" },
      CREDENTIALS,
    );
    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("holds merge for approval whatever the agent's rules say", async () => {
    const app = await githubApp();
    const merge = new DefinitionIntegration(app)
      .getTools()
      .find((tool) => tool.name === "github_merge_pull");
    expect(merge?.approval).toBe("required");
    expect(merge?._meta).toMatchObject({ "warden/approvalRequired": true });
  });

  it("marks reads safe to run unattended and writes not", async () => {
    const tools = new DefinitionIntegration(await githubApp()).getTools();
    for (const tool of tools) {
      const reads = tool.name.match(/_(list|get|read)_/u) !== null;
      expect(Boolean(tool._meta?.["warden/unattendedSafe"])).toBe(reads);
      expect(tool.annotations?.readOnlyHint ?? false).toBe(reads);
    }
  });

  it("trims a listing to the fields an agent needs", async () => {
    const { result } = await call("github_list_pulls", REPO, {
      reply: [
        {
          number: 3,
          title: "Fix",
          state: "open",
          user: { login: "octo", avatar_url: "https://…", id: 1 },
          head: { ref: "agent/fix", repo: { full_name: "octo/warden" } },
          base: { ref: "main" },
          draft: false,
          html_url: "https://github.com/octo/warden/pull/3",
          updated_at: "2026-10-10T00:00:00Z",
          _links: { self: { href: "…" } },
        },
      ],
    });
    expect(result).toEqual({
      ok: true,
      data: [
        {
          number: 3,
          title: "Fix",
          state: "open",
          "user.login": "octo",
          "head.ref": "agent/fix",
          "base.ref": "main",
          draft: false,
          html_url: "https://github.com/octo/warden/pull/3",
          updated_at: "2026-10-10T00:00:00Z",
        },
      ],
    });
  });

  it("asks GitHub Enterprise instead when the connection names its server", async () => {
    const sent = await call(
      "github_get_pull",
      { ...REPO, index: 3 },
      {
        config: { baseUrl: "https://git.example.com/api/v3/" },
      },
    );
    expect(sent.url).toBe(
      "https://git.example.com/api/v3/repos/octo/warden/pulls/3",
    );
  });

  it("knows the account by numeric id, so a renamed login is the same account", async () => {
    const app = await githubApp();
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ login: "octo", id: 4242 }), {
        status: 200,
      }),
    );
    const identity = await new DefinitionIntegration(app, {
      fetch: fetchSpy as unknown as typeof globalThis.fetch,
    }).identify(CREDENTIALS);
    expect(String(fetchSpy.mock.calls[0]![0])).toBe(
      "https://api.github.com/user",
    );
    expect(identity).toEqual({
      ok: true,
      data: { show: "octo", key: "4242" },
    });
  });
});
