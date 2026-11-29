import { z } from "zod";
import type { IntegrationCredentials } from "../integrations/types";
import { decrypt, encrypt } from "../lib/crypto";
import { CredentialRepository } from "./repository";

export const credentialSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("oauth2"),
      refreshToken: z.string().min(1).optional(),
      accessToken: z.string().optional(),
      expiresAt: z.number().optional(),
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      tokenType: z.string().optional(),
      scope: z.string().optional(),
      idToken: z.string().optional(),
      // Kept inside the record so the next successful refresh, which rewrites
      // the whole record, clears it.
      refreshError: z.string().optional(),
    })
    .strict(),
  z.object({ type: z.literal("token"), token: z.string().min(1) }).strict(),
  z.object({ type: z.literal("apiKey"), key: z.string().min(1) }).strict(),
]);

export type CredentialSet = z.infer<typeof credentialSchema>;
export type CredentialStatus = "connected" | "disconnected";

export interface CredentialCipher {
  encrypt(plaintext: string): string;
  decrypt(encrypted: string): string;
}

const defaultCipher: CredentialCipher = { encrypt, decrypt };

export class CredentialService {
  constructor(
    private readonly repository: CredentialRepository,
    private readonly cipher: CredentialCipher = defaultCipher,
  ) {}

  store(appId: string, credentials: CredentialSet): void {
    const validatedAppId = z.string().min(1).parse(appId);
    const payload = JSON.stringify(credentialSchema.parse(credentials));
    this.repository.replace(validatedAppId, this.cipher.encrypt(payload));
  }

  replace(appId: string, credentials: CredentialSet): void {
    this.store(appId, credentials);
  }

  load(appId: string): CredentialSet | null {
    const row = this.repository.find(appId);
    if (!row || row.status !== "active") return null;
    return credentialSchema.parse(
      JSON.parse(this.cipher.decrypt(row.encryptedPayload)),
    );
  }

  loadIntegrationCredentials(appId: string): IntegrationCredentials | null {
    const credentials = this.load(appId);
    if (!credentials) return null;
    if (credentials.type === "apiKey") {
      return { type: "token", token: credentials.key };
    }
    if (credentials.type === "oauth2") {
      // Providers such as Slack issue durable access tokens without a refresh token.
      return credentials;
    }
    return credentials;
  }

  delete(appId: string): void {
    this.repository.delete(appId);
  }

  status(appId: string): CredentialStatus {
    return this.repository.find(appId)?.status === "active"
      ? "connected"
      : "disconnected";
  }

  /** Separate from `status()`, which gates tool exposure: an unrefreshable app stays listed and fails legibly. */
  reconnectReason(appId: string): string | null {
    let stored: CredentialSet | null;
    try {
      stored = this.load(appId);
    } catch {
      // Usually the encryption key changed under a vault written with the old one.
      return "The stored credential could not be read.";
    }
    if (!stored || stored.type !== "oauth2") return null;
    if (stored.refreshError) return stored.refreshError;
    // Derived, not recorded: a provider that issued no refresh token is dead
    // the moment the hour is up, before any call fails.
    if (
      stored.expiresAt !== undefined &&
      stored.expiresAt <= Date.now() &&
      !stored.refreshToken
    )
      return "The access token expired and no refresh token was stored.";
    return null;
  }

  /** Only for a provider-owned refusal; a timeout or 5xx must not force a manual reconnect. */
  markRefreshFailed(appId: string, reason: string): void {
    const stored = this.load(appId);
    if (!stored || stored.type !== "oauth2") return;
    this.store(appId, { ...stored, refreshError: reason });
  }
}
