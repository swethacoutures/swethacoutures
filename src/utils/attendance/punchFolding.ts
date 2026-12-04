/**
 * Turning raw punches into day records.
 *
 * The folding rule is what the app means by "a day of attendance": the device backfill
 * and the Records tab both depend on it agreeing exactly.
 *
 * The same rule is implemented in api/_deviceIngest.ts for the serverless path. That
 * duplication is deliberate: the api/ module must stay import-free so it can run in Vercel,
 * the Vite dev server and the test simulator alike. Change both together.
 */
import type { AttendanceRecord } from './types';

/** 'YYYY-MM-DD' for a date, in local time — matching how punch dates are stored. */
export function toDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const todayKey = () => toDateKey(new Date());

/**
 * The work day starts at 05:00, not at midnight.
 *
 * Someone who comes in at 09:00 and leaves at 01:10 worked ONE day. Grouped by calendar date,
 * the 01:10 punch-out became the next day's first punch, read as a check-in, and both days
 * came out wrong. So a punch before 05:00 belongs to the previous work day and is stored as
 * '25:10' (hours past that day's midnight). Two-digit hours keep sorting and the minute maths
 * right with no other change. Nobody starts work in this shop before 5 am.
 *
 * The same rule is in api/_deviceIngest.ts (it must stay import-free). Change both together.
 */
export const WORK_DAY_START_HOUR = 5;

/** The day before a 'YYYY-MM-DD' key. */
export function previousDateKey(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  return toDateKey(new Date(year, month - 1, day - 1));
}

/** A punch's calendar date + 'HH:mm' → the work day it belongs to, and its time in that day. */
export function toWorkDay(date: string, time: string): { date: string; time: string } {
  const hour = Number(time.slice(0, 2));
  if (Number.isNaN(hour) || hour >= WORK_DAY_START_HOUR) return { date, time };
  return { date: previousDateKey(date), time: `${String(hour + 24).padStart(2, '0')}${time.slice(2)}` };
}

/** True for a 'HH:mm' that is really after midnight on the next calendar day ('25:10'). */
export function isNextDayTime(time?: string): boolean {
  return Number(String(time || '').slice(0, 2)) >= 24;
}

/** '25:10' → '01:10 (next day)'; any normal time is returned as it is. For showing only. */
export function showClock(time?: string): string {
  if (!time) return '';
  if (!isNextDayTime(time)) return time;
  const hour = Number(time.slice(0, 2)) - 24;
  return `${String(hour).padStart(2, '0')}${time.slice(2, 5)} (next day)`;
}

/** A leave time typed or stored as '01:10' that is after midnight → '25:10'. */
export function asNightLeave(time: string): string {
  const hour = Number(time.slice(0, 2));
  if (Number.isNaN(hour) || hour >= WORK_DAY_START_HOUR) return time;
  return `${String(hour + 24).padStart(2, '0')}${time.slice(2)}`;
}

/** Any 'HH:mm' on the next calendar day → '30:00' style. A time already past 24:00 is kept. */
export function asNextDay(time: string): string {
  const hour = Number(time.slice(0, 2));
  if (Number.isNaN(hour) || hour >= 24) return time;
  return `${String(hour + 24).padStart(2, '0')}${time.slice(2)}`;
}

/**
 * A night shift can end after 05:00. Staff came at 08:00, had lunch 14:00–15:00, came back
 * at 15:00 and worked till 06:00 the next morning (client, 3 Dec 2026). The 06:00 punch is
 * after the 05:00 line, so it opened the NEXT day and the night was lost from the pay.
 *
 * So a morning punch before 08:00 also closes the previous day, but only when both days say
 * so: the previous day was left open (odd punches, last one in the afternoon or later) and this
 * day is odd too, so moving the punch makes both days whole. A forgotten punch-out followed by
 * a normal four-punch day is left alone. Nobody in this shop starts work before 08:00.
 */
export const NIGHT_LEAVE_LATEST = '08:00';

function isOpenDay(punches: string[]): boolean {
  return punches.length % 2 === 1 && punches[punches.length - 1] >= '12:00';
}

function moveMorningLeaves(byId: Map<string, AttendanceRecord>) {
  for (const [key, record] of byId) {
    if (record.manuallyEdited || record.dayOverride) continue;
    const punches = [...new Set((record.punches || []).filter(Boolean))].sort();
    const first = punches[0];
    if (!first || first < '05:00' || first >= NIGHT_LEAVE_LATEST || punches.length % 2 === 0) continue;

    const previous = byId.get(`${record.empCode}_${previousDateKey(record.date)}`);
    if (!previous || previous.manuallyEdited || previous.dayOverride) continue;
    const before = [...new Set((previous.punches || []).filter(Boolean))].sort();
    if (!isOpenDay(before)) continue;

    previous.punches = [...before, asNextDay(first)];
    refreshEnds(previous);
    record.punches = punches.slice(1);
    if (record.punches.length === 0) byId.delete(key);
    else refreshEnds(record);
  }
}

/**
 * Moves punches saved on the wrong day (before the 05:00 rule existed) to the night before.
 *
 * Records written earlier hold a 01:10 punch-out as the NEXT day's first punch. This puts it
 * back on the day it ended, as '25:10', when the records are read — no database write. A
 * record an admin corrected by hand is left exactly as it is. A record left with no punches
 * at all (it only ever held the after-midnight punch) is dropped.
 */
export function moveNightPunches(records: AttendanceRecord[]): AttendanceRecord[] {
  const byId = new Map(records.map((record) => [`${record.empCode}_${record.date}`, { ...record }]));
  const dropped = new Set<string>();

  for (const record of records) {
    const early = (record.punches || []).filter(
      (time) => time && !isNextDayTime(time) && Number(time.slice(0, 2)) < WORK_DAY_START_HOUR
    );
    if (early.length === 0 || record.manuallyEdited || record.dayOverride) continue;

    const sourceKey = `${record.empCode}_${record.date}`;
    const source = byId.get(sourceKey)!;
    const remaining = (source.punches || []).filter((time) => !early.includes(time));

    const targetDate = previousDateKey(record.date);
    const targetKey = `${record.empCode}_${targetDate}`;
    const target = byId.get(targetKey) || ({
      id: targetKey,
      empCode: record.empCode,
      employeeName: record.employeeName,
      date: targetDate,
      checkIn: '',
      checkOut: '',
      hoursWorked: 0,
      status: 'incomplete',
      punches: [],
      source: record.source,
      manuallyEdited: false,
      createdAt: record.createdAt,
    } as AttendanceRecord);

    target.punches = [...new Set([...(target.punches || []), ...early.map(asNightLeave)])].sort();
    if (!target.manuallyEdited) refreshEnds(target);
    byId.set(targetKey, target);

    if (remaining.length === 0) {
      dropped.add(sourceKey);
    } else {
      source.punches = remaining;
      refreshEnds(source);
    }
  }

  for (const key of dropped) byId.delete(key);
  // Oldest first, so a run of night shifts moves each morning punch onto the night before it.
  const sorted = new Map([...byId.entries()].sort(([, a], [, b]) => a.date.localeCompare(b.date)));
  moveMorningLeaves(sorted);
  // Same order the records came in (callers list newest first).
  return [...byId.keys()].filter((key) => sorted.has(key)).map((key) => sorted.get(key)!);
}

/** First punch in, last punch out, hours between — the same reading as the fold below. */
function refreshEnds(record: AttendanceRecord) {
  const sorted = [...new Set((record.punches || []).filter(Boolean))].sort();
  record.checkIn = sorted[0] || '';
  record.checkOut = sorted.length > 1 ? sorted[sorted.length - 1] : '';
  record.hoursWorked = hoursBetween(record.checkIn, record.checkOut);
  record.status = record.checkOut ? 'present' : 'incomplete';
}

/** Minutes between two 'HH:mm' times, as decimal hours. */
function hoursBetween(checkIn?: string, checkOut?: string): number {
  if (!checkIn || !checkOut) return 0;
  const [inHour, inMinute] = checkIn.split(':').map(Number);
  const [outHour, outMinute] = checkOut.split(':').map(Number);
  if ([inHour, inMinute, outHour, outMinute].some((part) => Number.isNaN(part))) return 0;

  let minutes = outHour * 60 + outMinute - (inHour * 60 + inMinute);
  // A checkout earlier than the check-in means the shift crossed midnight.
  if (minutes < 0) minutes += 24 * 60;
  return Math.round((minutes / 60) * 100) / 100;
}

/** Splits 'YYYY-MM-DD HH:mm:ss' into its date and 'HH:mm' parts. */
function splitPunchTime(value: string): { date: string; time: string } | null {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(String(value || '').trim());
  if (!match) return null;
  return { date: match[1], time: `${match[2]}:${match[3]}` };
}

export interface RawPunch {
  id: string;
  empCode: string;
  empName: string;
  punchTime: string;
  punchState: string;
  terminal: string;
}

/**
 * Collapses punches into one record per employee per day.
 *
 * check-in = earliest punch, check-out = latest. Naive in/out pairing breaks on the
 * ordinary lunch-break pattern (in, out, in, out) by dropping the afternoon; first/last is
 * correct for that and for a simple two-punch day alike.
 */
export function foldPunchesIntoRecords(
  punches: RawPunch[],
  nameLookup: Map<string, string>
): Omit<AttendanceRecord, 'id'>[] {
  const byEmployeeDay = new Map<string, { empCode: string; date: string; times: string[] }>();

  for (const punch of punches) {
    const split = splitPunchTime(punch.punchTime);
    if (!split) continue;
    // A punch before 05:00 closes the previous work day (see WORK_DAY_START_HOUR).
    const parts = toWorkDay(split.date, split.time);

    const key = `${punch.empCode}_${parts.date}`;
    const entry = byEmployeeDay.get(key) || { empCode: punch.empCode, date: parts.date, times: [] };
    entry.times.push(parts.time);
    byEmployeeDay.set(key, entry);
  }

  const records: Omit<AttendanceRecord, 'id'>[] = [];

  for (const entry of byEmployeeDay.values()) {
    const sorted = [...new Set(entry.times)].sort();
    const checkIn = sorted[0];
    // A single punch in a day is a check-in with no check-out, not a zero-length shift.
    const checkOut = sorted.length > 1 ? sorted[sorted.length - 1] : undefined;

    records.push({
      empCode: entry.empCode,
      employeeName: nameLookup.get(entry.empCode) || entry.empCode,
      date: entry.date,
      checkIn,
      checkOut: checkOut || '',
      hoursWorked: hoursBetween(checkIn, checkOut),
      status: checkOut ? 'present' : 'incomplete',
      punches: sorted,
      source: 'device',
      manuallyEdited: false,
      createdAt: new Date().toISOString(),
    });
  }

  return records;
}
