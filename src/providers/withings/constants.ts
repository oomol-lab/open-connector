/**
 * Withings hosts. Kept in one module because the catalog definition and the
 * provider-local OAuth runtime must name the same token endpoint: switching to
 * the US/HIPAA cloud host has to change both at once.
 *
 * The account OAuth UI lives on account.withings.com; every webservice,
 * including the token endpoint, is served from the API host.
 */
export const withingsApiBaseUrl = "https://wbsapi.withings.net";

/** Token endpoint. It is an RPC webservice: `action=requesttoken` goes in the form body. */
export const withingsTokenUrl = "https://wbsapi.withings.net/v2/oauth2";

/**
 * The activity data fields this connector normalizes, in the order Withings
 * documents them. `getactivity` returns only the fields listed in
 * `data_fields`, so a request that omits it would come back with every metric
 * missing; the runtime always sends this list unless the caller narrows it.
 *
 * Shared with `actions.ts` so the accepted `dataFields` enum and the fields the
 * runtime requests cannot drift apart.
 */
export const withingsActivityFields = [
  "steps",
  "distance",
  "elevation",
  "soft",
  "moderate",
  "intense",
  "active",
  "calories",
  "totalcalories",
  "hr_average",
  "hr_min",
  "hr_max",
] as const;
