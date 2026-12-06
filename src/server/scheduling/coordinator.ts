import type { SleepCoordinatorSettingsRecord } from "@/types/database";
import type { SleepConflictWarning } from "@/types/domain";
import {
  computeOccurrenceWindowsInRange,
  type SchedulableSleepFields,
} from "./recurrence";
import { formatMinuteOfDay } from "./timezone";

export interface QuietHoursSpan {
  startMinute: number;
  endMinute: number;
  spanMinutes: number;
}

export function normalizeQuietHoursSpan(
  startMinute: number,
  endMinute: number
): QuietHoursSpan {
  const s = ((Math.round(startMinute) % 1440) + 1440) % 1440;
  const e = ((Math.round(endMinute) % 1440) + 1440) % 1440;
  const rawSpan = (e - s + 1440) % 1440;
  const spanMinutes = rawSpan === 0 ? 1440 : rawSpan;
  return { startMinute: s, endMinute: e, spanMinutes };
}

interface TimelineEvent {
  timeMs: number;
  delta: 1 | -1;
  scheduleId: string;
  scheduleName: string;
  windowKey: string;
}

/**
 * Runs a sweep-line conflict detector over computed windows in `[rangeStartMs, rangeEndMs)`
 * to identify every interval where concurrent sleeping services exceed `maxConcurrentSleeping`.
 * End events at exact boundary timestamps execute before start events so back-to-back
 * staggered windows never report false overlaps.
 */
export function detectScheduleConflicts(
  schedules: SchedulableSleepFields[],
  maxConcurrentSleeping: number,
  rangeStartMs: number,
  rangeEndMs: number,
  canceledKeysBySchedule?: Map<string, Set<string>>
): {
  warnings: SleepConflictWarning[];
  conflictingWindowKeys: Set<string>;
} {
  const limit = Math.max(1, maxConcurrentSleeping);
  const events: TimelineEvent[] = [];

  for (const schedule of schedules) {
    if (!schedule.is_enabled || schedule.is_paused) continue;
    const canceledKeys = canceledKeysBySchedule?.get(schedule.id);
    const windows = computeOccurrenceWindowsInRange(schedule, rangeStartMs, rangeEndMs);

    for (const win of windows) {
      if (canceledKeys?.has(win.idempotencyKey)) continue;
      const clippedStart = Math.max(rangeStartMs, win.startsAtMs);
      const clippedEnd = Math.min(rangeEndMs, win.endsAtMs);
      if (clippedEnd <= clippedStart) continue;

      events.push({
        timeMs: clippedStart,
        delta: 1,
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        windowKey: win.idempotencyKey,
      });
      events.push({
        timeMs: clippedEnd,
        delta: -1,
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        windowKey: win.idempotencyKey,
      });
    }
  }

  events.sort((a, b) => {
    if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
    return a.delta - b.delta; // -1 (end) before +1 (start)
  });

  const active = new Map<string, { name: string; windowKey: string }>();
  const rawOverlaps: Array<{
    startMs: number;
    endMs: number;
    concurrentCount: number;
    scheduleIds: string[];
    scheduleNames: string[];
  }> = [];
  const conflictingWindowKeys = new Set<string>();

  for (let i = 0; i < events.length; i += 1) {
    const t = events[i].timeMs;

    while (i < events.length && events[i].timeMs === t) {
      const ev = events[i];
      if (ev.delta === 1) {
        active.set(ev.scheduleId, {
          name: ev.scheduleName,
          windowKey: ev.windowKey,
        });
      } else {
        active.delete(ev.scheduleId);
      }
      i += 1;
    }
    i -= 1;

    const nextTime = i + 1 < events.length ? events[i + 1].timeMs : rangeEndMs;
    if (nextTime > t && active.size > limit) {
      const ids: string[] = [];
      const names: string[] = [];
      for (const [sid, meta] of active.entries()) {
        ids.push(sid);
        names.push(meta.name);
        conflictingWindowKeys.add(meta.windowKey);
      }
      rawOverlaps.push({
        startMs: t,
        endMs: nextTime,
        concurrentCount: active.size,
        scheduleIds: ids.sort(),
        scheduleNames: names.sort(),
      });
    }
  }

  // Coalesce adjacent overlaps with identical schedule sets
  const merged: SleepConflictWarning[] = [];
  for (const seg of rawOverlaps) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Date.parse(prev.overlap_end) === seg.startMs &&
      prev.schedule_ids.join(",") === seg.scheduleIds.join(",") &&
      prev.concurrent_count === seg.concurrentCount
    ) {
      prev.overlap_end = new Date(seg.endMs).toISOString();
      prev.message = `${prev.concurrent_count} schedules overlap (${prev.schedule_names.join(", ")}) while concurrency limit is ${limit}.`;
    } else {
      merged.push({
        overlap_start: new Date(seg.startMs).toISOString(),
        overlap_end: new Date(seg.endMs).toISOString(),
        concurrent_count: seg.concurrentCount,
        max_concurrent_sleeping: limit,
        schedule_ids: seg.scheduleIds,
        schedule_names: seg.scheduleNames,
        message: `${seg.concurrentCount} schedules overlap (${seg.scheduleNames.join(", ")}) while concurrency limit is ${limit}.`,
      });
    }
  }

  return { warnings: merged, conflictingWindowKeys };
}

export interface AutomaticAssignmentResult {
  scheduleId: string;
  assignedStartMinute: number;
  conflictWarning: string | null;
}

/**
 * Assigns nighttime start slots inside the configured quiet-hours span for every
 * enabled automatic schedule, respecting existing custom windows and the global
 * `max_concurrent_sleeping` limit across a 7-day evaluation horizon.
 */
export function assignAutomaticSlots(
  schedules: Array<
    SchedulableSleepFields & {
      created_at?: string;
    }
  >,
  settings: Pick<
    SleepCoordinatorSettingsRecord,
    | "max_concurrent_sleeping"
    | "quiet_hours_start_minute"
    | "quiet_hours_end_minute"
    | "default_timezone"
  >,
  nowMs: number = Date.now(),
  canceledKeysBySchedule?: Map<string, Set<string>>
): AutomaticAssignmentResult[] {
  const limit = Math.max(1, settings.max_concurrent_sleeping);
  const quiet = normalizeQuietHoursSpan(
    settings.quiet_hours_start_minute,
    settings.quiet_hours_end_minute
  );
  const rangeStartMs = nowMs;
  const rangeEndMs = nowMs + 7 * 24 * 60 * 60 * 1000;

  // Fixed custom schedules already occupy slots in the 7-day timeline
  const placed: SchedulableSleepFields[] = schedules.filter(
    (s) => s.is_enabled && !s.is_paused && s.mode === "custom"
  );

  // Sort automatic schedules deterministically: oldest first, fallback id
  const automaticSchedules = schedules
    .filter((s) => s.is_enabled && !s.is_paused && s.mode === "automatic")
    .sort((a, b) => {
      const ca = a.created_at ? Date.parse(a.created_at) : 0;
      const cb = b.created_at ? Date.parse(b.created_at) : 0;
      if (ca !== cb) return ca - cb;
      return a.id.localeCompare(b.id);
    });

  // Track quiet-hour offsets of already-placed automatic windows so back-to-back
  // staggering starts right where earlier slots finish.
  const endOffsets = new Set<number>([0]);
  const results: AutomaticAssignmentResult[] = [];

  for (const schedule of automaticSchedules) {
    const duration = Math.max(30, schedule.duration_minutes);
    const fitsQuietHours = duration <= quiet.spanMinutes;
    const maxOffset = fitsQuietHours ? quiet.spanMinutes - duration : quiet.spanMinutes;

    const candidateOffsets: number[] = [];
    const seenOffset = new Set<number>();
    const addCandidate = (offset: number) => {
      const normalized = ((Math.round(offset) % 1440) + 1440) % 1440;
      if (!seenOffset.has(normalized)) {
        seenOffset.add(normalized);
        candidateOffsets.push(normalized);
      }
    };

    // Prefer offsets right at quiet start or immediately after prior automatic slots
    for (const endOff of Array.from(endOffsets).sort((a, b) => a - b)) {
      if (endOff <= maxOffset) {
        addCandidate(endOff);
      }
    }
    // Fine-grained 15-minute steps inside quiet hours
    for (let off = 0; off <= maxOffset; off += 15) {
      addCandidate(off);
    }
    // If quiet hours are tightly packed, also evaluate offsets across full 24h day
    for (let off = 0; off < 1440; off += 30) {
      addCandidate(off);
    }

    let bestStartMinute = quiet.startMinute;
    let bestOffset = 0;
    let bestPeakConcurrency = Infinity;
    let bestInsideQuiet = false;
    let bestOverlapMinutes = Infinity;

    for (const offset of candidateOffsets) {
      const candidateMinute = (quiet.startMinute + offset) % 1440;
      const insideQuiet = fitsQuietHours
        ? offset + duration <= quiet.spanMinutes
        : offset < quiet.spanMinutes;

      const candidateSchedule: SchedulableSleepFields = {
        ...schedule,
        assigned_start_minute: candidateMinute,
      };

      const conflictScan = detectScheduleConflicts(
        [...placed, candidateSchedule],
        limit,
        rangeStartMs,
        rangeEndMs,
        canceledKeysBySchedule
      );

      let peak = 1;
      let overlapMinutes = 0;
      for (const warn of conflictScan.warnings) {
        if (warn.schedule_ids.includes(schedule.id)) {
          peak = Math.max(peak, warn.concurrent_count);
          overlapMinutes += Math.max(
            1,
            Math.round(
              (Date.parse(warn.overlap_end) - Date.parse(warn.overlap_start)) /
                60_000
            )
          );
        }
      }

      const conflictFree = overlapMinutes === 0;
      const currentBestFree = bestOverlapMinutes === 0;

      // Selection order:
      // 1. Conflict-free inside quiet hours
      // 2. Conflict-free anywhere (fallback if quiet hours too narrow for stagger)
      // 3. Minimum overlap inside quiet hours
      const isBetter =
        (conflictFree && !currentBestFree) ||
        (conflictFree &&
          currentBestFree &&
          insideQuiet &&
          !bestInsideQuiet) ||
        (conflictFree === currentBestFree &&
          insideQuiet === bestInsideQuiet &&
          (overlapMinutes < bestOverlapMinutes ||
            (overlapMinutes === bestOverlapMinutes &&
              peak < bestPeakConcurrency)));

      if (isBetter) {
        bestStartMinute = candidateMinute;
        bestOffset = offset;
        bestPeakConcurrency = peak;
        bestInsideQuiet = insideQuiet;
        bestOverlapMinutes = overlapMinutes;
      }

      if (conflictFree && insideQuiet) {
        break;
      }
    }

    endOffsets.add(bestOffset + duration);

    let conflictWarning: string | null = null;
    if (!fitsQuietHours) {
      conflictWarning = `Sleep duration (${Math.round((duration / 60) * 10) / 10}h) exceeds the ${Math.round((quiet.spanMinutes / 60) * 10) / 10}h quiet window (${formatMinuteOfDay(quiet.startMinute)}–${formatMinuteOfDay(quiet.endMinute)}).`;
    } else if (bestOverlapMinutes > 0) {
      conflictWarning = `Quiet window capacity cannot accommodate ${schedule.name} without overlapping another service (concurrency limit: ${limit}). Increase the concurrency limit or widen quiet hours.`;
    } else if (!bestInsideQuiet) {
      conflictWarning = `Assigned slot (${formatMinuteOfDay(bestStartMinute)}) was staggered outside quiet hours to preserve the ${limit}-service concurrency limit.`;
    }

    placed.push({
      ...schedule,
      assigned_start_minute: bestStartMinute,
    });

    results.push({
      scheduleId: schedule.id,
      assignedStartMinute: bestStartMinute,
      conflictWarning,
    });
  }

  return results;
}
