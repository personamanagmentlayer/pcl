/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `net.resolves-public`: does every address the name resolves to belong
 * to the public internet? (ADR-015 D6, amendment A17)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `deny private_networks` decides IP literals syntactically; a **name** that
 * resolves to `10.0.0.5` is a DNS fact. This resolver resolves the host and
 * checks **every** address returned — not the first: a record set mixing one
 * public and one private address is refused, because the handler's own
 * resolution may pick either.
 *
 * Refused (not globally routable unicast), IPv4 and IPv6 alike: unspecified,
 * "this network", loopback, RFC 1918, CGNAT, link-local, IETF protocol
 * assignments, documentation ranges, benchmarking, 6to4 relay anycast,
 * multicast, reserved and broadcast; IPv6 ULA, site-local, multicast, discard,
 * documentation, Teredo/ORCHID ranges. An address **embedding** IPv4 —
 * IPv4-mapped `::ffff:a.b.c.d` (canonicalised to IPv4 first), IPv4-compatible
 * `::a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16` — is judged by the IPv4
 * it embeds.
 *
 * For an allow rule, all-public confirms and anything else withholds; for a
 * `deny private_networks` rule, any non-public address means the rule applies.
 * Either way a non-public address answers `deny`.
 *
 * **The limit, stated rather than hidden.** The handler resolves the name again
 * when it connects; a DNS answer that changes in between (rebinding) is not
 * seen. PCL cannot close that window — only the code that connects can, by
 * connecting to the address checked here or by re-checking at connect time.
 *
 * A lookup that fails, returns nothing, or returns an address that does not
 * parse throws; the runtime turns a throw into a denial.
 *
 * @module @pcl/access/resolvers/net-resolves-public
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import {
  canonicalEndpoint,
  canonicalHost,
  canonicalUrl,
  type CanonicalHost,
  type IpAddress,
} from '../canonical';
import { inCidr, parseCidr, type Cidr } from '../predicate';
import type {
  ResolverRequest,
  ResolverVerdict,
  ResourceResolver,
} from '../resolver-registry';

export const NET_RESOLVES_PUBLIC = 'net.resolves-public';

/** How names are resolved: every address, as the system resolver returns them. */
export type AddressLookup = (
  hostname: string
) => Promise<readonly { readonly address: string }[]>;

const SYSTEM_LOOKUP: AddressLookup = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

const cidrs = (list: readonly string[]): readonly Cidr[] =>
  list.map((text) => {
    const cidr = parseCidr(text);
    if (!cidr) throw new Error(`invalid built-in network ${text}`);
    return cidr;
  });

/** IANA special-purpose IPv4 ranges that are not public unicast. */
export const NON_PUBLIC_IPV4: readonly Cidr[] = cidrs([
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '255.255.255.255/32',
]);

/** IANA special-purpose IPv6 ranges that are not public unicast. */
export const NON_PUBLIC_IPV6: readonly Cidr[] = cidrs([
  '::/128',
  '::1/128',
  '100::/64',
  '2001::/23',
  '2001:db8::/32',
  '2001:10::/28',
  '3fff::/20',
  'fc00::/7',
  // Local-use NAT64 (RFC 8215): a site-chosen /48 whose IPv4 sits at a place
  // RFC 6052 sets by the prefix length a site picked, never at bytes 12-15.
  // Judged by its own range, never by the IPv4 it would embed (ADR-066 N17).
  '64:ff9b:1::/48',
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
]);

/** IPv6 prefixes that carry an IPv4 address, and where it sits. */
const EMBEDDING_IPV4: readonly { readonly cidr: Cidr; readonly at: number }[] =
  [
    { cidr: parseCidr('::/96')!, at: 12 },
    { cidr: parseCidr('64:ff9b::/96')!, at: 12 },
    { cidr: parseCidr('2002::/16')!, at: 2 },
  ];

/** Whether an address is public unicast, judging an embedded IPv4 by itself. */
export function isPublicAddress(ip: IpAddress): boolean {
  if (ip.version === 4) {
    return !NON_PUBLIC_IPV4.some((cidr) => inCidr(ip, cidr));
  }
  // `::` and `::1` sit inside `::/96`: decide them as themselves first.
  if (NON_PUBLIC_IPV6.some((cidr) => inCidr(ip, cidr))) return false;
  for (const { cidr, at } of EMBEDDING_IPV4) {
    if (inCidr(ip, cidr)) {
      return isPublicAddress({ version: 4, bytes: ip.bytes.slice(at, at + 4) });
    }
  }
  return true;
}

/** The host a request's canonical value names, by kind. */
function hostOf(request: ResolverRequest): CanonicalHost {
  const parsed =
    request.kind === 'url'
      ? canonicalUrl(request.value)
      : request.kind === 'endpoint'
        ? canonicalEndpoint(request.value)
        : request.kind === 'host'
          ? canonicalHost(request.value)
          : null;
  if (parsed === null) {
    throw new Error(
      `${NET_RESOLVES_PUBLIC} decides url, host and endpoint rules only`
    );
  }
  if (!parsed.ok)
    throw new Error(`not a canonical ${request.kind}: ${parsed.reason}`);
  const value = parsed.value;
  return value.kind === 'host' ? value : value.host;
}

/** Builds the resolver; the lookup is injectable for tests only. */
export function createNetResolvesPublic(
  lookup: AddressLookup = SYSTEM_LOOKUP
): ResourceResolver {
  return {
    id: NET_RESOLVES_PUBLIC,
    async resolve(request: ResolverRequest): Promise<ResolverVerdict> {
      const host = hostOf(request);

      let addresses: readonly IpAddress[];
      if (host.ip !== null) {
        addresses = [host.ip];
      } else {
        const answers = await lookup(host.value);
        if (answers.length === 0) {
          throw new Error(`"${host.value}" resolves to no address`);
        }
        addresses = answers.map(({ address }) => {
          const parsed = canonicalHost(address);
          if (!parsed.ok || parsed.value.ip === null) {
            throw new Error(
              'the resolver returned an address that does not parse'
            );
          }
          return parsed.value.ip;
        });
      }

      const publicCount = addresses.filter(isPublicAddress).length;
      return {
        verdict: publicCount === addresses.length ? 'allow' : 'deny',
        // Content-free: how many, never which.
        evidence: { addresses: addresses.length, public: publicCount },
      };
    },
  };
}
