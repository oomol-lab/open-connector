import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const coordinates = s.requiredObject("Geographic coordinates in WGS84 degrees.", {
  latitude: s.number("Latitude in degrees.", { minimum: -90, maximum: 90 }),
  longitude: s.number("Longitude in degrees.", { minimum: -180, maximum: 180 }),
});
const location = s.object(
  "A location specified by exactly one address, coordinate pair, or Place ID.",
  {
    address: s.nonEmptyString("An address or specific place name including its city and country."),
    latLng: coordinates,
    placeId: s.nonEmptyString("A Google Maps Place ID."),
  },
  {
    optional: ["address", "latLng", "placeId"],
    oneOf: [{ required: ["address"] }, { required: ["latLng"] }, { required: ["placeId"] }],
  },
);
const locale = {
  languageCode: s.nonEmptyString("Language for localized results; defaults to English."),
  regionCode: s.nonEmptyString("Two-letter CLDR country or region code, such as US or CN."),
};
const extended = s.boolean(
  "Include review insights, offerings, atmosphere, visitor tips, or live facility details. Defaults to false; increases search_places billing to Pro and may increase latency.",
);
const routingPreference = s.stringEnum(
  "How traffic is used; defaults to traffic-unaware. Traffic-aware optimal uses Pro billing and is unsupported for WALK or BICYCLE.",
  ["ROUTING_PREFERENCE_UNSPECIFIED", "ROUTING_PREFERENCE_TRAFFIC_UNAWARE", "ROUTING_PREFERENCE_TRAFFIC_AWARE_OPTIMAL"],
);
const travelMode = s.stringEnum(
  "Travel mode; defaults to DRIVE. WALK routes are in beta and may lack sidewalks or pedestrian paths; display this warning for walking routes.",
  ["ROUTE_TRAVEL_MODE_UNSPECIFIED", "DRIVE", "WALK", "BICYCLE", "TRANSIT"],
);
const units = s.stringEnum("Weather units; defaults to METRIC. Use IMPERIAL for Fahrenheit and miles.", [
  "UNITS_SYSTEM_UNSPECIFIED",
  "IMPERIAL",
  "METRIC",
]);
const summary = s.string("Natural-language summary; zero-based citations refer to the corresponding result array.");
const contentToken = s.string("Google token for displaying returned places with supported visualization services.");
const failures = s.record(
  "Partial failures keyed by the zero-based input index; successful items remain available.",
  s.looseObject("Upstream error status with code, message, and optional details."),
);
const saveToMapsUrl = s.string(
  "Google-provided link to save or share successfully resolved places; do not construct this link yourself.",
);
export const googleMapsMcpActions: ActionDefinition[] = [
  defineProviderAction("google_maps_mcp", {
    name: "search_places",
    operationType: "read",
    requiredScopes: [],
    description:
      "Search Google Maps places with AI summaries and optional extended details. Include a location in textQuery or locationBias. Preserve and display returned place attribution.",
    inputSchema: s.object(
      "Google Maps place search arguments.",
      {
        textQuery: s.nonEmptyString(
          "Specific place search query; include requested attributes when asking for place details.",
        ),
        locationBias: s.requiredObject(
          "Bias results toward this circle; an explicit location in textQuery takes precedence.",
          {
            circle: s.object(
              "Search bias circle; omit radiusMeters to favor its center.",
              {
                center: coordinates,
                radiusMeters: s.number("Circle radius in meters, at most 50000.", {
                  minimum: 0,
                  maximum: 50000,
                }),
              },
              { optional: ["radiusMeters"] },
            ),
          },
        ),
        pageSize: s.integer("Maximum places to return; defaults to 5. Values above 5 use Pro billing.", {
          minimum: 1,
          maximum: 10,
        }),
        includeExtendedDetails: extended,
        ...locale,
      },
      {
        optional: ["locationBias", "pageSize", "includeExtendedDetails", "languageCode", "regionCode"],
      },
    ),
    outputSchema: s.looseObject("Place search results with attribution preserved inside each place.", {
      summary,
      contentToken,
      places: s.array(
        "Places referenced by summary citations.",
        s.looseObject("Place details, identifiers, links, and source attribution."),
      ),
    }),
  }),
  defineProviderAction("google_maps_mcp", {
    name: "lookup_weather",
    operationType: "read",
    requiredScopes: [],
    description:
      "Look up weather, air quality, and pollen. Explicitly select capabilities. Use the location's local date and hour; omit both for current conditions. Daily air quality returns the day's hourly series. Preserve each domain's attribution. Out-of-range domains may be omitted when other requested domains succeed.",
    inputSchema: s.object(
      "Environmental conditions lookup arguments.",
      {
        location,
        capabilities: s.array(
          "Environmental domains to retrieve. Select all three for broad outdoor conditions; pollen has no historical data and uses Pro billing.",
          s.stringEnum("One environmental domain.", ["WEATHER", "AIR_QUALITY", "POLLEN"]),
          { minItems: 1, uniqueItems: true },
        ),
        date: s.requiredObject(
          "Date in the location's local timezone. Weather: past 24 hours with hour, or 10 forecast days; air quality: past 30 days to next 4 days; pollen: today through +4 days. Historical air quality uses Pro billing.",
          {
            year: s.integer("Local calendar year.", { minimum: 1, maximum: 9999 }),
            month: s.integer("Local calendar month.", { minimum: 1, maximum: 12 }),
            day: s.integer("Local calendar day valid for the selected month.", {
              minimum: 1,
              maximum: 31,
            }),
          },
        ),
        hour: s.integer("Local hour from 0 to 23; requires date. Omit for daily results. Ignored for pollen.", {
          minimum: 0,
          maximum: 23,
        }),
        languageCode: locale.languageCode,
        unitsSystem: units,
        weatherOptions: s.object(
          "Weather-specific options; ignored unless WEATHER is requested. When WEATHER is requested, units must agree with top-level unitsSystem if both are supplied.",
          { unitsSystem: units },
          { optional: ["unitsSystem"] },
        ),
        airQualityOptions: s.object(
          "Air quality options; ignored unless AIR_QUALITY is requested.",
          {
            includePollutantConcentration: s.boolean("Include pollutant concentrations, sources, and effects."),
            indexRegionCode: s.nonEmptyString(
              "Two-letter country code for the local AQI scale alongside universal AQI.",
            ),
          },
          { optional: ["includePollutantConcentration", "indexRegionCode"] },
        ),
      },
      {
        optional: ["date", "hour", "languageCode", "unitsSystem", "weatherOptions", "airQualityOptions"],
        dependentRequired: { hour: ["date"] },
      },
    ),
    outputSchema: s.looseObject(
      "Environmental results; additional top-level weather fields are preserved. Weather timestamps use UTC; air quality timestamps include local offsets.",
      {
        weather: s.looseObject("Weather conditions with source attribution and available forecast or history data."),
        airQuality: s.looseObject("Air quality indices, hourly data, pollutant information, and attribution."),
        pollen: s.looseObject("Daily pollen forecasts, plant species, health recommendations, and attribution."),
        timeZone: s.string("Resolved IANA timezone for interpreting local dates and displaying weather times."),
        returnedLocation: s.looseObject("Resolved location for the returned conditions."),
        attribution: s.looseObject("Source attribution for top-level weather fields."),
      },
    ),
  }),
  defineProviderAction("google_maps_mcp", {
    name: "compute_routes",
    operationType: "read",
    requiredScopes: [],
    description:
      "Compute routes, distance, and duration without turn-by-turn navigation. Pass addresses directly without resolving them first. DRIVE results may include a retrievalToken valid for 10 minutes for search_along_route. Display route attribution.",
    inputSchema: s.object(
      "Route computation arguments.",
      {
        origin: location,
        destination: location,
        intermediateWaypoints: s.array(
          "Ordered stops, unsupported for TRANSIT. More than 10 stops use Pro billing.",
          location,
          { maxItems: 25 },
        ),
        travelMode,
        routingPreference,
        departureTime: s.string(
          "Departure time in RFC 3339 with timezone offset; mutually exclusive with arrivalTime. TRANSIT supports the past 7 to next 100 days; other modes support now to the next 365 days.",
          { format: "date-time" },
        ),
        arrivalTime: s.string(
          "Arrival time in RFC 3339 with timezone offset; mutually exclusive with departureTime. TRANSIT supports the past 7 to next 100 days; other modes support now to the next 365 days.",
          { format: "date-time" },
        ),
        locationBias: coordinates,
        computeAlternativeRoutes: s.boolean("Return available alternative routes; defaults to false."),
        includePolyline: s.boolean("Include encoded route geometry; defaults to false."),
      },
      {
        optional: [
          "intermediateWaypoints",
          "travelMode",
          "routingPreference",
          "departureTime",
          "arrivalTime",
          "locationBias",
          "computeAlternativeRoutes",
          "includePolyline",
        ],
        not: { required: ["departureTime", "arrivalTime"] },
      },
    ),
    outputSchema: s.looseObject("Computed route results.", {
      routes: s.array(
        "Routes ordered by recommendation; an empty array means no route was found.",
        s.looseObject("Route distance, duration, optional encodedPolyline, retrievalToken, and attribution."),
      ),
    }),
  }),
  defineProviderAction("google_maps_mcp", {
    name: "search_along_route",
    operationType: "read",
    requiredScopes: [],
    description:
      "Find places along a route with summaries and detour comparisons. Every request uses Pro billing. Prefer a prior DRIVE route's retrievalToken when available. Display attribution from each result's place.",
    inputSchema: s.object(
      "Along-route place search arguments.",
      {
        textQuery: s.nonEmptyString("Places to find along the route, such as coffee shops or EV chargers."),
        retrievalToken: s.nonEmptyString("Token from compute_routes for a DRIVE route; expires after 10 minutes."),
        encodedPolyline: s.nonEmptyString("Encoded DRIVE route geometry; detour summaries may be unavailable."),
        routeEndpoints: s.requiredObject("Route endpoints; required for WALK or BICYCLE.", {
          origin: location,
          destination: location,
        }),
        travelMode: s.stringEnum(
          "Travel mode; defaults to DRIVE. WALK and BICYCLE require routeEndpoints. TRANSIT is unsupported. Walking routes may lack sidewalks or pedestrian paths; display this warning.",
          ["ROUTE_TRAVEL_MODE_UNSPECIFIED", "DRIVE", "WALK", "BICYCLE"],
        ),
        routingPreference,
        includeExtendedDetails: extended,
        ...locale,
      },
      {
        optional: [
          "retrievalToken",
          "encodedPolyline",
          "routeEndpoints",
          "travelMode",
          "routingPreference",
          "includeExtendedDetails",
          "languageCode",
          "regionCode",
        ],
        oneOf: [{ required: ["retrievalToken"] }, { required: ["encodedPolyline"] }, { required: ["routeEndpoints"] }],
      },
    ),
    outputSchema: s.looseObject("Along-route search results.", {
      summary,
      contentToken,
      results: s.array(
        "Ranked places along the route referenced by summary citations.",
        s.looseObject("Place with attribution and optional detour distance and duration."),
      ),
    }),
  }),
  defineProviderAction("google_maps_mcp", {
    name: "resolve_names",
    operationType: "read",
    requiredScopes: [],
    description:
      "Resolve up to 20 specific place names or addresses to Google Maps Place IDs. Category searches and unspecified chain names are unsupported. Check failedRequests for partial failures and use the returned saveToMapsUrl for sharing. Do not resolve first when the next tool already accepts addresses.",
    inputSchema: s.object(
      "Batch place name resolution arguments.",
      {
        queries: s.array(
          "Specific place names or addresses to resolve.",
          s.requiredObject("One location query.", {
            text: s.nonEmptyString("Specific place name or address including enough geographic context."),
          }),
          { minItems: 1, maxItems: 20 },
        ),
        locationBias: s.requiredObject("Geographic bias; takes precedence over regionCode.", {
          viewport: s.requiredObject(
            "Nonempty viewport; low.longitude greater than high.longitude crosses the antimeridian.",
            { low: coordinates, high: coordinates },
          ),
        }),
        regionCode: locale.regionCode,
      },
      { optional: ["locationBias", "regionCode"] },
    ),
    outputSchema: s.looseObject("Batch name resolution results, including partial failures.", {
      results: s.array(
        "Results aligned one-to-one with queries; failed entries are empty objects.",
        s.looseObject("Resolved entity, when available."),
      ),
      failedRequests: failures,
      saveToMapsUrl,
    }),
  }),
  defineProviderAction("google_maps_mcp", {
    name: "resolve_maps_urls",
    operationType: "read",
    requiredScopes: [],
    description:
      "Resolve up to 20 Google Maps single-place URLs, including share links, to Place IDs. Check failedRequests for partial failures and use the returned saveToMapsUrl to save or share successful places.",
    inputSchema: s.requiredObject("Batch Google Maps URL resolution arguments.", {
      urls: s.array(
        "Google Maps single-place URLs to resolve.",
        s.nonEmptyString("A single-place maps.app.goo.gl, google.com/maps/place, or maps.google.com URL."),
        { minItems: 1, maxItems: 20 },
      ),
    }),
    outputSchema: s.looseObject("Batch URL resolution results, including partial failures.", {
      entities: s.array(
        "Entities aligned one-to-one with URLs; failed entries are empty objects.",
        s.looseObject("Resolved Google Maps entity."),
      ),
      failedRequests: failures,
      saveToMapsUrl,
    }),
  }),
];
