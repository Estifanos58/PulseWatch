import dns from "dns/promises";
import net from "net";

export interface ResolvedSafeTarget {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export class UnsafeUrlError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "UnsafeUrlError";
    this.code = code;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "host.docker.internal",
  "gateway.docker.internal",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".localdomain",
];

/**
 * Parses a dotted IPv4 address into a 32-bit unsigned integer.
 */
export function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = (value * 256 + octet) >>> 0;
  }
  return value;
}

function inIpv4Cidr(ipInt: number, base: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const BLOCKED_IPV4_CIDRS: Array<[string, number]> = [
  ["0.0.0.0", 8], // Current network / unspecified
  ["10.0.0.0", 8], // RFC 1918 Private
  ["100.64.0.0", 10], // Shared / CGNAT
  ["127.0.0.0", 8], // Loopback
  ["169.254.0.0", 16], // Link-local & cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // RFC 1918 Private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // RFC 1918 Private
  ["198.18.0.0", 15], // Benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved & broadcast (255.255.255.255)
];

/**
 * Expands a valid IPv6 literal into 8 16-bit unsigned integers.
 * Handles embedded IPv4 tails like `::ffff:127.0.0.1` and strips zone IDs.
 */
export function parseIpv6ToGroups(rawIp: string): number[] | null {
  const stripped = rawIp.split("%")[0].replace(/^\[|\]$/g, "").toLowerCase();
  if (!stripped) return null;

  let working = stripped;
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4Tail = working.slice(lastColon + 1);
    const v4Int = ipv4ToInt(ipv4Tail);
    if (v4Int === null) return null;
    const high = ((v4Int >>> 16) & 0xffff).toString(16);
    const low = (v4Int & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${high}:${low}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  const left =
    doubleColonParts[0] === "" ? [] : doubleColonParts[0].split(":");
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1] !== ""
      ? doubleColonParts[1].split(":")
      : [];

  const missingGroups = 8 - (left.length + right.length);
  if (doubleColonParts.length === 1 && missingGroups !== 0) return null;
  if (doubleColonParts.length === 2 && missingGroups < 1) return null;

  const fullGroups = [
    ...left,
    ...Array<string>(Math.max(0, missingGroups)).fill("0"),
    ...right,
  ];
  if (fullGroups.length !== 8) return null;

  const nums: number[] = [];
  for (const g of fullGroups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(parseInt(g, 16));
  }
  return nums;
}

/**
 * Returns true if the given IPv4 or IPv6 address is private, loopback, link-local,
 * multicast, reserved, cloud-metadata, or IPv4-mapped/translated to a blocked IPv4 range.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0];
  const ipVersion = net.isIP(cleaned);

  if (ipVersion === 4) {
    const ipInt = ipv4ToInt(cleaned);
    if (ipInt === null) return true;
    return BLOCKED_IPV4_CIDRS.some(([base, prefix]) =>
      inIpv4Cidr(ipInt, base, prefix)
    );
  }

  if (ipVersion === 6) {
    const groups = parseIpv6ToGroups(cleaned);
    if (!groups) return true;

    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

    // :: (unspecified) and ::1 (loopback)
    const firstSevenZero =
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0 &&
      g6 === 0;
    if (firstSevenZero && (g7 === 0 || g7 === 1)) return true;

    // IPv4-mapped IPv6 (::ffff:0:0/96) or IPv4-compatible (::/96)
    const isIpv4Mapped =
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      (g5 === 0xffff || g5 === 0);
    if (isIpv4Mapped) {
      const embeddedV4 = ((g6 << 16) | g7) >>> 0;
      return BLOCKED_IPV4_CIDRS.some(([base, prefix]) =>
        inIpv4Cidr(embeddedV4, base, prefix)
      );
    }

    // NAT64 well-known prefix 64:ff9b::/96 or 64:ff9b:1::/48
    if (g0 === 0x0064 && g1 === 0xff9b) {
      const embeddedV4 = ((g6 << 16) | g7) >>> 0;
      return BLOCKED_IPV4_CIDRS.some(([base, prefix]) =>
        inIpv4Cidr(embeddedV4, base, prefix)
      );
    }

    // 6to4 (2002::/16) — embeds IPv4 in g1:g2
    if (g0 === 0x2002) {
      const embeddedV4 = ((g1 << 16) | g2) >>> 0;
      return BLOCKED_IPV4_CIDRS.some(([base, prefix]) =>
        inIpv4Cidr(embeddedV4, base, prefix)
      );
    }

    // Teredo (2001:0000::/32) — block conservatively
    if (g0 === 0x2001 && g1 === 0x0000) return true;

    // Documentation (2001:db8::/32) & ORCHID (2001:10::/28, 2001:20::/28)
    if (g0 === 0x2001 && (g1 === 0x0db8 || (g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020)) {
      return true;
    }

    // Discard-only (0100::/64)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

    // Unique Local Addresses (fc00::/7)
    if ((g0 & 0xfe00) === 0xfc00) return true;

    // Link-local unicast (fe80::/10) and deprecated site-local (fec0::/10)
    if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;

    // Multicast (ff00::/8)
    if ((g0 & 0xff00) === 0xff00) return true;

    return false;
  }

  // Unrecognized IP format — fail closed
  return true;
}

/**
 * Performs synchronous lexical URL validation (scheme, credentials, hostname, IP literals).
 * Always pair with `resolveAndValidateTarget()` before any network connection.
 */
export function parseAndValidateUrlSyntax(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeUrlError("invalid_url", "Enter a valid HTTP or HTTPS URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError(
      "unsafe_scheme",
      "Only http:// and https:// URLs are permitted."
    );
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError(
      "embedded_credentials",
      "URLs containing embedded username or password credentials are not allowed."
    );
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) {
    throw new UnsafeUrlError("invalid_host", "Target URL must include a hostname.");
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new UnsafeUrlError("invalid_port", "Target URL port is invalid.");
    }
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new UnsafeUrlError(
      "blocked_host",
      "Localhost, internal, and cloud metadata hostnames are not permitted."
    );
  }

  const unbracketed = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(unbracketed) !== 0) {
    if (isBlockedIpAddress(unbracketed)) {
      throw new UnsafeUrlError(
        "blocked_ip",
        "Private, loopback, link-local, multicast, or reserved IP addresses are not permitted."
      );
    }
  } else if (!hostname.includes(".")) {
    throw new UnsafeUrlError(
      "blocked_host",
      "Single-label internal hostnames are not permitted. Use a public domain name."
    );
  }

  return parsed;
}

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Validates URL syntax, resolves DNS once, ensures EVERY returned A/AAAA record
 * is a permitted public IP address, and returns the pinned destination IP so the
 * outbound HTTP client connects directly to that verified address (defending
 * against DNS rebinding).
 */
export async function resolveAndValidateTarget(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<ResolvedSafeTarget> {
  const parsed = parseAndValidateUrlSyntax(rawUrl);
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const unbracketed = hostname.replace(/^\[|\]$/g, "");

  const ipFamily = net.isIP(unbracketed);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isBlockedIpAddress(unbracketed)) {
      throw new UnsafeUrlError(
        "blocked_ip",
        "Destination IP address is not a permitted public address."
      );
    }
    return {
      url: parsed,
      hostname: unbracketed,
      address: unbracketed,
      family: ipFamily,
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(hostname);
  } catch {
    throw new UnsafeUrlError(
      "dns_resolution_failed",
      "Could not resolve target hostname."
    );
  }

  if (!records || records.length === 0) {
    throw new UnsafeUrlError(
      "dns_resolution_failed",
      "Target hostname returned no DNS records."
    );
  }

  // Reject the host if ANY resolved address falls inside a blocked/private range
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new UnsafeUrlError(
        "blocked_resolved_ip",
        "Target hostname resolves to a restricted private, loopback, or metadata IP address."
      );
    }
  }

  // Prefer IPv4 when both exist for reliable cloud egress compatibility, else use first valid record
  const preferred =
    records.find((r) => r.family === 4) ?? records[0];

  return {
    url: parsed,
    hostname,
    address: preferred.address,
    family: preferred.family === 6 ? 6 : 4,
  };
}
