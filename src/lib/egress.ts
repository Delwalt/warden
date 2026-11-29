import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

type Fetch = typeof globalThis.fetch;
type Lookup = (host: string) => Promise<string[]>;

const MAX_REDIRECTS = 5;

const linkLocal = new BlockList();
linkLocal.addSubnet("169.254.0.0", 16, "ipv4");
linkLocal.addSubnet("0.0.0.0", 8, "ipv4");
linkLocal.addSubnet("fe80::", 10, "ipv6");
linkLocal.addAddress("::", "ipv6");

const privateRanges = new BlockList();
privateRanges.addSubnet("127.0.0.0", 8, "ipv4");
privateRanges.addSubnet("10.0.0.0", 8, "ipv4");
privateRanges.addSubnet("172.16.0.0", 12, "ipv4");
privateRanges.addSubnet("192.168.0.0", 16, "ipv4");
privateRanges.addSubnet("100.64.0.0", 10, "ipv4");
privateRanges.addAddress("::1", "ipv6");
privateRanges.addSubnet("fc00::", 7, "ipv6");

export type AddressKind = "link-local" | "private" | "public";

function unmapped(address: string): {
  address: string;
  family: "ipv4" | "ipv6";
} {
  const mapped =
    /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/iu.exec(
      address,
    );
  if (mapped?.[1]) return { address: mapped[1], family: "ipv4" };
  if (mapped?.[2] && mapped[3]) {
    const high = parseInt(mapped[2], 16);
    const low = parseInt(mapped[3], 16);
    return {
      address: [high >> 8, high & 255, low >> 8, low & 255].join("."),
      family: "ipv4",
    };
  }
  return { address, family: isIP(address) === 6 ? "ipv6" : "ipv4" };
}

export function classifyAddress(raw: string): AddressKind {
  const { address, family } = unmapped(
    raw.replace(/^\[|\]$/gu, "").toLowerCase(),
  );
  if (linkLocal.check(address, family)) return "link-local";
  if (privateRanges.check(address, family)) return "private";
  return "public";
}

// Names that only resolve inside your own network: a Docker service such as
// `gitea`, `localhost`, or mDNS. The internet has never heard of them.
function isPrivateName(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    !host.includes(".")
  );
}

/**
 * https goes anywhere public or private; plain http only stays inside your
 * own network, because every request carries a real credential. Link-local is
 * refused outright: it is where cloud metadata hands out credentials to anyone
 * who asks over plain HTTP.
 */
export function isAllowedRequestUrl(url: string | URL): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  if (isIP(host)) {
    const kind = classifyAddress(host);
    if (kind === "link-local") return false;
    return parsed.protocol === "https:" || kind === "private";
  }
  return parsed.protocol === "https:" || isPrivateName(host);
}

export class EgressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EgressError";
  }
}

async function systemLookup(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true })).map(({ address }) => address);
}

// A name is only as safe as what it resolves to: `metadata` is a perfectly
// good single-label name on some clouds.
async function assertDestination(url: URL, lookup: Lookup): Promise<void> {
  if (!isAllowedRequestUrl(url))
    throw new EgressError(`Warden does not send credentials to ${url.origin}.`);
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (isIP(host)) return;
  for (const address of await lookup(host)) {
    const kind = classifyAddress(address);
    if (
      kind === "link-local" ||
      (url.protocol === "http:" && kind === "public")
    )
      throw new EgressError(
        `${url.hostname} resolves to an address Warden does not send credentials to.`,
      );
  }
}

/**
 * fetch, with every hop checked against the egress rules. Redirects are
 * followed by hand and only within the same origin, so credentials in custom
 * headers never follow a provider to somebody else's server.
 */
export function guardedFetch(
  base: Fetch = globalThis.fetch,
  lookup: Lookup = systemLookup,
): Fetch {
  return async (input, init) => {
    let url = new URL(input instanceof Request ? input.url : input);
    let request: RequestInit = { ...init, redirect: "manual" };
    for (let hop = 0; ; hop += 1) {
      await assertDestination(url, lookup);
      const response = await base(url, request);
      const location = response.headers.get("location");
      if (response.status < 300 || response.status > 399 || !location)
        return response;
      const next = new URL(location, url);
      if (next.origin !== url.origin)
        throw new EgressError(
          `The provider redirected to ${next.origin}; Warden only follows redirects on the same host.`,
        );
      if (hop >= MAX_REDIRECTS) throw new EgressError("Too many redirects.");
      if (response.status === 303)
        request = { ...request, method: "GET", body: undefined };
      url = next;
    }
  };
}
