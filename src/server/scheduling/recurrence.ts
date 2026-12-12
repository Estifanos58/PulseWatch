import type { ServiceSleepScheduleRecord } from "@/types/database";
import type { SleepPreviewOccurrence } from "@/types/domain";
import {
  addDaysToCalendarDate,
  daysInMonth,
  getZonedDateParts,
  normalizeTimeZone,
  zonedWallTimeToUtcMs,
} from "./timezone";

export interface ComputedOccurrenceWindow {
  scheduleId: string;
  idempotencyKey: string;
  startsAtMs: number;
  endsAtMs: number;
  startsAtIso: string;
  endsAtIso: string;
}

export type SchedulableSleepFields = Pick<
  ServiceSleepScheduleRecord,
  | "id"
  | "name"
  | "mode"
  | "recurrence"
  | "timezone"
  | "duration_minutes"
  | "preferred_start_minute"
  | "assigned_start_minute"
  | "days_of_week"
  | "day_of_month"
  | "one_time_start_at"
  | "is_enabled"
  | "is_paused"
>;

export function resolveScheduleStartMinute(
  schedule: Pick<
    ServiceSleepScheduleRecord,
    "mode" | "assigned_start_minute" | "preferred_start_minute"
  >
): number {
  if (schedule.mode === "automatic") {
    return (
      schedule.assigned_start_minute ??
      schedule.preferred_start_minute ??
      0
    );
  }
  return schedule.preferred_start_minute ?? schedule.assigned_start_minute ?? 0;
}

export function buildOccurrenceIdempotencyKey(
  scheduleId: string,
  startsAtIso: string
): string {
  return `${scheduleId}:${startsAtIso}`;
}

/**
 * Generates all scheduled sleep windows overlapping `[rangeStartMs, rangeEndMs)`
 * in UTC epoch milliseconds, evaluated against the schedule's configured IANA timezone.
 */
export function computeOccurrenceWindowsInRange(
  schedule: SchedulableSleepFields,
  rangeStartMs: number,
  rangeEndMs: number
): ComputedOccurrenceWindow[] {
  if (rangeEndMs <= rangeStartMs) {
    return [];
  }

  const durationMs = Math.max(1, schedule.duration_minutes) * 60_000;

  if (schedule.recurrence === "one_time") {
    if (!schedule.one_time_start_at) return [];
    const startMs = Date.parse(schedule.one_time_start_at);
    if (Number.isNaN(startMs)) return [];
    const endMs = startMs + durationMs;
    if (endMs <= rangeStartMs || startMs >= rangeEndMs) {
      return [];
    }
    const startsAtIso = new Date(startMs).toISOString();
    const endsAtIso = new Date(endMs).toISOString();
    return [
      {
        scheduleId: schedule.id,
        idempotencyKey: buildOccurrenceIdempotencyKey(schedule.id, startsAtIso),
        startsAtMs: startMs,
        endsAtMs: endMs,
        startsAtIso,
        endsAtIso,
      },
    ];
  }

  const timeZone = normalizeTimeZone(schedule.timezone);
  const startMinute = resolveScheduleStartMinute(schedule);
  const startHour = Math.floor(startMinute / 60) % 24;
  const startMin = startMinute % 60;

  // Step backward enough days so a window starting before rangeStartMs that spills
  // into [rangeStartMs, rangeEndMs) is captured reliably across timezone boundaries.
  const scanStartAnchorMs = rangeStartMs - durationMs - 24 * 60 * 60 * 1000;
  const scanEndAnchorMs = rangeEndMs + 24 * 60 * 60 * 1000;

  const startLocal = getZonedDateParts(scanStartAnchorMs, timeZone);
  const endLocal = getZonedDateParts(scanEndAnchorMs, timeZone);
  const endUtcDay = Date.UTC(endLocal.year, endLocal.month - 1, endLocal.day);

  const weeklySet = new Set(schedule.days_of_week ?? []);
  const targetDayOfMonth = Math.max(1, Math.min(31, schedule.day_of_month ?? 1));

  const windows: ComputedOccurrenceWindow[] = [];
  const seenKeys = new Set<string>();

  let offsetDays = 0;
  // Cap scan loop defensively (max 400 days)
  while (offsetDays < 400) {
    const cal = addDaysToCalendarDate(
      startLocal.year,
      startLocal.month,
      startLocal.day,
      offsetDays
    );
    const currentUtcDay = Date.UTC(cal.year, cal.month - 1, cal.day);
    if (currentUtcDay > endUtcDay) {
      break;
    }

    let matches = false;
    if (schedule.recurrence === "daily") {
      matches = true;
    } else if (schedule.recurrence === "weekly") {
      matches = weeklySet.has(cal.weekday);
    } else if (schedule.recurrence === "monthly") {
      const clampedTargetDay = Math.min(
        targetDayOfMonth,
        daysInMonth(cal.year, cal.month)
      );
      matches = cal.day === clampedTargetDay;
    }

    if (matches) {
      const startsAtMs = zonedWallTimeToUtcMs(
        cal.year,
        cal.month,
        cal.day,
        startHour,
        startMin,
        timeZone
      );
      const endsAtMs = startsAtMs + durationMs;

      if (endsAtMs > rangeStartMs && startsAtMs < rangeEndMs) {
        const startsAtIso = new Date(startsAtMs).toISOString();
        const endsAtIso = new Date(endsAtMs).toISOString();
        const key = buildOccurrenceIdempotencyKey(schedule.id, startsAtIso);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          windows.push({
            scheduleId: schedule.id,
            idempotencyKey: key,
            startsAtMs,
            endsAtMs,
            startsAtIso,
            endsAtIso,
          });
        }
      }
    }

    offsetDays += 1;
  }

  windows.sort((a, b) => a.startsAtMs - b.startsAtMs);
  return windows;
}

export function getCurrentOrNextWindowForSchedule(
  schedule: SchedulableSleepFields,
  nowMs: number,
  canceledKeys?: Set<string>
): {
  currentWindow: ComputedOccurrenceWindow | null;
  nextWindow: ComputedOccurrenceWindow | null;
} {
  if (!schedule.is_enabled || schedule.is_paused) {
    return { currentWindow: null, nextWindow: null };
  }

  const lookbackMs = Math.max(schedule.duration_minutes, 1440) * 60_000 + 60_000;
  // 65 days lookahead guarantees capturing next monthly window even on Feb/31st clamps
  const lookaheadMs = 65 * 24 * 60 * 60 * 1000;

  const candidates = computeOccurrenceWindowsInRange(
    schedule,
    nowMs - lookbackMs,
    nowMs + lookaheadMs
  ).filter((w) => !canceledKeys?.has(w.idempotencyKey));

  let currentWindow: ComputedOccurrenceWindow | null = null;
  let nextWindow: ComputedOccurrenceWindow | null = null;

  for (const w of candidates) {
    if (w.startsAtMs <= nowMs && nowMs < w.endsAtMs) {
      currentWindow = w;
    } else if (w.startsAtMs > nowMs && !nextWindow) {
      nextWindow = w;
    }
  }

  return { currentWindow, nextWindow };
}

export function buildSevenDayPreview(
  schedules: Array<
    SchedulableSleepFields & {
      project_name: string;
      monitor_count: number;
      sleep_mode?: ServiceSleepScheduleRecord["sleep_mode"];
    }
  >,
  canceledKeysBySchedule: Map<string, Set<string>>,
  conflictingScheduleWindows: Set<string>,
  nowMs: number
): SleepPreviewOccurrence[] {
  const previewEndMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  const items: SleepPreviewOccurrence[] = [];

  for (const schedule of schedules) {
    if (!schedule.is_enabled || schedule.is_paused) continue;
    const canceledKeys = canceledKeysBySchedule.get(schedule.id);
    const windows = computeOccurrenceWindowsInRange(schedule, nowMs, previewEndMs);

    for (const w of windows) {
      if (canceledKeys?.has(w.idempotencyKey)) continue;
      items.push({
        schedule_id: schedule.id,
        schedule_name: schedule.name,
        project_name: schedule.project_name,
        sleep_mode: schedule.sleep_mode ?? "passive",
        mode: schedule.mode,
        recurrence: schedule.recurrence,
        timezone: schedule.timezone,
        starts_at: w.startsAtIso,
        ends_at: w.endsAtIso,
        duration_minutes: schedule.duration_minutes,
        monitor_count: schedule.monitor_count,
        has_conflict: conflictingScheduleWindows.has(w.idempotencyKey),
      });
    }
  }

  items.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  return items;
}
