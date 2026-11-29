import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "vpndetection";

function ipv4OrIpv6(description: string) {
  return s.anyOf(description, [s.string({ format: "ipv4", description }), s.string({ format: "ipv6", description })]);
}

const ipInputSchema = s.object(
  "The input payload for one IP lookup.",
  {
    ip: ipv4OrIpv6("The IPv4 or IPv6 address to check."),
  },
  { required: ["ip"] },
);

const providerDetailSchema = (description: string) =>
  s.looseObject(description, {
    provider: s.string("The provider's ID, or an empty string where none is known."),
    provider_name: s.string("The provider's name, or an empty string where none is known."),
  });

const ipLookupOutputSchema = s.looseObject(
  "The VPN, proxy and network data VPNDetection returns for the address. An omitted flag means the lookup supplied no classification for that flag.",
  {
    ip: s.string("The queried IP address."),
    hostname: s.string("The reverse DNS hostname of the IP address, or an empty string."),
    is_bogon: s.boolean("Whether the IP address is reserved space, such as a private or documentation range."),
    is_vpn: s.boolean(
      "Whether the IP address is VPN infrastructure. Omitted after a free-key organization uses its first 1,000 lookups of the UTC day.",
    ),
    is_tor: s.boolean("Whether the IP address is a Tor node."),
    is_relay: s.boolean("Whether the IP address is privacy relay egress, such as iCloud Private Relay."),
    is_anycast: s.boolean("Whether the IP address is anycast."),
    is_hosting: s.boolean("Whether the IP address belongs to a hosting or cloud provider. With an API key."),
    is_cdn: s.boolean("Whether the IP address belongs to a CDN. With an API key."),
    is_bot: s.boolean(
      "Whether an automated client, such as a search engine's crawler, uses the IP address. Included in full results on paid plans and for the first 1,000 lookups per organization each UTC day with a free key.",
    ),
    is_resproxy: s.boolean("Whether the IP address was seen in a residential proxy pool. With an API key."),
    is_dcproxy: s.boolean("Whether the IP address is a datacenter proxy service's. With an API key."),
    is_mobproxy: s.boolean("Whether the IP address was seen in a mobile proxy pool. With an API key."),
    is_pubproxy: s.boolean("Whether a public proxy runs on the IP address. With an API key."),
    vpn: providerDetailSchema("The VPN provider behind the IP address. With an API key."),
    relay: providerDetailSchema("The privacy relay behind the IP address."),
    location: s.looseObject("The location of the IP address; city-level fields come with an API key.", {
      continent: s.string("The continent code."),
      continent_name: s.string("The continent name."),
      country: s.string("The ISO 3166-1 alpha-2 country code."),
      country_name: s.string("The country name."),
      timezone: s.string("The IANA time zone of the address."),
    }),
    asn: s.looseObject("The autonomous system that announces the IP address.", {
      asn: s.integer("The autonomous system number."),
      name: s.string("The autonomous system name."),
      domain: s.string("The autonomous system's domain."),
      type: s.string("The autonomous system type, such as isp, hosting, business, or education. With an API key."),
      prefix: s.string("The announced prefix that contains the IP address."),
      country: s.string("The country the autonomous system is registered in."),
    }),
  },
  { required: ["ip"] },
);

export const actions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "lookup_ip",
    operationType: "read",
    description:
      "Check whether one IPv4 or IPv6 address is a VPN, Tor node or privacy relay, with its country, ASN and hostname. An API key adds the proxy, hosting and CDN flags and the VPN's provider, as its plan allows.",
    inputSchema: ipInputSchema,
    outputSchema: ipLookupOutputSchema,
  }),
];
