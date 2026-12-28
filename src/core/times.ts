/** Timestamps are stored as "YYYY-MM-DD HH:MM:SS" in UTC so SQLite can compare them as strings. */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export function toDb(value: Date): string {
  return value.toISOString().slice(0, 19).replace("T", " ");
}

export function fromDb(value: string): Date {
  return new Date(dbToIso(value));
}

export function dbToIso(value: string): string {
  return `${value.slice(0, 19).replace(" ", "T")}Z`;
}

export function toIso(value: Date): string {
  return `${value.toISOString().slice(0, 19)}Z`;
}

/** The UTC date as YYYY-MM-DD. */
export function toDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function daysAgo(days: number, from: Date = new Date()): Date {
  return new Date(from.getTime() - days * DAY_MS);
}

/** Shift a YYYY-MM-DD date. */
export function addDays(day: string, days: number): string {
  return toDay(new Date(Date.parse(day) + days * DAY_MS));
}

/** Every date from first to last, inclusive. */
export function datesBetween(first: string, last: string): string[] {
  const dates: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) dates.push(day);
  return dates;
}

/** Keep the YYYY-MM-DD dates that fall inside a look-back window. */
export function datesWithin(dates: string[], days: number): string[] {
  const first = toDay(daysAgo(days));
  return dates.filter((day) => day >= first);
}

/** Whether something stored at this time is younger than the given age. */
export function isFresh(storedAt: string, maxAgeMinutes: number): boolean {
  return Date.now() - fromDb(storedAt).getTime() < maxAgeMinutes * MINUTE_MS;
}
