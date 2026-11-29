import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ZodError } from "zod";
import {
  appDefinitionSchema,
  type AppDefinition,
  type AppMetadata,
  type AppToolDefinition,
} from "./schema";

export interface AppDefinitionError {
  source: string;
  message: string;
}

export interface RegisteredApp {
  id: string;
  metadata: AppMetadata;
  toolPrefix?: string;
  authentication: AppDefinition["authentication"];
  connection?: AppDefinition["connection"];
  identity?: AppDefinition["identity"];
  tools: readonly AppToolDefinition[];
}

export interface RegisteredAppTool {
  appId: string;
  tool: AppToolDefinition;
}

export interface AppRegistryLoadResult {
  registry: AppRegistry;
  errors: readonly AppDefinitionError[];
}

interface Candidate {
  source: string;
  definition: AppDefinition;
}

export function validationMessage(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "definition"}: ${issue.message}`)
    .join("; ");
}

function publicApp(definition: AppDefinition): RegisteredApp {
  // Copying only schema-owned fields keeps arbitrary JSON from becoming
  // observable if the parser's passthrough behavior changes later.
  return structuredClone({
    id: definition.id,
    metadata: definition.metadata,
    ...(definition.toolPrefix ? { toolPrefix: definition.toolPrefix } : {}),
    ...(definition.connection ? { connection: definition.connection } : {}),
    ...(definition.identity ? { identity: definition.identity } : {}),
    authentication: definition.authentication,
    tools: definition.tools,
  });
}

export class AppRegistry {
  private readonly apps = new Map<string, RegisteredApp>();
  private readonly tools = new Map<string, RegisteredAppTool>();

  constructor(definitions: readonly AppDefinition[] = []) {
    for (const definition of definitions) {
      const app = publicApp(definition);
      this.apps.set(app.id, app);
      for (const tool of app.tools)
        this.tools.set(tool.name, { appId: app.id, tool });
    }
  }

  getApp(id: string): RegisteredApp | undefined {
    const app = this.apps.get(id);
    return app ? structuredClone(app) : undefined;
  }

  getTool(name: string): RegisteredAppTool | undefined {
    const tool = this.tools.get(name);
    return tool ? structuredClone(tool) : undefined;
  }

  listApps(): RegisteredApp[] {
    return [...this.apps.values()].map((app) => structuredClone(app));
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

// The first directory is the built-in catalog and must exist; later ones (the
// custom-apps folder) are created on first use, so absent means empty.
export async function loadAppRegistry(
  directory: string | readonly string[],
): Promise<AppRegistryLoadResult> {
  const directories = Array.isArray(directory) ? directory : [directory];

  const candidates: Candidate[] = [];
  const errors: AppDefinitionError[] = [];
  for (const dir of directories) {
    let entries: string[];
    try {
      entries = (await readdir(dir))
        .filter((entry) => entry.endsWith(".json"))
        .sort();
    } catch (error) {
      if (dir !== directories[0] && isMissing(error)) continue;
      errors.push({
        source: dir,
        message: `could not read definitions directory: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    for (const entry of entries) {
      const source = join(dir, entry);
      try {
        const parsed = appDefinitionSchema.safeParse(
          JSON.parse(await readFile(source, "utf8")),
        );
        if (parsed.success)
          candidates.push({ source, definition: parsed.data });
        else errors.push({ source, message: validationMessage(parsed.error) });
      } catch (error) {
        errors.push({
          source,
          message: `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }

  const rejected = new Set<Candidate>();
  const byApp = Map.groupBy(candidates, ({ definition }) => definition.id);
  for (const [appId, conflicts] of byApp) {
    if (conflicts.length < 2) continue;
    conflicts.forEach((candidate) => rejected.add(candidate));
    const sources = conflicts.map(({ source }) => source).sort();
    for (const candidate of conflicts) {
      errors.push({
        source: candidate.source,
        message: `duplicate app id '${appId}' in: ${sources.join(", ")}`,
      });
    }
  }

  const eligible = candidates.filter((candidate) => !rejected.has(candidate));
  const byTool = Map.groupBy(
    eligible.flatMap((candidate) =>
      candidate.definition.tools.map((tool) => ({
        candidate,
        tool: tool.name,
      })),
    ),
    ({ tool }) => tool,
  );
  for (const [toolName, conflicts] of byTool) {
    const owners = new Set(
      conflicts.map(({ candidate }) => candidate.definition.id),
    );
    if (owners.size < 2) continue;
    conflicts.forEach(({ candidate }) => rejected.add(candidate));
    const sources = conflicts.map(({ candidate }) => candidate.source).sort();
    for (const { candidate } of conflicts) {
      errors.push({
        source: candidate.source,
        message: `duplicate tool name '${toolName}' in: ${sources.join(", ")}`,
      });
    }
  }

  const definitions = candidates
    .filter((candidate) => !rejected.has(candidate))
    .map(({ definition }) => definition);
  return {
    registry: new AppRegistry(definitions),
    errors: errors.sort(
      (left, right) =>
        left.source.localeCompare(right.source) ||
        left.message.localeCompare(right.message),
    ),
  };
}
