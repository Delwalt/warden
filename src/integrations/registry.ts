import type { Integration, IntegrationTool } from "./types";

export interface RegisteredTool {
  integration: Integration;
  tool: IntegrationTool;
}

export class IntegrationRegistry {
  private readonly integrations = new Map<string, Integration>();

  register(integration: Integration): void {
    if (this.integrations.has(integration.type)) {
      throw new Error(`Integration already registered: ${integration.type}`);
    }

    const registeredNames = new Set(
      this.listTools().map(({ tool }) => tool.name),
    );
    for (const tool of integration.getTools()) {
      if (registeredNames.has(tool.name)) {
        throw new Error(`Tool already registered: ${tool.name}`);
      }
      registeredNames.add(tool.name);
    }

    this.integrations.set(integration.type, integration);
  }

  listTools(): RegisteredTool[] {
    return [...this.integrations.values()].flatMap((integration) =>
      integration.getTools().map((tool) => ({ integration, tool })),
    );
  }

  resolveTool(name: string): RegisteredTool {
    const registered = this.listTools().find(({ tool }) => tool.name === name);
    if (!registered) {
      throw new Error(`Tool not registered: ${name}`);
    }

    return registered;
  }

  resolve(type: string): Integration {
    const integration = this.integrations.get(type);
    if (!integration) {
      throw new Error(`Integration not registered: ${type}`);
    }

    return integration;
  }
}
