// The outbound-fetch guard for the M4 scraper's Fetcher (plan 11.6, finding F14), written now as pure functions so
// it can be tested in M1. A target is allowed only if it is http(s) on the default port, carries no credentials, and
// every address its host resolves to is public. The fetcher must connect to the address checked here (pinned), never
// resolve again, and run every redirect hop through the same check.
//
// IPv4 forms such as 2130706433, 0x7f000001, 0177.0.0.1 and 127.1 are normalised by the WHATWG URL parser before the
// check, so the check only ever sees dotted-decimal IPv4 or bracketed IPv6.

export type TargetCheck =
  | { ok: true; url: string; host: string; address: string }
  | { ok: false; reason: "bad_url" | "scheme" | "credentials" | "port" | "unresolved" | "private_address" };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const ipv4Value = (ip: string): number | null => {
  const m = IPV4.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] ?? 0) * 2 ** 24) + ((parts[1] ?? 0) << 16) + ((parts[2] ?? 0) << 8) + (parts[3] ?? 0);
};

/** Special-purpose IPv4 blocks (IANA registry): nothing in these is a public brand site. */
const IPV4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const inV4Block = (value: number, [base, bits]: [string, number]) => {
  const b = ipv4Value(base) ?? 0;
  const size = 2 ** (32 - bits);
  return value >= b && value < b + size;
};
const isPublicV4 = (ip: string) => {
  const v = ipv4Value(ip);
  return v !== null && !IPV4_BLOCKED.some((block) => inV4Block(v, block));
};

/** Eight 16-bit groups, or null. Accepts "::" compression and a trailing dotted IPv4. */
const ipv6Groups = (input: string): number[] | null => {
  let ip = input.toLowerCase();
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4) {
    const v = ipv4Value(v4[1] ?? "");
    if (v === null) return null;
    ip = `${ip.slice(0, -(v4[1] ?? "").length)}${(v >>> 16).toString(16)}:${(v & 0xffff).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const part = (s: string) => (s === "" ? [] : s.split(":"));
  const head = part(halves[0] ?? "");
  const tail = halves.length === 2 ? part(halves[1] ?? "") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
};

const isPublicV6 = (ip: string) => {
  const g = ipv6Groups(ip);
  if (!g) return false;
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, h = 0, i = 0] = g;
  const embeddedV4 = `${h >> 8}.${h & 255}.${i >> 8}.${i & 255}`;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0) {
    // ::ffff:a.b.c.d (IPv4-mapped) is judged by the IPv4 inside. Everything else here (::, ::1, the deprecated
    // IPv4-compatible ::a.b.c.d) is refused.
    return f === 0xffff ? isPublicV4(embeddedV4) : false;
  }
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return isPublicV4(embeddedV4); // NAT64
  if ((a & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((a & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
  if ((a & 0xff00) === 0xff00) return false; // multicast
  if (a === 0x2001 && b === 0x0db8) return false; // documentation
  if (a === 0x0100 && b === 0 && c === 0 && d === 0) return false; // discard-only
  if (a === 0x2002) return isPublicV4(`${b >> 8}.${b & 255}.${c >> 8}.${c & 255}`); // 6to4
  return true;
};

/** True only for a public unicast address, IPv4 or IPv6 (with or without brackets). */
export const isPublicAddress = (ip: string): boolean => {
  const bare = ip.replace(/^\[|\]$/g, "");
  return IPV4.test(bare) ? isPublicV4(bare) : bare.includes(":") ? isPublicV6(bare) : false;
};

/**
 * Checks one target. `resolvedIps` is what the host's DNS lookup returned (ignored for an IP literal). The returned
 * `address` is the one the fetcher must connect to: the first resolved address, used for this request only.
 */
export const isAllowedTarget = (url: string, resolvedIps: readonly string[]): TargetCheck => {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, reason: "bad_url" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "scheme" };
  if (u.username !== "" || u.password !== "") return { ok: false, reason: "credentials" };
  if (u.port !== "") return { ok: false, reason: "port" };
  const host = u.hostname;
  const literal = IPV4.test(host) || host.startsWith("[");
  const addresses = literal ? [host.replace(/^\[|\]$/g, "")] : [...resolvedIps];
  if (!addresses.length) return { ok: false, reason: "unresolved" };
  // Every address must be public: a host answering with one public and one private address is refused.
  if (!addresses.every(isPublicAddress)) return { ok: false, reason: "private_address" };
  return { ok: true, url: u.href, host, address: addresses[0] ?? "" };
};

/**
 * Resolves the host once and checks the answer. The fetcher connects to `address` and must not look the name up
 * again, so a DNS answer that changes between the check and the connection (rebinding) cannot reach a private host.
 */
export const checkAndPin = async (url: string, resolve: (host: string) => Promise<readonly string[]>): Promise<TargetCheck> => {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return { ok: false, reason: "bad_url" };
  }
  const literal = IPV4.test(host) || host.startsWith("[");
  return isAllowedTarget(url, literal ? [] : await resolve(host));
};

/** A redirect is a new target: its Location, made absolute against the current URL, goes through the full check. */
export const checkRedirect = (currentUrl: string, location: string, resolve: (host: string) => Promise<readonly string[]>): Promise<TargetCheck> => {
  let next: string;
  try {
    next = new URL(location, currentUrl).href;
  } catch {
    return Promise.resolve({ ok: false, reason: "bad_url" });
  }
  return checkAndPin(next, resolve);
};
