import { optionalRawString } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
export function normalizeContaAzulDates(actionName: string, input: Record<string, unknown>): { [x: string]: unknown } {
  const normalized = { ...input };
  if (actionName === "list_payables" || actionName === "list_receivables") {
    const families = ["vencimento", "competencia", "pagamento", "criacao", "alteracao"];
    for (const family of families) checkRange(normalized, `data_${family}_de`, `data_${family}_ate`, 365);
  }
  if (actionName === "list_service_invoices") checkRange(normalized, "data_competencia_de", "data_competencia_ate", 15);
  return normalized;
}
function hasTimeZone(value: string) {
  const time = value.slice(10);
  return time.toUpperCase().endsWith("Z") || time.includes("+") || time.includes("-");
}
function parseDate(value: string) {
  if (value.length === 10) return Date.parse(`${value}T00:00:00-03:00`);
  return Date.parse(hasTimeZone(value) ? value : `${value}-03:00`);
}
function toSaoPauloTime(timestamp: number) {
  const local = new Date(timestamp - 3 * 60 * 60 * 1000).toISOString().slice(0, -1);
  return local.endsWith(".000") ? local.slice(0, -4) : local;
}
function checkRange(input: Record<string, unknown>, startKey: string, endKey: string, maximumDays: number) {
  const start = optionalRawString(input[startKey]);
  const end = optionalRawString(input[endKey]);
  if (start === undefined && end === undefined) return;
  if (!start || !end)
    throw new ProviderRequestError(
      400,
      `${startKey} and ${endKey} must be supplied together`,
      undefined,
      "invalid_input",
    );
  const startDate = parseDate(start);
  const endDate = parseDate(end);
  if (
    !Number.isFinite(startDate) ||
    !Number.isFinite(endDate) ||
    endDate < startDate ||
    endDate - startDate > maximumDays * 86400000
  ) {
    throw new ProviderRequestError(
      400,
      `${startKey} and ${endKey} must form an ordered date range of at most ${maximumDays} days`,
      undefined,
      "invalid_input",
    );
  }
  if (hasTimeZone(start)) input[startKey] = toSaoPauloTime(startDate);
  if (hasTimeZone(end)) input[endKey] = toSaoPauloTime(endDate);
}
