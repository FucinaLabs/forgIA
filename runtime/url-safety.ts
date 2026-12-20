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

function expandIpv6(raw: string): number[] | null {
  const withoutZone = raw.split("%", 1)[0]!;
  let normalized = withoutZone;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1 or ::127.0.0.1) to two hex groups.
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split(".").map(Number);
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string) =>
    part ? part.split(":").map((group) => Number.parseInt(group, 16)) : [];
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (
    [...left, ...right].some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)
  )
    return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 0 : missing !== 0) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetsToIpv4(hi: number, lo: number): string {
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
  const groups = expandIpv6(ip);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const allZeroPrefix5 =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // ::/128 (unspecified) and ::1/128 (loopback)
  if (allZeroPrefix5 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1))
    return true;
  // ::ffff:0:0/96 (IPv4-mapped) and ::a.b.c.d (deprecated IPv4-compatible)
  if (allZeroPrefix5 && (g5 === 0xffff || g5 === 0))
    return isBlockedIpv4(hextetsToIpv4(g6, g7));
  // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0)
    return isBlockedIpv4(hextetsToIpv4(g6, g7));
  // 64:ff9b::/96 (NAT64 well-known prefix) and 64:ff9b:1::/48 (local-use NAT64)
  if (
    g0 === 0x0064 &&
    g1 === 0xff9b &&
    ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)
  )
    return g2 === 1 ? true : isBlockedIpv4(hextetsToIpv4(g6, g7));
  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // 2001::/32 (Teredo), 2001:db8::/32 (documentation)
  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) return true;
  // 2002::/16 (6to4 embeds IPv4 in groups 1..2)
  if (g0 === 0x2002) return isBlockedIpv4(hextetsToIpv4(g1, g2));
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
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
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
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

export async function readPublicPage(response: Response): Promise<string> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return `Impossibile leggere la pagina (HTTP ${response.status}).`;
  }
  const mime = (response.headers.get("content-type") || "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  if (
    mime &&
    !mime.startsWith("text/") &&
    mime !== "application/json" &&
    mime !== "application/xml" &&
    mime !== "application/xhtml+xml"
  ) {
    await response.body.cancel();
    return "Contenuto non testuale o binario non leggibile.";
  }

  const chunks: Uint8Array[] = [];
  let remaining = 256 * 1024;
  for await (const chunk of response.body) {
    const slice = chunk.subarray(0, remaining);
    chunks.push(slice);
    remaining -= slice.length;
    // Leaving the async iterator releases the stream even if a server
    // sends exactly the limit and then keeps the response open.
    if (!remaining) break;
  }
  let text = Buffer.concat(chunks).toString("utf8");
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    text = text
      .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return (
    text.trim().slice(0, 16000) || "Pagina vuota o solo script lato client."
  );
}
