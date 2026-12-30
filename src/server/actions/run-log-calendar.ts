import type { RunLogDay } from "../storage/runtime-store.ts";

const dayMs = 86_400_000;
const minuteMs = 60_000;

/** Build consecutive local dates ending today, with UTC boundaries shared by every SQL dialect. */
export function runLogCalendar(days: number, timeZone: string, now: number = Date.now()): RunLogDay[] {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" });
  // Use UTC dates as calendar labels only; the instants at their boundaries need not be 24 hours apart.
  function localDate(instant: number): number {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  }

  function boundary(date: number, guess: number): number {
    if (localDate(guess) === date && localDate(guess - 1) < date) return guess;

    // Find the first minute of the date on the first day and whenever the offset changes.
    // This also handles zones that advance their clocks at midnight, skipping 00:00.
    let low = (date - dayMs) / minuteMs;
    let high = (date + dayMs) / minuteMs;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (localDate(middle * minuteMs) < date) low = middle;
      else high = middle;
    }
    return high * minuteMs;
  }

  const first = localDate(now) - (days - 1) * dayMs;
  let start = boundary(first, first);
  return Array.from({ length: days }, (_, index) => {
    const date = first + index * dayMs;
    const end = boundary(date + dayMs, start + dayMs);
    const day = {
      date: new Date(date).toISOString().slice(0, 10),
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
    };
    start = end;
    return day;
  });
}
