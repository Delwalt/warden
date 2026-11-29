import { defaultSlugOf, toolNamesFor } from "./naming";
import { connectionView, type ConnectionView } from "./runtime";
import { listConnections } from "./repository";
import type { ConnectionContext } from "./service";

export interface GrantView {
  slug: string;
  appId: string;
  appName: string;
  name: string;
  account: string | null;
  status: ConnectionView["status"];
  isFirst: boolean;
  granted: boolean;
  tools: string[];
  alwaysAsk: string[];
  cost: string | null;
}

export function grantViews(
  context: ConnectionContext,
  granted: ReadonlySet<string>,
): GrantView[] {
  return listConnections(context.database).flatMap((connection) => {
    const app = context.apps.getApp(connection.appId);
    const view = connectionView(context, connection);
    if (!app || !view) return [];
    // A grant from before connections names the app; it means the first one.
    const isGranted =
      granted.has(connection.slug) || (view.isFirst && granted.has(app.id));
    const names = toolNamesFor(app, connection.slug);
    return [
      {
        slug: connection.slug,
        appId: app.id,
        appName: app.metadata.name,
        name: connection.name,
        account: connection.account,
        status: view.status,
        isFirst: view.isFirst,
        granted: isGranted,
        tools: names,
        alwaysAsk: app.tools
          .map((tool, index) =>
            tool.approval === "required" ? names[index] : null,
          )
          .filter((name): name is string => name !== null),
        cost: app.metadata.cost ?? null,
      },
    ];
  });
}

// App ids mean their first connection, which need not exist yet.
export function grantKeysFor(
  context: ConnectionContext,
  body: unknown,
): { slugs: Set<string> } | { error: string } {
  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const list = (value: unknown): string[] | null =>
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
      ? (value as string[])
      : null;

  if (record.connections !== undefined) {
    const slugs = list(record.connections);
    if (!slugs) return { error: "Expected { connections: string[] }." };
    const known = new Set(
      listConnections(context.database).map((connection) => connection.slug),
    );
    const unknown = slugs.filter((slug) => !known.has(slug));
    if (unknown.length)
      return { error: `Unknown connection(s): ${unknown.join(", ")}.` };
    return { slugs: new Set(slugs) };
  }

  const appIds = list(record.appIds);
  if (!appIds) return { error: "Expected { connections: string[] }." };
  const unknown = appIds.filter((id) => !context.apps.getApp(id));
  if (unknown.length)
    return { error: `Unknown app(s): ${unknown.join(", ")}.` };
  return {
    slugs: new Set(appIds.map((id) => defaultSlugOf(context.apps.getApp(id)!))),
  };
}
