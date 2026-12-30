import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "skip_the_rest";

const kindInput = s.nonEmptyString("The kind of software, by its kind value in list_kinds, such as hours.");
const toolInput = s.nonEmptyString(
  "The tool: its name, its tool value in an earlier answer, or the address of its site.",
);

const caseInputs = {
  people: s.nonNegativeInteger("How many people will use it."),
  amounts: s.record(
    "How much is needed of the other things that the price depends on, by the point value in list_kinds, such as projects or invoices. Things counted over time are per month.",
    s.nonNegativeInteger("The amount needed."),
  ),
  pay: s.stringEnum(
    "year gives whatever costs least over a year, paid at once. month leaves out what is only sold by the year. Without it, prices are by the month with the yearly saving beside them.",
    ["month", "year"],
  ),
  must: s.stringArray("Points the tool has to have, each written as the ask value in list_kinds.", { minItems: 1 }),
};

/** The trades that the API tells apart. It refuses any other one. */
const trades = [
  "hospitality",
  "web-shop",
  "shop",
  "beauty",
  "health",
  "law",
  "building",
  "cleaning",
  "school",
  "sport",
  "agency",
  "charity",
  "property",
  "factory",
  "transport",
  "finance",
  "software",
  "security",
  "farm",
] as const;

const toolFields = {
  tool: s.string("The value that identifies this tool in the other actions."),
  name: s.string("The name of the tool."),
  page: s.url("The page about this tool on Skip The Rest."),
};

const costSchema = s.looseObject("What the tool costs in this case.", {
  says: s.string("The price in words. It says so when the price is not known."),
  a_month: s.number("The cost per month. Missing when it is not known."),
  a_year: s.number("The cost of twelve months."),
  currency: s.string("The currency the maker charges in, such as usd. Prices are never converted."),
  plan: s.string("The plan that this case needs."),
  how: s.string("How the amount is made up, or why it is not known."),
  a_year_at_once: s.unknownObject("What it costs when a year is paid at once, where that is cheaper."),
  seen_at: s.array(
    "The maker's pages that the price rests on.",
    s.looseObject("One source.", {
      page: s.url("The page of the maker."),
      words: s.string("The words on that page, written by the maker."),
      seen: s.date("The day the words were last seen there."),
    }),
  ),
});

const changeSchema = s.looseObject("One change.", {
  day: s.date("The day the change was seen."),
  tool: s.string("The tool it is about."),
  name: s.string("The name of the tool."),
  what: s.string("What changed: price, plan, limit, point, closed or name."),
  says: s.string("The change in words."),
  was: s.string("What it was before."),
  now: s.string("What it is now."),
  dearer: s.boolean("Whether a price went up."),
  page: s.url("The page of the maker that shows it."),
});

const kindSchema = s.looseObject("One kind of software.", {
  kind: s.string("The value that identifies this kind in the other actions."),
  name: s.string("The name of the kind."),
  is: s.string("What this kind of software does."),
  tools: s.integer("How many tools of this kind there are."),
  points: s.array(
    "What is compared in this kind. Only present when one kind was asked for.",
    s.looseObject("One point.", {
      point: s.string("The value that identifies the point."),
      name: s.string("The name of the point."),
      means: s.string("What a yes means exactly, or what is counted."),
      ask: s.string("How to ask for it in must, nice, not or amounts."),
    }),
  ),
  all: s.array(
    "The tools of this kind. Only present when one kind was asked for.",
    s.looseObject("One tool.", toolFields),
  ),
});

const toolSummary = (description: string, fields: Record<string, JsonSchema> = {}): JsonSchema =>
  s.looseObject(description, { ...toolFields, costs: s.string("What it costs in this case, in words."), ...fields });

export const skipTheRestActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_kinds",
    operationType: "read",
    description:
      "List the kinds of software that can be compared, such as time tracking or invoicing. Give one kind to also get its tools and the points to filter on in find_tools.",
    inputSchema: s.object("Which kind to describe.", { kind: kindInput }, { optional: ["kind"] }),
    outputSchema: s.looseRequiredObject("The kinds.", { kinds: s.array("The kinds of software.", kindSchema) }),
  }),
  defineProviderAction(service, {
    name: "find_tools",
    operationType: "read",
    description:
      "Find the software that fits a team, from a description in words, from filters, or from both. Returns at most three first choices with their price for this case, the others that fit, and why well-known tools do not.",
    inputSchema: s.requireAnyProperty(
      s.object(
        "What the team needs. Filters go before the words.",
        {
          words: s.nonEmptyString("The need in plain words, such as invoices for six people under $50 a month."),
          kind: kindInput,
          ...caseInputs,
          nice: s.stringArray("Points that are welcome but not required, written like must.", { minItems: 1 }),
          not: s.stringArray("Points the tool must not have, written like must.", { minItems: 1 }),
          uses: s.stringArray("Names of software the team keeps using beside the new tool.", { minItems: 1 }),
          leaves: s.stringArray("Names of tools the team wants to replace.", { minItems: 1 }),
          trade: s.array(
            "What the firm does. It only leaves out tools that their maker sells to other trades alone.",
            s.stringEnum("One trade.", trades),
            { minItems: 1 },
          ),
          under: s.number("The most the whole team wants to pay. 0 means it has to be free.", { minimum: 0 }),
          money: s.stringEnum("The currency of under. Defaults to usd.", ["usd", "eur", "gbp"]),
          per: s.stringEnum("The period of under. Defaults to month.", ["month", "year"]),
        },
        {
          optional: [
            "words",
            "kind",
            "people",
            "amounts",
            "pay",
            "must",
            "nice",
            "not",
            "uses",
            "leaves",
            "trade",
            "under",
            "money",
            "per",
          ],
        },
      ),
      ["words", "kind"],
    ),
    outputSchema: s.looseObject("The tools that fit.", {
      says: s.string("How many tools fit, and of how many."),
      answer: s.string("What to take and why, in words."),
      for: s.string("The case the prices are for."),
      asked: s.unknownObject("The question as it was understood, in the fields of this action."),
      first: s.array(
        "At most three first choices.",
        toolSummary("One tool.", {
          surely_fits: s.boolean("False when not everything needed to be sure is known."),
          costs: costSchema,
        }),
      ),
      others_that_fit: s.array("The other tools that fit.", toolSummary("One tool.")),
      others_that_may_fit: s.array("Tools of which not enough is known.", toolSummary("One tool.")),
      kinds: s.array("The kinds to choose from when the words do not say which one is meant.", kindSchema),
      page: s.url("The same answer as a page for a person."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_cost",
    operationType: "read",
    description:
      "Work out what one tool costs for an exact number of people, which plan that takes, how the amount is made up and what it becomes with more or fewer people.",
    inputSchema: s.object(
      "The tool and the case.",
      { tool: toolInput, kind: kindInput, ...caseInputs },
      { optional: ["kind", "people", "amounts", "pay", "must"] },
    ),
    outputSchema: s.looseRequiredObject(
      "The cost of the tool.",
      {
        ...toolFields,
        for: s.string("The case the price is for. Without a case it is the one most people have."),
        costs: costSchema,
        sum: s.array("Each part of the amount.", s.unknownObject("One part.")),
        with_more_or_less: s.array("The cost in some other cases.", s.unknownObject("One case.")),
      },
      { optional: ["page", "sum", "with_more_or_less"] },
    ),
  }),
  defineProviderAction(service, {
    name: "compare_tools",
    operationType: "read",
    description:
      "Put two to four tools of one kind beside each other: what each costs in the same case and what each has.",
    inputSchema: s.object(
      "The tools and the case.",
      {
        tools: s.stringArray("The tools, each by its name, its tool value in an earlier answer, or its site.", {
          minItems: 2,
          maxItems: 4,
        }),
        kind: kindInput,
        ...caseInputs,
      },
      { optional: ["kind", "people", "amounts", "pay", "must"] },
    ),
    outputSchema: s.looseRequiredObject("The comparison.", {
      for: s.string("The case the prices are for."),
      tools: s.array("The tools with their cost.", toolSummary("One tool.", { costs: costSchema })),
      points: s.array(
        "What is compared.",
        s.looseObject("One point.", {
          point: s.string("The value that identifies the point."),
          name: s.string("The name of the point."),
          at: s.unknownObject("What each tool has of it, by its tool value."),
        }),
      ),
      page: s.url("The same comparison as a page for a person."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_tool",
    operationType: "read",
    description:
      "Get everything known about one tool: the verdict, who should and should not take it, every plan, its limits, alternatives and recent changes, with the source of each fact.",
    inputSchema: s.requiredObject("The tool.", { tool: toolInput }),
    outputSchema: s.looseRequiredObject(
      "The tool.",
      {
        ...toolFields,
        is: s.string("What the tool is, in one line."),
        stopped: s.date("The day the tool stopped. Everything else is then what it was."),
        kinds: s.array("The kinds it belongs to.", s.string("One kind.")),
        site: s.url("The site of the maker."),
        verdict: s.string("The verdict on the tool."),
        take_it_if: s.array("When it is a good choice.", s.string("One reason.")),
        leave_it_if: s.array("When it is not.", s.string("One reason.")),
        limits: s.array("Its limits.", s.string("One limit.")),
        plans: s.array("Every plan as the maker shows it.", s.unknownObject("One plan.")),
        points: s.array("What it has, with the source of each point.", s.unknownObject("One point.")),
        instead: s.array("What to take instead, and what each does better.", s.unknownObject("One alternative.")),
        changes: s.array("What changed, newest first.", changeSchema),
      },
      {
        optional: [
          "page",
          "is",
          "stopped",
          "site",
          "verdict",
          "take_it_if",
          "leave_it_if",
          "limits",
          "plans",
          "points",
          "instead",
          "changes",
        ],
      },
    ),
  }),
  defineProviderAction(service, {
    name: "list_changes",
    operationType: "read",
    description:
      "List what changed at the tools since a day: prices that went up or down, plans that came or went, and tools that stopped.",
    inputSchema: s.object(
      "Which changes to return.",
      {
        since: s.date("The first day to return, as YYYY-MM-DD. Defaults to 30 days ago."),
        tool: toolInput,
        kind: kindInput,
      },
      { optional: ["since", "tool", "kind"] },
    ),
    outputSchema: s.looseRequiredObject("The changes.", {
      since: s.date("The first day that was looked at."),
      changes: s.array("The changes, newest first.", changeSchema),
    }),
  }),
];
