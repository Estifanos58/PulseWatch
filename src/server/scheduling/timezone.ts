export interface ZonedDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  weekday: number; // 0 (Sun) - 6 (Sat)
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let cached = formatterCache.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, cached);
  }
  return cached;
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(timeZone: string | null | undefined): string {
  if (timeZone && isValidIanaTimeZone(timeZone)) {
    return timeZone;
  }
  return "UTC";
}

export function getZonedDateParts(
  utcMs: number,
  timeZone: string
): ZonedDateParts {
  const tz = normalizeTimeZone(timeZone);
  const parts = getFormatter(tz).formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "weekday":
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
      case "hour":
        hour = Number(part.value) % 24;
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }

  return { year, month, day, weekday, hour, minute, second };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysToCalendarDate(
  year: number,
  month: number,
  day: number,
  deltaDays: number
): { year: number; month: number; day: number; weekday: number } {
  const date = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
  };
}

/**
 * Converts a local calendar wall-clock time in an IANA timezone into a UTC epoch ms.
 *
 * Handles DST transitions deterministically:
 * - Iterative offset convergence locates exact UTC epoch for unambiguous wall times.
 * - For spring-forward nonexistent wall times (gaps), advances cleanly to the
 *   post-transition instant rather than jumping backwards.
 */
export function zonedWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): number {
  const tz = normalizeTimeZone(timeZone);
  const desiredUtcEquivalent = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = desiredUtcEquivalent;

  for (let i = 0; i < 4; i += 1) {
    const actual = getZonedDateParts(guess, tz);
    const actualUtcEquivalent = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      0,
      0
    );
    const diff = desiredUtcEquivalent - actualUtcEquivalent;
    if (diff === 0) {
      return guess;
    }
    guess += diff;
  }

  // Handle DST spring-forward gap: if final check still lands before desired wall time,
  // nudge forward by 60 minutes so the gap resolves to the next valid local instant.
  const settled = getZonedDateParts(guess, tz);
  const settledEquivalent = Date.UTC(
    settled.year,
    settled.month - 1,
    settled.day,
    settled.hour,
    settled.minute,
    0,
    0
  );
  if (settledEquivalent < desiredUtcEquivalent) {
    return guess + (desiredUtcEquivalent - settledEquivalent);
  }

  return guess;
}

export function formatMinuteOfDay(minuteOfDay: number): string {
  const normalized = ((Math.round(minuteOfDay) % 1440) + 1440) % 1440;
  const hours = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function formatMinuteOfDay12h(minuteOfDay: number): string {
  const normalized = ((Math.round(minuteOfDay) % 1440) + 1440) % 1440;
  const hours24 = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  const period = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${String(minutes).padStart(2, "0")} ${period}`;
}
