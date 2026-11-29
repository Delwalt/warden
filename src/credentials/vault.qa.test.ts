import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { CredentialRepository } from "./repository";
import { CredentialService } from "./service";

describe("credential vault acceptance", () => {
  let sqlite: Database.Database;
  let repository: CredentialRepository;
  let service: CredentialService;
  const originalKey = process.env.WARDEN_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.WARDEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    sqlite = new Database(":memory:");
    const database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    repository = new CredentialRepository(database);
    service = new CredentialService(repository);
  });

  afterEach(() => {
    sqlite.close();
    if (originalKey === undefined) delete process.env.WARDEN_ENCRYPTION_KEY;
    else process.env.WARDEN_ENCRYPTION_KEY = originalKey;
  });

  it.each([
    {
      appId: "gmail",
      credentials: {
        type: "oauth2" as const,
        refreshToken: "refresh-plain-value",
        accessToken: "access-plain-value",
        clientSecret: "client-plain-value",
      },
    },
    {
      appId: "api-app",
      credentials: { type: "apiKey" as const, key: "api-key-plain-value" },
    },
  ])(
    "persists $appId only as a complete AES-GCM envelope",
    ({ appId, credentials }) => {
      service.store(appId, credentials);

      const raw = sqlite
        .prepare(
          "SELECT encrypted_credentials FROM integrations WHERE type = ?",
        )
        .get(appId) as { encrypted_credentials: string };
      const [version, iv, authenticationTag, ciphertext] =
        raw.encrypted_credentials.split(":");

      expect(version).toBe("v1");
      expect(Buffer.from(iv, "base64")).toHaveLength(12);
      expect(Buffer.from(authenticationTag, "base64")).toHaveLength(16);
      expect(Buffer.from(ciphertext, "base64").length).toBeGreaterThan(0);
      for (const secret of Object.values(credentials).slice(1)) {
        expect(raw.encrypted_credentials).not.toContain(String(secret));
      }
      expect(repository.find(appId)).toEqual({
        appId,
        encryptedPayload: raw.encrypted_credentials,
        status: "active",
      });
      expect(service.load(appId)).toEqual(credentials);
    },
  );

  it("rejects ciphertext changed outside the credential service", () => {
    service.store("gmail", { type: "oauth2", refreshToken: "secret" });
    const row = repository.find("gmail");
    expect(row).not.toBeNull();
    const envelope = row!.encryptedPayload;
    const replacement = envelope.endsWith("A") ? "B" : "A";
    sqlite
      .prepare(
        "UPDATE integrations SET encrypted_credentials = ? WHERE type = 'gmail'",
      )
      .run(`${envelope.slice(0, -1)}${replacement}`);

    expect(() => service.load("gmail")).toThrow();
  });

  it("replaces in place, isolates apps, and deletes idempotently", () => {
    service.store("first", { type: "token", token: "old-secret" });
    service.store("second", { type: "apiKey", key: "other-secret" });
    const firstId = (
      sqlite
        .prepare("SELECT id FROM integrations WHERE type = 'first'")
        .get() as {
        id: number;
      }
    ).id;

    service.replace("first", { type: "token", token: "replacement-secret" });

    expect(service.load("first")).toEqual({
      type: "token",
      token: "replacement-secret",
    });
    expect(repository.find("first")?.encryptedPayload).not.toContain(
      "old-secret",
    );
    expect(
      sqlite
        .prepare(
          "SELECT id, COUNT(*) AS count FROM integrations WHERE type = 'first'",
        )
        .get(),
    ).toEqual({ id: firstId, count: 1 });
    expect(service.load("second")).toEqual({
      type: "apiKey",
      key: "other-secret",
    });

    service.delete("first");
    service.delete("first");
    expect(service.load("first")).toBeNull();
    expect(service.status("first")).toBe("disconnected");
    expect(repository.find("first")).toBeNull();
    expect(service.load("second")).toEqual({
      type: "apiKey",
      key: "other-secret",
    });
    expect(service.status("second")).toBe("connected");
  });
});
