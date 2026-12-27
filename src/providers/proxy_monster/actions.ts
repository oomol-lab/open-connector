import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "proxy_monster";
const products = ["residential", "unlimited", "isp", "datacenter", "rotating_datacenter", "ipv6", "mobile"];
const serviceStatuses = [
  "pending",
  "provisioning",
  "preparing",
  "active",
  "suspended",
  "expired",
  "cancelled",
  "failed",
];

const productSchema = s.stringEnum("The proxy product.", products);
const serviceIdSchema = s.nonEmptyString("The service ID returned by list_services.", { maxLength: 64 });
const countrySchema = s.stringPattern("^[A-Za-z]{2}$", {
  description: "ISO 3166-1 alpha-2 country code, such as US or GB.",
});
const fromSchema = s.date("First day to include, YYYY-MM-DD in UTC. Defaults to 30 days ago.");
const toSchema = s.date("Last day to include, YYYY-MM-DD in UTC. Defaults to today.");
const nullableDateTime = (description: string): JsonSchema => s.nullable(s.dateTime(description));

const moneySchema = s.looseRequiredObject("An amount of money.", {
  amount_cents: s.integer("The amount in cents."),
  currency: s.string("The currency code, USD."),
});
const trafficSchema = s.looseRequiredObject(
  "Residential traffic counters in bytes. 1 GB is 1,000 MB of 1,048,576 bytes.",
  {
    purchased_bytes: s.integer("Traffic bought."),
    used_bytes: s.integer("Traffic used."),
    remaining_bytes: s.integer("Traffic left."),
  },
);
const serviceProperties: Record<string, JsonSchema> = {
  id: s.string("The service ID."),
  product: productSchema,
  status: s.stringEnum(
    "The service status. preparing means paid, with access details not published yet.",
    serviceStatuses,
  ),
  label: s.nullableString("The label set by the customer."),
  external_ref: s.nullableString("The customer's own reference."),
  quantity: s.integer("The quantity bought, counted in unit."),
  unit: s.string("The unit of quantity, such as gb or ip."),
  country: s.nullableString("The country of the service, when it has one."),
  auto_renew: s.boolean("Whether the service renews automatically."),
  expires_at: nullableDateTime("When the service ends, or null when it does not expire."),
  created_at: s.dateTime("When the service was created."),
  traffic: s.nullable(trafficSchema),
};
const accessSchema = s.looseRequiredObject("Connection details of the service.", {
  host: s.nullableString("The gateway host, or null for dedicated IPs. Use get_proxy_list for those."),
  ports: s.looseRequiredObject("The gateway ports.", {
    http: s.nullableInteger("The HTTP port."),
    socks5: s.nullableInteger("The SOCKS5 port."),
  }),
  username: s.nullableString("The proxy username."),
  password: s.nullableString("The proxy password. Treat it as a secret."),
  ip_allowlist: s.stringArray("IP addresses allowed to connect without a password."),
});

export const proxyMonsterActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description: "Get the connected proxy.monster account with its balance and the scopes of the API token.",
    inputSchema: s.actionInput({}),
    outputSchema: s.looseRequiredObject("The connected account.", {
      id: s.string("The account ID."),
      email: s.string("The account email address."),
      name: s.nullableString("The account holder's name."),
      balance: s.describe(moneySchema, "The balance available for orders."),
      token: s.looseRequiredObject("The API token in use.", {
        id: s.string("The token ID."),
        scopes: s.stringArray("The scopes granted to the token."),
        expires_at: nullableDateTime("When the token expires, or null when it does not."),
      }),
    }),
  }),
  defineProviderAction(service, {
    name: "list_products",
    operationType: "read",
    description: "List the proxy products with their prices, billing terms, countries and stock.",
    inputSchema: s.actionInput({}),
    outputSchema: s.actionOutput({
      data: s.array(
        "The products.",
        s.looseRequiredObject("A proxy product.", {
          id: productSchema,
          name: s.string("The product name."),
          unit: s.string("The unit the product is sold in."),
          orderable: s.boolean("Whether the product can be ordered now."),
          billing: s.stringEnum("How the product is billed. Prepaid traffic never expires.", [
            "prepaid_traffic",
            "monthly",
            "fixed_term",
          ]),
          countries: s.nullable(s.stringArray("Country codes on offer.")),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "get_quote",
    operationType: "read",
    description:
      "Price a proxy order without buying anything. residential needs gb; isp and datacenter need quantity and country; unlimited needs mbps and days; rotating_datacenter needs days; ipv6 needs threads.",
    inputSchema: s.actionInput(
      {
        product: s.stringEnum(
          "The product to price.",
          products.filter((product) => product !== "mobile"),
        ),
        gb: s.positiveInteger("Traffic in GB, for residential."),
        quantity: s.positiveInteger("Number of IP addresses, for isp and datacenter."),
        country: countrySchema,
        months: s.withEnum(
          s.integer("Term in months: 1, 3 or 6 for isp, 1 for datacenter and ipv6. Defaults to 1."),
          [1, 3, 6],
        ),
        mbps: s.positiveInteger("Speed in Mbps, for unlimited."),
        days: s.nonNegativeInteger(
          "Term in days: 1, 7, 30 or 60 for unlimited (0 is one hour at 200 Mbps), and 1, 7 or 30 for rotating_datacenter.",
        ),
        threads: s.positiveInteger("Number of threads, for ipv6."),
        promo_code: s.nonEmptyString("A promo code to try.", { maxLength: 40 }),
      },
      ["product"],
    ),
    outputSchema: s.looseRequiredObject("The price of the order.", {
      product: productSchema,
      quantity: s.integer("The quantity priced."),
      unit: s.string("The unit of quantity."),
      unit_price: s.describe(moneySchema, "The price of one unit."),
      subtotal: s.describe(moneySchema, "The price before discounts."),
      discount: s.describe(moneySchema, "All discounts together."),
      total: s.describe(moneySchema, "The price to pay."),
      description: s.string("A readable summary of the order."),
      promo_error: s.nullableString("Why the promo code was not applied, or null."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_services",
    operationType: "read",
    description: "List the proxy services of the account, with their status, expiry and traffic.",
    inputSchema: s.actionInput({
      product: productSchema,
      status: s.stringEnum("Keep only services in this status.", serviceStatuses),
      limit: s.integer("Page size. Defaults to 25.", { minimum: 1, maximum: 500 }),
      cursor: s.nonEmptyString("The next_cursor of the previous page.", { maxLength: 200 }),
    }),
    outputSchema: s.actionOutput({
      data: s.array("The services.", s.looseRequiredObject("A proxy service.", serviceProperties)),
      has_more: s.boolean("Whether another page exists."),
      next_cursor: s.nullableString("The cursor of the next page, or null on the last one."),
    }),
    followUpActions: ["proxy_monster.get_service", "proxy_monster.get_proxy_list"],
  }),
  defineProviderAction(service, {
    name: "get_service",
    operationType: "read",
    description: "Get one proxy service with its connection details, including the proxy username and password.",
    inputSchema: s.actionInput({ service_id: serviceIdSchema }, ["service_id"]),
    outputSchema: s.looseRequiredObject("A proxy service with its connection details.", {
      ...serviceProperties,
      access: s.nullable(accessSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "get_proxy_list",
    operationType: "read",
    description:
      "Get ready-to-use proxy lines for a service, with optional country targeting and sticky sessions on gateway products. The lines contain credentials unless format is host_port.",
    inputSchema: s.actionInput(
      {
        service_id: serviceIdSchema,
        format: s.stringEnum("The line format. Defaults to host_port_user_pass.", [
          "host_port_user_pass",
          "user_pass_at_host_port",
          "url",
          "host_port",
        ]),
        protocol: s.stringEnum("The proxy protocol. Defaults to http.", ["http", "https", "socks5"]),
        quantity: s.integer("Number of lines, for gateway products. Defaults to 1.", { minimum: 1, maximum: 10000 }),
        country: countrySchema,
        session: s.stringEnum("Whether each request changes IP or a line keeps the same IP.", ["rotating", "sticky"]),
        session_minutes: s.integer("How long a sticky session keeps its IP, in minutes.", {
          minimum: 1,
          maximum: 1440,
        }),
      },
      ["service_id"],
    ),
    outputSchema: s.actionOutput({
      service_id: s.string("The service ID."),
      product: productSchema,
      format: s.string("The line format used."),
      protocol: s.string("The proxy protocol used."),
      count: s.integer("The number of lines."),
      lines: s.stringArray("The proxy lines."),
      warnings: s.stringArray("Remarks about options that were adjusted or ignored."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_usage",
    operationType: "read",
    description: "Get daily traffic and request counts for the whole account or for one service.",
    inputSchema: s.actionInput({ from: fromSchema, to: toSchema, service_id: serviceIdSchema }),
    outputSchema: s.actionOutput({
      from: s.string("The first day covered."),
      to: s.string("The last day covered."),
      data: s.array(
        "One entry per service and day.",
        s.looseRequiredObject("The usage of one service on one day.", {
          service_id: s.string("The service ID."),
          product: productSchema,
          day: s.date("The day, in UTC."),
          bytes: s.integer("Traffic used, in bytes."),
          requests: s.integer("Number of requests."),
        }),
      ),
    }),
  }),
];
