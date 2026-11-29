import { describe, expect, it, vi } from "vitest";
import {
  classifyAddress,
  EgressError,
  guardedFetch,
  isAllowedRequestUrl,
} from "./egress";

describe("isAllowedRequestUrl", () => {
  it.each([
    ["https://api.github.com/user", true],
    ["http://gitea:3000/api", true],
    ["http://localhost:3000/", true],
    ["http://nas.local/", true],
    ["http://192.168.1.20/", true],
    ["http://100.101.102.103/", true],
    ["http://[fd7a:115c:a1e0::1]/", true],
    ["http://[::1]/", true],
    ["http://example.com/", false],
    ["http://[2606:4700::1111]/", false],
    ["http://169.254.169.254/", false],
    ["https://169.254.169.254/", false],
    ["http://[::ffff:169.254.169.254]/", false],
    ["https://[::ffff:a9fe:a9fe]/", false],
    ["http://[fe80::1]/", false],
    ["http://0.0.0.0/", false],
    ["ftp://gitea/", false],
  ])("%s → %s", (url, allowed) => {
    expect(isAllowedRequestUrl(url)).toBe(allowed);
  });

  it("sees through IPv4-mapped IPv6", () => {
    expect(classifyAddress("::ffff:10.0.0.1")).toBe("private");
    expect(classifyAddress("::ffff:8.8.8.8")).toBe("public");
  });
});

describe("guardedFetch", () => {
  const ok = async () => new Response("{}", { status: 200 });

  it("refuses a name that resolves to link-local", async () => {
    const base = vi.fn(ok);
    const fetch = guardedFetch(base, async () => ["169.254.169.254"]);
    await expect(fetch("http://metadata/computeMetadata")).rejects.toThrow(
      EgressError,
    );
    expect(base).not.toHaveBeenCalled();
  });

  it("refuses plain http to a private-looking name that resolves publicly", async () => {
    const fetch = guardedFetch(vi.fn(ok), async () => ["93.184.216.34"]);
    await expect(fetch("http://intranet/")).rejects.toThrow(EgressError);
  });

  it("follows a redirect on the same host, checking it again", async () => {
    const base = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 301, headers: { location: "/v2/user" } }),
      )
      .mockResolvedValueOnce(new Response("{}"));
    const fetch = guardedFetch(base, async () => ["140.82.112.6"]);
    expect((await fetch("https://api.example.com/v1/user")).status).toBe(200);
    expect(String(base.mock.calls[1]![0])).toBe(
      "https://api.example.com/v2/user",
    );
    expect(base.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("never follows a redirect to another host", async () => {
    const base = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example.net/steal" },
      }),
    );
    const fetch = guardedFetch(base, async () => ["140.82.112.6"]);
    await expect(fetch("https://api.example.com/")).rejects.toThrow(
      /same host/u,
    );
    expect(base).toHaveBeenCalledTimes(1);
  });
});
