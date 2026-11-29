import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { CredentialRepository } from "./repository";
import { CredentialService } from "./service";

describe("credential vault", () => {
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
      type: "oauth2" as const,
      refreshToken: "refresh-secret",
      accessToken: "access-secret",
    },
    { type: "apiKey" as const, key: "api-secret" },
    { type: "token" as const, token: "bearer-secret" },
  ])("stores and loads encrypted $type credentials", (credentials) => {
    service.store("example", credentials);

    const stored = repository.find("example");
    expect(stored?.encryptedPayload).toMatch(/^v1:/u);
    expect(stored?.encryptedPayload).not.toContain("secret");
    expect(service.load("example")).toEqual(credentials);
    expect(service.status("example")).toBe("connected");
  });

  it("replaces one app without changing another", () => {
    service.store("first", { type: "token", token: "old" });
    service.store("second", { type: "apiKey", key: "untouched" });
    service.replace("first", { type: "token", token: "new" });

    expect(service.load("first")).toEqual({ type: "token", token: "new" });
    expect(service.load("second")).toEqual({
      type: "apiKey",
      key: "untouched",
    });
    expect(repository.all()).toHaveLength(2);
  });

  it("deletes idempotently and disconnects only the selected app", () => {
    service.store("first", { type: "token", token: "one" });
    service.store("second", { type: "token", token: "two" });

    service.delete("first");
    service.delete("first");

    expect(service.load("first")).toBeNull();
    expect(service.status("first")).toBe("disconnected");
    expect(repository.find("first")).toBeNull();
    expect(service.load("second")).toEqual({ type: "token", token: "two" });
    expect(service.status("second")).toBe("connected");
  });
});
