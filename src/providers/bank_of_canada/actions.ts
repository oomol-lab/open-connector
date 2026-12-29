import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "bank_of_canada";

const searchInput = (what: string, example: string): JsonSchema =>
  s.object(
    `What to look for in the ${what}.`,
    {
      query: s.nonEmptyString(`The words to look for, such as ${example}. Put a phrase in double quotes.`),
      page: s.positiveInteger("The page of results, 50 on each. Defaults to 1."),
    },
    { optional: ["page"] },
  );

const pageFields = {
  page: s.integer("The page that was returned."),
  pageCount: s.integer("How many pages there are."),
  totalCount: s.integer("How many entries matched."),
};

const seriesFields = {
  id: s.string("The ID of the series, such as FXUSDCAD."),
  label: s.nullableString("The short name of the series."),
  description: s.nullableString("What the series measures."),
  unit: s.nullableString("The unit of the values, such as Percent or Canadian dollars per US dollar."),
  frequency: s.nullableString("How often a value is published, such as Business daily or Monthly."),
};

const groupFields = {
  id: s.string("The ID of the group, such as FX_RATES_DAILY."),
  label: s.nullableString("The name of the group."),
  description: s.nullableString("What the group contains."),
};

const periodFields = {
  recent: s.integer(
    "How many of the newest values to return for each series. Defaults to 10 and can't be combined with dates.",
    { minimum: 1, maximum: 1000 },
  ),
  startDate: s.date("The first day to return, as YYYY-MM-DD."),
  endDate: s.date("The last day to return, as YYYY-MM-DD."),
};
const periodRules = {
  optional: ["recent", "startDate", "endDate"],
  // The API refuses a number of values together with dates.
  allOf: [{ not: { required: ["recent", "startDate"] } }, { not: { required: ["recent", "endDate"] } }],
};

const seriesValuesSchema = s.array(
  "The series with their values.",
  s.requiredObject("One series.", {
    ...seriesFields,
    observations: s.array(
      "The values, newest first. Days without a value are left out.",
      s.requiredObject("One value.", {
        key: s.string(
          "The day of the value, or the first day of a longer period. A few series have a category such as 30 years or the ID of an auction instead.",
        ),
        value: s.anyOf("The value. Most are numbers but the details of an auction can be text such as an ISIN.", [
          s.number(),
          s.string(),
          { type: "null" },
        ]),
      }),
    ),
  }),
);

export const bankOfCanadaActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_series",
    operationType: "read",
    description:
      "Find data series by words in their name or description. Returns the IDs that get_observations needs. There are about 16,500 series.",
    inputSchema: searchInput("series", "overnight rate target or 10 year bond yield"),
    outputSchema: s.requiredObject("The matching series.", {
      series: s.array("The matching series.", s.requiredObject("One series.", seriesFields)),
      ...pageFields,
    }),
  }),
  defineProviderAction(service, {
    name: "search_groups",
    operationType: "read",
    description:
      "Find groups of series that belong together, such as all daily exchange rates. Returns the IDs that get_group_observations needs.",
    inputSchema: searchInput("groups", "exchange rates or bond yields"),
    outputSchema: s.requiredObject("The matching groups.", {
      groups: s.array("The matching groups.", s.requiredObject("One group.", groupFields)),
      ...pageFields,
    }),
  }),
  defineProviderAction(service, {
    name: "get_observations",
    operationType: "read",
    description:
      "Get the values of one or more series. Daily exchange rates are FXUSDCAD, FXEURCAD and so on, monthly averages FXMUSDCAD and yearly ones FXAUSDCAD. The policy interest rate is V39079.",
    inputSchema: s.object(
      "The series and the period.",
      {
        series: s.array("The IDs of the series, as returned by search_series.", s.nonEmptyString("A series ID."), {
          minItems: 1,
          maxItems: 20,
        }),
        ...periodFields,
      },
      periodRules,
    ),
    outputSchema: s.requiredObject("The values of the series.", { series: seriesValuesSchema }),
  }),
  defineProviderAction(service, {
    name: "get_group_observations",
    operationType: "read",
    description: "Get the values of all series in a group, such as FX_RATES_DAILY for every daily exchange rate.",
    inputSchema: s.object(
      "The group and the period.",
      { group: s.nonEmptyString("The ID of the group, as returned by search_groups."), ...periodFields },
      periodRules,
    ),
    outputSchema: s.requiredObject("The values of the group.", {
      group: s.requiredObject("The group.", groupFields),
      series: seriesValuesSchema,
    }),
  }),
];
