import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { agents, auditLogs } from "../db/schema";
import * as schema from "../db/schema";
import { log, REDACTED_VALUE, redactParams } from "./logger";

describe("audit logger", () => {
  it("recursively redacts sensitive values while retaining audit context", () => {
    const secretBody = "private email body";
    const secretContent = "private message content";
    const redacted = redactParams({
      recipient: "person@example.com",
      emailBody: secretBody,
      envelope: {
        message_content: secretContent,
        messages: [{ content: "nested secret", messageId: "message-1" }],
        access_token: "oauth-secret",
        authorization: "Bearer secret",
        clientSecret: "client-secret",
      },
    });

    expect(redacted).toEqual({
      recipient: "person@example.com",
      emailBody: REDACTED_VALUE,
      envelope: {
        message_content: REDACTED_VALUE,
        messages: [{ content: REDACTED_VALUE, messageId: "message-1" }],
        access_token: REDACTED_VALUE,
        authorization: REDACTED_VALUE,
        clientSecret: REDACTED_VALUE,
      },
    });
    expect(JSON.stringify(redacted)).not.toContain(secretBody);
    expect(JSON.stringify(redacted)).not.toContain(secretContent);
  });

  it("keeps a file's name, type and size but never its bytes, and redacts sensitive parameters", () => {
    const data = Buffer.from("a confidential scan").toString("base64");
    const redacted = redactParams(
      {
        file: { name: "aadhaar.pdf", mimeType: "application/pdf", data },
        pin: "1234",
        owner: "Maa",
      },
      ["pin"],
    );
    expect(redacted).toEqual({
      file: { name: "aadhaar.pdf", mimeType: "application/pdf", size: 19 },
      pin: REDACTED_VALUE,
      owner: "Maa",
    });
    expect(JSON.stringify(redacted)).not.toContain(data);
  });

  it("appends records without changing existing entries", () => {
    const sqlite = new Database(":memory:");
    const database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    const agentId = database
      .insert(agents)
      .values({ apiKeyHash: "hash", name: "Agent", createdAt: new Date() })
      .returning({ id: agents.id })
      .get().id;
    const firstTimestamp = new Date("2026-08-29T12:00:00.000Z");

    try {
      log(database, {
        agentId,
        tool: "gmail_send",
        params: { body: "secret", subject: "Context" },
        outcome: "success",
        policyContext: { ruleMatched: "gmail_send" },
        timestamp: firstTimestamp,
      });
      const original = database.select().from(auditLogs).get();
      log(database, {
        agentId,
        tool: "gmail_search",
        params: { query: "is:unread" },
        outcome: "denied",
        policyContext: { ruleMatched: "gmail_search" },
        timestamp: new Date("2026-08-30T12:00:00.000Z"),
      });

      expect(database.select().from(auditLogs).all()).toHaveLength(2);
      expect(database.select().from(auditLogs).get()).toEqual(original);
    } finally {
      sqlite.close();
    }
  });

  it("redacts sensitive fields in retained failure context", () => {
    const sqlite = new Database(":memory:");
    const database = drizzle(sqlite, { schema });
    migrate(database, { migrationsFolder: "./drizzle" });
    const agentId = database
      .insert(agents)
      .values({ apiKeyHash: "hash", name: "Agent", createdAt: new Date() })
      .returning({ id: agents.id })
      .get().id;

    try {
      log(database, {
        agentId,
        tool: "provider_call",
        params: {},
        outcome: "error",
        policyContext: {
          errorCode: "tool_execution_error",
          failureReason: "The connected app refused the request.",
          message: "Provider leaked provider-secret",
          token: "provider-secret",
        },
        timestamp: new Date("2026-08-30T12:00:00.000Z"),
      });

      expect(database.select().from(auditLogs).get()?.policyContext).toEqual({
        errorCode: "tool_execution_error",
        failureReason: "The connected app refused the request.",
        message: REDACTED_VALUE,
        token: REDACTED_VALUE,
      });
    } finally {
      sqlite.close();
    }
  });
});
