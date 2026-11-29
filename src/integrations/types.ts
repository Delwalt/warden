import type { z } from "zod";

export type IntegrationAuthType = "oauth2" | "token";

export interface OAuthCredentials {
  type: "oauth2";
  refreshToken?: string;
  accessToken?: string;
  expiresAt?: number;
  clientId?: string;
  clientSecret?: string;
}

export interface TokenCredentials {
  type: "token";
  token: string;
}

export type IntegrationCredentials = OAuthCredentials | TokenCredentials;
export type JsonSchema = Record<string, unknown>;

export interface IntegrationTool {
  name: string;
  description: string;
  approval?: "required";
  sensitiveParameters?: string[];
  parameters: z.ZodType;
  returns: z.ZodType;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean };
  _meta?: Record<string, unknown>;
}

export interface IntegrationError {
  code:
    | "authentication_error"
    | "invalid_parameters"
    | "refresh_error"
    | "tool_execution_error"
    | "unknown_tool";
  message: string;
}

export type IntegrationResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: IntegrationError };

export interface Integration {
  readonly type: string;
  readonly appId?: string;
  /** Older grant keys that also mean this connection (an app's id). */
  readonly grantAliases?: readonly string[];
  readonly isFirstConnection?: boolean;
  readonly connectionName?: string;
  readonly account?: string | null;
  readonly authType: IntegrationAuthType;
  getTools(): readonly IntegrationTool[];
  execute(
    tool: string,
    params: unknown,
    credentials?: IntegrationCredentials | null,
  ): Promise<IntegrationResult>;
  refreshToken(
    credentials: IntegrationCredentials,
  ): Promise<IntegrationResult<IntegrationCredentials>>;
}
