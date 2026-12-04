/**
 * Pay, one day at a time. Pure functions only — no Firestore, no React.
 *
 * The owner's rules (2026-10-16), in their words turned into arithmetic:
 *
 *   - Every person has AGREED hours a day (9:00, 10:00). Lunch is taken off the time in the
 *     shop: the real gap when they punched out for it, otherwise their own "lunch if not
 *     punched" (usually 1:00). In shop − lunch = WORKED.
 *   - A short day is cut by the minute: ₹1,000 for 9:00 pays ₹833 for 7:30.
 *   - Time beyond the agreed hours is EXTRA and is paid at the same hourly rate
 *     (₹1,000 ÷ 9 h = ₹111/h). A few minutes past closing (under 15) is not extra.
 *   - Sunday and declared festivals are holidays. Working one pays a full day after 6:00
 *     (less is pro-rata). A monthly salary already covers holidays, so for monthly staff
 *     that holiday pay is on top of the salary.
 *   - The admin can override anything about a day. What they set wins; what they did not
 *     set is still read from the punches, which are never rewritten.
 *
 * Everything is in MINUTES internally, and is shown as h:mm. Decimal hours ("10.13") are
 * what made the old screen unreadable — 0.13 of an hour is not 13 minutes.
 */
import { buildDayTimeline } from './punchSessions';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  type AttendanceEmployee,
  type AttendanceRecord,
  type AttendanceSettings,
  type DayOverride,
  type PayCycle,
} from './types';

/** A day this short is not given an assumed lunch — nobody takes lunch in a 4-hour visit. */
export const LUNCH_ONLY_AFTER_MINUTES = 5 * 60;

export type DayStatus =
  | 'worked'
  /** Punched in, never out. Pays nothing until the admin enters the time. */
  | 'no-checkout'
  /** A working day with no attendance. */
  | 'absent'
  /** Sunday / holiday, not worked. */
  | 'off'
  /** The admin marked it leave. */
  | 'leave'
  /** Has not happened yet. */
  | 'future';

export type CalendarKind = 'work' | 'weekly-off' | 'holiday';

export interface DayPay {
  date: string;
  /** 0 = Sunday. */
  weekday: number;
  calendar: CalendarKind;
  holidayName?: string;
  status: DayStatus;
  /** First arrival and last departure, as shown. */
  checkIn?: string;
  checkOut?: string;
  /** A trailing check-in with no check-out. */
  openCheckIn?: string;
  inShopMinutes: number;
  lunchMinutes: number;
  /** Where the lunch figure came from — shown beside it so nobody wonders. */
  lunchSource: 'punched' | 'not-punched' | 'admin' | 'none';
  lunchFrom?: string;
  lunchTo?: string;
  workedMinutes: number;
  /** The agreed day; on a holiday, the minutes that earn a full day. */
  agreedMinutes: number;
  /** Extra time actually paid (after the threshold and any "don't pay extra"). */
  extraMinutes: number;
  /** Worked beyond the agreed day, before the threshold. */
  rawExtraMinutes: number;
  shortMinutes: number;
  basePay: number;
  extraPay: number;
  holidayPay: number;
  total: number;
  /** A monthly employee's holiday that the salary already pays for. */
  inSalary: boolean;
  /** Extra time that is not paid until the admin approves it for this day. */
  extraAwaitingApproval?: boolean;
  /** The admin changed something on this day. */
  edited: boolean;
  /** Plain-English problems the admin should look at before paying. */
  flags: string[];
  /**
   * A guess the platform made that is probably right — odd punches on a day that still came
   * out as a full day. Shown quietly beside the day; it only becomes a flag when the guess
   * would leave the person short, which is the case worth a human's time.
   */
  hint?: string;
  note?: string;
}

export interface PayRates {
  /** ₹ for one full working day. */
  dayValue: number;
  agreedMinutes: number;
  /** ₹ per minute of a normal day. */
  perMinute: number;
  /** ₹ per minute of extra time. */
  extraPerMinute: number;
  lunchIfNotPunched: number;
  holidayFullDayMinutes: number;
  extraMinMinutes: number;
}

export interface PeriodTotals {
  daysWorked: number;
  holidaysWorked: number;
  absentDays: number;
  leaveDays: number;
  inShopMinutes: number;
  lunchMinutes: number;
  workedMinutes: number;
  extraMinutes: number;
  shortMinutes: number;
  basePay: number;
  extraPay: number;
  holidayPay: number;
  total: number;
  /** Days that need the admin — a missing check-out, odd punches. */
  needsFix: number;
}

export interface PeriodPay {
  days: DayPay[];
  totals: PeriodTotals;
  /** Rates on the first day of the period (a monthly day value changes month to month). */
  rates: PayRates;
  needsSetup: boolean;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/* ------------------------------------------------------------------- dates & time */

export function parseDateKey(dateKey: string): Date {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

export function dateKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

export function addDays(dateKey: string, days: number): string {
  const date = parseDateKey(dateKey);
  date.setDate(date.getDate() + days);
  return dateKeyOf(date);
}

/** Every date from start to end inclusive. */
export function eachDate(start: string, end: string): string[] {
  const out: string[] = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
    out.push(cursor);
    if (out.length > 400) break; // a guard, not a feature: no payroll spans more than a year
  }
  return out;
}

/** 'HH:mm' → minutes since midnight. NaN for anything unparseable. */
export function toMinutes(time?: string): number {
  if (!time) return NaN;
  const [hour, minute] = time.split(':').map(Number);
  if (Number.isNaN(hour) || Number.isNaN(minute)) return NaN;
  return hour * 60 + minute;
}

/** 610 → '10:10'. Always hours:minutes, never a decimal. */
export function formatHM(minutes: number): string {
  const safe = Math.round(Math.abs(minutes || 0));
  const sign = minutes < 0 ? '−' : '';
  return `${sign}${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

/**
 * A duration the way people type it → minutes. "9:30" and "9.30" are 9 h 30 m; "1.5" is an
 * hour and a half; a bare "9" is hours but a bare "45" is minutes (nobody has a 45-hour lunch).
 * Returns NaN when it cannot be read.
 */
export function parseHM(text: string): number {
  const value = String(text || '').trim();
  if (!value) return NaN;
  const clock = value.match(/^(\d{1,2})[:.](\d{2})$/);
  if (clock) {
    const [h, m] = [Number(clock[1]), Number(clock[2])];
    return m < 60 ? h * 60 + m : NaN;
  }
  if (/^\d+$/.test(value)) {
    const whole = Number(value);
    return whole <= 14 ? whole * 60 : whole;
  }
  const hours = Number(value);
  return Number.isFinite(hours) && hours >= 0 ? Math.round(hours * 60) : NaN;
}

/**
 * A clock time the way people type it → 'HH:mm'. Accepts "21:10", "2110", "9:10 pm",
 * "9.10pm", "9 pm", "09:05". Without am/pm, 1:00–7:59 is read as afternoon/evening
 * (nobody leaves this shop at 3 in the morning). Returns '' when it cannot be read.
 */
export function parseClock(text: string): string {
  const raw = String(text || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) return '';
  // Already 'HH:mm' (two-digit hour) — a stored time read back. Taken literally, so a saved
  // 07:30 does not turn into 19:30 when the day is reopened and saved again.
  if (/^\d{2}:\d{2}$/.test(raw)) {
    const [h, m] = raw.split(':').map(Number);
    return h <= 23 && m <= 59 ? raw : '';
  }
  const match = raw.match(/^(\d{1,2})(?:[:.]?(\d{2}))?(am|pm|a|p)?$/);
  if (!match) return '';
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3]?.[0];
  if (minute > 59 || hour > 23) return '';
  if (meridiem) {
    if (hour < 1 || hour > 12) return '';
    if (meridiem === 'p' && hour !== 12) hour += 12;
    if (meridiem === 'a' && hour === 12) hour = 0;
  } else if (hour >= 1 && hour <= 7) {
    hour += 12;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/* --------------------------------------------------------------------- calendar */

export function holidayOn(dateKey: string, settings: AttendanceSettings) {
  return (settings.holidays || []).find((holiday) => holiday.date === dateKey);
}

export function calendarKind(dateKey: string, settings: AttendanceSettings): CalendarKind {
  if (holidayOn(dateKey, settings)) return 'holiday';
  const off = settings.weeklyOffDays ?? DEFAULT_ATTENDANCE_SETTINGS.weeklyOffDays;
  return off.includes(parseDateKey(dateKey).getDay()) ? 'weekly-off' : 'work';
}

/** Days in the calendar month a date falls in (30 for November). */
export function daysInMonth(dateKey: string): number {
  const date = parseDateKey(dateKey);
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

/** Working days in the calendar month a date falls in — Sundays and holidays left out. */
export function workingDaysInMonth(dateKey: string, settings: AttendanceSettings): number {
  const date = parseDateKey(dateKey);
  const start = dateKeyOf(new Date(date.getFullYear(), date.getMonth(), 1));
  const end = dateKeyOf(new Date(date.getFullYear(), date.getMonth() + 1, 0));
  return eachDate(start, end).filter((day) => calendarKind(day, settings) === 'work').length;
}

/* ------------------------------------------------------------------------ rates */

export function defaultPayCycle(employee: Pick<AttendanceEmployee, 'payCycle' | 'salaryMode'>): PayCycle {
  return employee.payCycle || (employee.salaryMode === 'monthly' ? 'monthly' : 'weekly');
}

export function agreedMinutesOf(
  employee: Pick<AttendanceEmployee, 'standardHoursPerDay'>,
  settings: AttendanceSettings
): number {
  const hours =
    Number(employee.standardHoursPerDay) > 0
      ? Number(employee.standardHoursPerDay)
      : settings.standardHoursPerDay || DEFAULT_ATTENDANCE_SETTINGS.standardHoursPerDay;
  return Math.round(hours * 60);
}

export function ratesFor(
  employee: AttendanceEmployee,
  dateKey: string,
  settings: AttendanceSettings
): PayRates {
  const agreedMinutes = agreedMinutesOf(employee, settings);
  const rate = Number(employee.salaryAmount) || 0;

  let dayValue = 0;
  if (employee.salaryMode === 'daily') dayValue = rate;
  else if (employee.salaryMode === 'hourly') dayValue = rate * (agreedMinutes / 60);
  else if (employee.salaryMode === 'monthly') {
    // Salary ÷ days in the month, Sundays and holidays included (client, 4 Dec 2026:
    // "12,000 ÷ 30 = 400"). Those days are paid inside the salary, so a full month = salary.
    dayValue = rate / daysInMonth(dateKey);
  }

  const perMinute = agreedMinutes > 0 ? dayValue / agreedMinutes : 0;
  const extraPerMinute =
    Number(employee.extraRatePerHour) > 0 ? Number(employee.extraRatePerHour) / 60 : perMinute;

  const lunch = Number(employee.lunchIfNotPunchedMinutes);
  return {
    dayValue,
    agreedMinutes,
    perMinute,
    extraPerMinute,
    lunchIfNotPunched:
      Number.isFinite(lunch) && lunch >= 0
        ? lunch
        : settings.breakMinutes ?? DEFAULT_ATTENDANCE_SETTINGS.breakMinutes,
    holidayFullDayMinutes:
      Number(settings.holidayFullDayMinutes) > 0
        ? Number(settings.holidayFullDayMinutes)
        : (DEFAULT_ATTENDANCE_SETTINGS.holidayFullDayMinutes as number),
    extraMinMinutes:
      Number.isFinite(Number(settings.extraMinMinutes)) && Number(settings.extraMinMinutes) >= 0
        ? Number(settings.extraMinMinutes)
        : (DEFAULT_ATTENDANCE_SETTINGS.extraMinMinutes as number),
  };
}

/* ---------------------------------------------------------------------- the day */

interface Reading {
  checkIn?: string;
  checkOut?: string;
  openCheckIn?: string;
  inShop: number;
  /** Real gaps between periods, when the day shows them. */
  gaps: { from: string; to: string; minutes: number }[];
  complete: boolean;
  flags: string[];
  /** The admin's times cannot be right (left before arriving). */
  invalid?: boolean;
}

/**
 * Minutes from one time to a later one. The shop has no night shift, so a leave time
 * before the arrival is a typing mistake (09:10 meant 21:10), never a day that ran past
 * midnight — wrapping it round paid 21 hours for one such slip.
 */
const span = (from?: string, to?: string) => {
  const minutes = toMinutes(to) - toMinutes(from);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
};

/**
 * Reads the times of a day: the punches, then the admin's corrected times on top.
 *
 * A correction usually fixes ONE end — "forgot to punch out, left at 9 pm" — so whatever
 * the admin did not type is still taken from the machine, and lunch gaps the machine saw
 * are kept when they fall inside the corrected day.
 */
function readTimes(
  record: AttendanceRecord | undefined,
  override: DayOverride,
  settings: AttendanceSettings,
  isPast: boolean
): Reading {
  const machine = readPunches(record, settings, isPast);
  const legacyIn = record?.manuallyEdited ? record.checkIn : undefined;
  const legacyOut = record?.manuallyEdited ? record.checkOut : undefined;
  if (!override.checkIn && !override.checkOut && !record?.manuallyEdited) return machine;

  const checkIn = override.checkIn || legacyIn || machine.checkIn;
  const checkOut =
    override.checkOut || legacyOut || machine.checkOut;
  if (!checkIn || !checkOut) {
    return { checkIn, openCheckIn: checkIn, inShop: 0, gaps: [], complete: false, flags: [] };
  }
  const inMin = toMinutes(checkIn);
  const outMin = toMinutes(checkOut);
  if (!(outMin > inMin)) {
    return {
      checkIn,
      checkOut,
      inShop: 0,
      gaps: [],
      complete: false,
      flags: ['The leave time is before the arrival time. Use 24-hour time: 9 pm is 21:00.'],
      invalid: true,
    };
  }
  const gaps = machine.gaps.filter(
    (gap) => toMinutes(gap.from) >= inMin && toMinutes(gap.to) <= outMin
  );
  return { checkIn, checkOut, inShop: span(checkIn, checkOut), gaps, complete: true, flags: [] };
}

/** The day exactly as the machine recorded it. */
function readPunches(
  record: AttendanceRecord | undefined,
  settings: AttendanceSettings,
  isPast: boolean
): Reading {
  const punches = record?.punches?.length
    ? record.punches
    : [record?.checkIn, record?.checkOut].filter(Boolean) as string[];
  if (punches.length === 0) return { inShop: 0, gaps: [], complete: false, flags: [] };

  const timeline = buildDayTimeline(punches, settings);
  let periods = timeline.periods;
  const flags: string[] = [];

  if (timeline.assumed && periods.length > 0) {
    /*
     * Repeat presses left an odd count, so the day is one stretch. It must end at the LAST
     * press, not the first of the final repeat run (10:02, 14:04, 15:00, 15:04 ended at
     * 15:00 and paid the lunch hour as work). Which presses were lunch cannot be known, so
     * the person's unpunched lunch applies and the admin is asked to look.
     */
    const last = [...new Set(punches.filter(Boolean))].sort().pop() as string;
    periods = [{ checkIn: periods[0].checkIn, checkOut: last, minutes: 0 }];
    flags.push('Repeat presses — the punches are unclear. Check the times and lunch.');
  }

  if (timeline.incomplete && timeline.openCheckIn) {
    if (periods.length === 0) {
      return { checkIn: timeline.openCheckIn, openCheckIn: timeline.openCheckIn, inShop: 0, gaps: [], complete: false, flags };
    }
    if (!isPast) {
      // Today, back from lunch and still working: not finished yet.
      return {
        checkIn: periods[0].checkIn,
        openCheckIn: timeline.openCheckIn,
        inShop: 0,
        gaps: [],
        complete: false,
        flags,
      };
    }
    /*
     * A finished day with an odd number of punches — almost always the return from lunch
     * was not punched (in 10:00, lunch 14:04, out 21:10). Read it as arrival to the last
     * punch with an unpunched lunch, and ask the admin to look rather than paying half a day.
     */
    periods = [{ checkIn: periods[0].checkIn, checkOut: timeline.openCheckIn, minutes: 0 }];
    flags.push('Odd number of punches — lunch return probably not punched. Check the times.');
  }

  const checkIn = periods[0].checkIn;
  const checkOut = periods[periods.length - 1].checkOut;
  const gaps = periods.slice(1).map((period, index) => ({
    from: periods[index].checkOut,
    to: period.checkIn,
    minutes: Math.max(0, toMinutes(period.checkIn) - toMinutes(periods[index].checkOut)),
  }));

  return { checkIn, checkOut, inShop: span(checkIn, checkOut), gaps, complete: true, flags };
}

/**
 * One person's one day: times, lunch, worked, agreed, extra, short and every rupee, with the
 * reason for each. `today` is injectable so tests do not depend on the clock.
 */
export function computeDay(
  employee: AttendanceEmployee,
  record: AttendanceRecord | undefined,
  dateKey: string,
  settings: AttendanceSettings = DEFAULT_ATTENDANCE_SETTINGS,
  today: string = dateKeyOf(new Date())
): DayPay {
  const rates = ratesFor(employee, dateKey, settings);
  const override: DayOverride = record?.dayOverride || {};
  const holiday = holidayOn(dateKey, settings);

  let calendar = calendarKind(dateKey, settings);
  if (override.kind === 'work') calendar = 'work';
  if (override.kind === 'holiday') calendar = 'holiday';

  const isPast = dateKey < today;
  const reading = readTimes(record, override, settings, isPast);
  const flags: string[] = reading.invalid ? [...reading.flags] : [];
  const hint = reading.invalid ? undefined : reading.flags[0];
  const legacyHours =
    typeof record?.overrideHours === 'number' && Number.isFinite(record.overrideHours)
      ? Math.round(record.overrideHours * 60)
      : undefined;

  const edited =
    Object.keys(override).some((key) => !['by', 'at', 'note'].includes(key)) ||
    !!record?.manuallyEdited ||
    legacyHours !== undefined;

  // Lunch: the admin's figure, else the real gap, else the person's unpunched lunch.
  let lunchMinutes = 0;
  let lunchSource: DayPay['lunchSource'] = 'none';
  let lunchFrom: string | undefined;
  let lunchTo: string | undefined;
  if (typeof override.lunchMinutes === 'number') {
    lunchMinutes = Math.max(0, override.lunchMinutes);
    lunchSource = 'admin';
  } else if (reading.gaps.length > 0) {
    lunchMinutes = reading.gaps.reduce((sum, gap) => sum + gap.minutes, 0);
    lunchSource = 'punched';
    lunchFrom = reading.gaps[0].from;
    lunchTo = reading.gaps[0].to;
  } else if (reading.complete && reading.inShop > LUNCH_ONLY_AFTER_MINUTES && rates.lunchIfNotPunched > 0) {
    lunchMinutes = rates.lunchIfNotPunched;
    lunchSource = 'not-punched';
  }

  // Lunch inside the agreed hours: shown, but not taken off the time worked.
  let workedMinutes = reading.complete
    ? Math.max(0, reading.inShop - (employee.lunchIsPaid ? 0 : lunchMinutes))
    : 0;
  if (typeof override.workedMinutes === 'number') workedMinutes = Math.max(0, override.workedMinutes);
  else if (legacyHours !== undefined) workedMinutes = Math.max(0, legacyHours);

  const hasWorkedFigure =
    reading.complete || typeof override.workedMinutes === 'number' || legacyHours !== undefined;

  const day: DayPay = {
    date: dateKey,
    weekday: parseDateKey(dateKey).getDay(),
    calendar,
    holidayName: holiday?.name,
    status: 'worked',
    checkIn: reading.checkIn,
    checkOut: reading.checkOut,
    openCheckIn: reading.openCheckIn,
    inShopMinutes: reading.inShop,
    lunchMinutes,
    lunchSource,
    lunchFrom,
    lunchTo,
    workedMinutes,
    agreedMinutes: calendar === 'work' ? rates.agreedMinutes : rates.holidayFullDayMinutes,
    extraMinutes: 0,
    rawExtraMinutes: 0,
    shortMinutes: 0,
    basePay: 0,
    extraPay: 0,
    holidayPay: 0,
    total: 0,
    inSalary: false,
    edited,
    flags,
    hint,
    note: override.note,
  };

  // Paise are kept unrounded here and rounded only on the period total, so 27 days of a
  // ₹12,000 salary add back to ₹12,000 rather than ₹11,999.88.
  /*
   * A working day the admin declared a holiday for a salaried person: like a festival, the
   * salary covers it. Without this the day pays nothing while the month's day value still
   * assumes it was a working day — the salary would come up one day short.
   */
  const salaryCoversMarkedHoliday =
    employee.salaryMode === 'monthly' &&
    override.kind === 'holiday' &&
    calendarKind(dateKey, settings) === 'work';

  const finish = () => {
    if (salaryCoversMarkedHoliday && !day.inSalary && typeof override.amount !== 'number') {
      day.basePay += rates.dayValue;
      day.inSalary = true;
    }
    day.total = day.basePay + day.extraPay + day.holidayPay;
    // A guessed reading is worth the admin's time only when it leaves the person short.
    if (day.hint && !day.edited && day.status === 'worked' && day.workedMinutes < day.agreedMinutes) {
      day.flags.push(day.hint);
    }
    return day;
  };

  // Leave / absent by the admin's word: nothing, unless they also typed an amount.
  if (override.kind === 'leave' || override.kind === 'absent') {
    day.status = override.kind === 'leave' ? 'leave' : 'absent';
    day.workedMinutes = 0;
    day.agreedMinutes = 0;
    if (typeof override.amount === 'number') day.basePay = Math.max(0, override.amount);
    return finish();
  }

  const nothingRecorded = !record || (!reading.checkIn && !hasWorkedFigure);
  if (nothingRecorded && !override.payFullDay && typeof override.amount !== 'number') {
    day.agreedMinutes = calendar === 'work' ? rates.agreedMinutes : 0;
    if (dateKey > today) day.status = 'future';
    else if (calendar === 'work') day.status = dateKey === today ? 'future' : 'absent';
    else {
      day.status = 'off';
      day.inSalary = employee.salaryMode === 'monthly';
      // The month's salary pays its Sundays and holidays (day value = salary ÷ days in month).
      if (day.inSalary && typeof override.amount !== 'number') day.basePay = rates.dayValue;
    }
    return finish();
  }

  if (!hasWorkedFigure && !override.payFullDay && typeof override.amount !== 'number') {
    day.status = 'no-checkout';
    if (isPast) day.flags.push('No check-out — enter the time they left.');
    return finish();
  }

  if (calendar === 'work') {
    day.basePay = override.payFullDay
      ? rates.dayValue
      : rates.perMinute * Math.min(workedMinutes, rates.agreedMinutes);
    day.shortMinutes = override.payFullDay ? 0 : Math.max(0, rates.agreedMinutes - workedMinutes);
    day.rawExtraMinutes = Math.max(0, workedMinutes - rates.agreedMinutes);
    const extraWaitsForApproval = employee.extraNeedsApproval && !override.approveExtra;
    day.extraMinutes =
      override.noExtra || extraWaitsForApproval || day.rawExtraMinutes < rates.extraMinMinutes
        ? 0
        : day.rawExtraMinutes;
    if (extraWaitsForApproval && day.rawExtraMinutes >= rates.extraMinMinutes) {
      day.extraAwaitingApproval = true;
    }
    day.extraPay = rates.extraPerMinute * day.extraMinutes;
  } else {
    // Sunday or holiday worked: a full day after the holiday minimum, pro-rata below it,
    // on top of the day the salary already pays for it.
    if (employee.salaryMode === 'monthly' && typeof override.amount !== 'number') {
      day.basePay = rates.dayValue;
      day.inSalary = true;
    }
    day.holidayPay = override.payFullDay
      ? rates.dayValue
      : rates.dayValue * Math.min(1, workedMinutes / rates.holidayFullDayMinutes);
  }

  if (typeof override.amount === 'number') {
    const amount = Math.max(0, override.amount);
    day.basePay = calendar === 'work' ? amount : 0;
    day.holidayPay = calendar === 'work' ? 0 : amount;
    day.extraPay = 0;
  }

  return finish();
}

/* ------------------------------------------------------------------- the period */

export function emptyTotals(): PeriodTotals {
  return {
    daysWorked: 0,
    holidaysWorked: 0,
    absentDays: 0,
    leaveDays: 0,
    inShopMinutes: 0,
    lunchMinutes: 0,
    workedMinutes: 0,
    extraMinutes: 0,
    shortMinutes: 0,
    basePay: 0,
    extraPay: 0,
    holidayPay: 0,
    total: 0,
    needsFix: 0,
  };
}

export function sumDays(days: DayPay[]): PeriodTotals {
  const totals = emptyTotals();
  for (const day of days) {
    if (day.status === 'worked') {
      if (day.calendar === 'work') totals.daysWorked++;
      else totals.holidaysWorked++;
    }
    if (day.status === 'absent') totals.absentDays++;
    if (day.status === 'leave') totals.leaveDays++;
    if (day.flags.length > 0) totals.needsFix++;
    totals.inShopMinutes += day.inShopMinutes;
    totals.lunchMinutes += day.status === 'worked' ? day.lunchMinutes : 0;
    totals.workedMinutes += day.workedMinutes;
    totals.extraMinutes += day.extraMinutes;
    totals.shortMinutes += day.shortMinutes;
    totals.basePay += day.basePay;
    totals.extraPay += day.extraPay;
    totals.holidayPay += day.holidayPay;
  }
  totals.basePay = round2(totals.basePay);
  totals.extraPay = round2(totals.extraPay);
  totals.holidayPay = round2(totals.holidayPay);
  totals.total = round2(totals.basePay + totals.extraPay + totals.holidayPay);
  return totals;
}

/**
 * A salaried Sunday/holiday with nothing recorded is paid only when the person was working
 * around it: a worked day in the 6 days before AND in the 6 days after (days after the period
 * or not yet come count as fine). Someone with no records, or who left or joined mid-month,
 * is not paid the Sundays they were not with the shop.
 */
function unpayIdleOffDays(days: DayPay[], today: string): void {
  const isWorked = (day: DayPay | undefined) => !!day && (day.status === 'worked' || day.status === 'leave');
  days.forEach((day, index) => {
    if (day.status !== 'off' || !day.inSalary) return;
    // Days before the period are unknown: fine, unless the person was absent in between.
    const window = days.slice(Math.max(0, index - 6), index);
    const before =
      window.some(isWorked) || (index - 6 < 0 && !window.some((d) => d.status === 'absent'));
    let after = false;
    for (let i = index + 1; i <= index + 6; i++) {
      const next = days[i];
      if (!next || next.date >= today || isWorked(next)) { after = true; break; }
    }
    if (before && after) return;
    day.basePay = 0;
    day.inSalary = false;
    day.total = day.basePay + day.extraPay + day.holidayPay;
  });
}

/** Every day of a period for one person, and the totals. */
export function computePeriod(
  employee: AttendanceEmployee,
  records: AttendanceRecord[],
  start: string,
  end: string,
  settings: AttendanceSettings = DEFAULT_ATTENDANCE_SETTINGS,
  today: string = dateKeyOf(new Date())
): PeriodPay {
  const byDate = new Map<string, AttendanceRecord>();
  for (const record of records) {
    if (record.empCode === employee.empCode && record.date >= start && record.date <= end) {
      byDate.set(record.date, record);
    }
  }

  const needsSetup =
    !employee.salaryMode || !employee.salaryAmount || Number(employee.salaryAmount) <= 0;
  const days = end < start
    ? []
    : eachDate(start, end).map((date) => computeDay(employee, byDate.get(date), date, settings, today));
  unpayIdleOffDays(days, today);

  return { days, totals: sumDays(days), rates: ratesFor(employee, start, settings), needsSetup };
}

/** Whole rupees for display. The sums underneath keep their paise. */
export function formatRupees(amount: number): string {
  const rounded = Math.round(amount || 0);
  return `${rounded < 0 ? '−' : ''}₹${Math.abs(rounded).toLocaleString('en-IN')}`;
}
