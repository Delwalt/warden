import type { RegisteredApp } from "../apps";

export function toolPrefixOf(
  app: Pick<RegisteredApp, "toolPrefix" | "tools">,
): string | null {
  if (app.toolPrefix) return app.toolPrefix;
  const names = app.tools.map((tool) => tool.name);
  if (names.length === 0) return null;
  let shared = names[0]!;
  for (const name of names.slice(1)) {
    let length = 0;
    while (length < shared.length && shared[length] === name[length]) length++;
    shared = shared.slice(0, length);
  }
  // A lone tool shares its whole name, so cut before its action either way.
  const cut = shared.lastIndexOf(
    "_",
    names.length === 1 ? shared.length - 1 : shared.length,
  );
  if (cut <= 0) return null;
  const prefix = shared.slice(0, cut + 1);
  return names.every((name) => name.length > prefix.length) ? prefix : null;
}

// The first connection keeps the tool names agents, rules and grants already use.
export function defaultSlugOf(
  app: Pick<RegisteredApp, "id" | "toolPrefix" | "tools">,
): string {
  const prefix = toolPrefixOf(app);
  return prefix ? prefix.slice(0, -1) : app.id.replace(/-/gu, "_");
}

export function toolNameFor(
  app: Pick<RegisteredApp, "toolPrefix" | "tools">,
  slug: string,
  toolName: string,
): string {
  const prefix = toolPrefixOf(app);
  if (!prefix || !toolName.startsWith(prefix)) return toolName;
  return `${slug}_${toolName.slice(prefix.length)}`;
}

// Claude Code prefixes every MCP tool name and caps it at 64.
const CLIENT_PREFIX = "mcp__warden__";
const NAME_LIMIT = 64;

export function maxSlugLength(app: RegisteredApp): number {
  const prefix = toolPrefixOf(app) ?? "";
  const longestAction = Math.max(
    0,
    ...app.tools.map((tool) => tool.name.length - prefix.length),
  );
  return NAME_LIMIT - CLIENT_PREFIX.length - 1 - longestAction;
}

export function toolNamesFor(app: RegisteredApp, slug: string): string[] {
  return app.tools.map((tool) => toolNameFor(app, slug, tool.name));
}

export function suggestSlugFrom(
  app: { defaultSlug: string; name: string; maxSlugLength: number },
  name: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  const words = (value: string) =>
    value
      .toLowerCase()
      .normalize("NFKD")
      .split(/[^a-z0-9]+/u)
      .filter(Boolean);
  // The app's own words are already in the slug's prefix.
  const known = new Set([...words(app.name), ...words(app.defaultSlug)]);
  const rest = words(name).filter((word) => !known.has(word));
  const fit = (slug: string) =>
    slug.slice(0, app.maxSlugLength).replace(/_+$/u, "");
  const slug = fit(
    rest.length ? `${app.defaultSlug}_${rest.join("_")}` : app.defaultSlug,
  );
  if (!taken.has(slug)) return slug;
  for (let n = 2; n < 100; n++) {
    const numbered = fit(`${slug}_${n}`);
    if (!taken.has(numbered)) return numbered;
  }
  return slug;
}

export function suggestSlug(app: RegisteredApp, name: string): string {
  return suggestSlugFrom(
    {
      defaultSlug: defaultSlugOf(app),
      name: app.metadata.name,
      maxSlugLength: maxSlugLength(app),
    },
    name,
  );
}
