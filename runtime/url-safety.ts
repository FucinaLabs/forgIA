import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "pi-coordinator",
  "ai-worker",
  "database",
  "forgia",
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return (
    ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
  );
}

function inCidr4(ip: number, base: string, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) === (ipv4ToInt(base) & mask);
}

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return (
    inCidr4(value, "0.0.0.0", 8) ||
    inCidr4(value, "10.0.0.0", 8) ||
    inCidr4(value, "100.64.0.0", 10) ||
    inCidr4(value, "127.0.0.0", 8) ||
    inCidr4(value, "169.254.0.0", 16) ||
    inCidr4(value, "172.16.0.0", 12) ||
    inCidr4(value, "192.0.0.0", 24) ||
    inCidr4(value, "192.0.2.0", 24) ||
    inCidr4(value, "192.168.0.0", 16) ||
    inCidr4(value, "198.18.0.0", 15) ||
    inCidr4(value, "198.51.100.0", 24) ||
    inCidr4(value, "203.0.113.0", 24) ||
    inCidr4(value, "224.0.0.0", 4) ||
    inCidr4(value, "240.0.0.0", 4)
  );
}

function extractMappedIpv4(normalized: string): string | null {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalized);
  if (dotted && isIP(dotted[1]!) === 4) return dotted[1]!;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version !== 6) return true;
  if (ip === "::" || ip === "::1") return true;
  const mapped = extractMappedIpv4(ip);
  if (mapped) return isBlockedIpv4(mapped);
  const firstHextet = Number.parseInt(ip.split(":", 1)[0] || "0", 16);
  // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast), 2001:db8::/32 (docs)
  if ((firstHextet & 0xfe00) === 0xfc00) return true;
  if ((firstHextet & 0xffc0) === 0xfe80) return true;
  if ((firstHextet & 0xff00) === 0xff00) return true;
  if (ip.startsWith("2001:db8:") || ip.startsWith("2001:0db8:")) return true;
  return false;
}

export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("url-invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("url-invalid");
  if (parsed.username || parsed.password) throw new Error("url-invalid");
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    BLOCKED_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  )
    throw new Error("url-not-allowed");
  if (isIP(host) !== 0) {
    if (isBlockedIp(host)) throw new Error("url-not-allowed");
    return parsed;
  }
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("url-not-allowed");
  }
  if (
    !addresses.length ||
    addresses.some((entry) => isBlockedIp(entry.address))
  )
    throw new Error("url-not-allowed");
  return parsed;
}

const MAX_REDIRECTS = 3;

export async function fetchPublicUrl(
  rawUrl: string,
  init: Omit<RequestInit, "redirect" | "credentials">,
): Promise<Response> {
  let current = await assertPublicUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(current.href, {
      ...init,
      credentials: "omit",
      redirect: "manual",
    });
    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      await response.body?.cancel().catch(() => undefined);
      if (hop === MAX_REDIRECTS) throw new Error("too-many-redirects");
      const next = new URL(response.headers.get("location")!, current);
      current = await assertPublicUrl(next.href);
      continue;
    }
    return response;
  }
  throw new Error("too-many-redirects");
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  if (!response.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
