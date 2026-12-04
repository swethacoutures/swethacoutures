/** Shared types for the biometric attendance & payroll module. */

export type SalaryMode = 'monthly' | 'daily' | 'hourly';

export type PayCycle = 'weekly' | 'monthly';

/** What kind of day the admin says this was, overriding the calendar. */
export type DayKind = 'work' | 'holiday' | 'leave' | 'absent';

/**
 * Everything an admin can set by hand on one person's day. Every field is optional and
 * only the ones present win over the calculation, so the raw punches stay the source of
 * truth for everything the admin did not touch.
 */
export interface DayOverride {
  /** 'HH:mm' — corrected arrival / departure. */
  checkIn?: string;
  checkOut?: string;
  /** Lunch to take off, in minutes, instead of the punched or assumed one. */
  lunchMinutes?: number;
  /** Worked time in minutes, instead of in-shop minus lunch. */
  workedMinutes?: number;
  /** Treat the day as a working day, a holiday, paid nothing (leave/absent). */
  kind?: DayKind;
  /** Pay the full day however long it ran. Extra hours are still added. */
  payFullDay?: boolean;
  /** Do not pay the extra hours on this day. */
  noExtra?: boolean;
  /** Pay this day's extra hours for someone whose extra time needs approval. */
  approveExtra?: boolean;
  /** ₹ for the whole day, beating every rule above. */
  amount?: number;
  note?: string;
  by?: string;
  at?: string;
}

/** A shop holiday declared by the admin — a festival, a closure. Sundays need no entry. */
export interface ShopHoliday {
  /** 'YYYY-MM-DD' */
  date: string;
  name: string;
}

/**
 * One unique person tracked by the fingerprint device.
 * Firestore doc ID = empCode — the numeric user PIN assigned on the fingerprint device.
 */
export interface AttendanceEmployee {
  id: string;
  empCode: string;
  name: string;
  department?: string;
  /** null until the admin configures pay. Such an employee contributes 0 to payroll. */
  salaryMode: SalaryMode | null;
  salaryAmount: number;
  /** Used by the hourly mode's day estimates and shown as context on the payroll tab. */
  standardHoursPerDay: number;
  active: boolean;
  /** Optional link to an existing `staff` doc. Purely informational. */
  linkedStaffId?: string;
  /** 'device' = created by a punch arriving over ADMS from the office terminal. */
  source: 'manual' | 'device';
  /**
   * How often this person is settled. Defaults by pay type: daily wage → weekly,
   * monthly salary → monthly. Only filters and groups the Payroll screen; pay is per day.
   */
  payCycle?: PayCycle;
  /**
   * Lunch taken off a day on which nobody punched out for lunch. Per person, because some
   * staff never punch for lunch and some never take one. Falls back to the shop rule.
   */
  lunchIfNotPunchedMinutes?: number;
  /** ₹ per extra hour. Unset = the same hourly rate as a normal day (day pay ÷ agreed hours). */
  extraRatePerHour?: number;
  /**
   * Lunch counts as work time (client, 4 Dec 2026): their agreed hours include the lunch, so
   * nothing is taken off the time in the shop.
   */
  lunchIsPaid?: boolean;
  /** Extra time is shown but paid only on days the admin approves it (`approveExtra`). */
  extraNeedsApproval?: boolean;
  firstSeenAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * One person, one calendar day.
 * Firestore doc ID = `${empCode}_${date}` — deterministic, which is what makes
 * re-syncing an overlapping window idempotent instead of duplicating rows.
 */
export interface AttendanceRecord {
  id: string;
  empCode: string;
  employeeName: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** 'HH:mm' */
  checkIn?: string;
  /** 'HH:mm' */
  checkOut?: string;
  hoursWorked: number;
  /** 'incomplete' = punched in but never out, so hours cannot be trusted. */
  status: 'present' | 'incomplete';
  /** Every raw punch seen that day, kept for audit when times look wrong. */
  punches?: string[];
  source: 'manual' | 'device';
  /** When true, sync will not overwrite checkIn/checkOut. */
  manuallyEdited?: boolean;
  /**
   * Paid hours set by hand for this one day, overriding every rule.
   *
   * The last resort when the times are right but the resulting hours are not — a day the
   * shop agreed to pay in full, a machine that recorded something nobody can explain. It
   * wins over the punches, over the pairing and over the break deduction, because an admin
   * who has looked at the day knows more than the arithmetic does.
   *
   * `undefined` means "no override". Zero is a real value: a day paid nothing on purpose.
   */
  overrideHours?: number;
  /** The admin's corrections for this day. See `DayOverride`. */
  dayOverride?: DayOverride;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * A salary payment for one employee for one month.
 * Firestore doc ID = `${empCode}_${periodKey}`.
 */
export interface SalaryPayment {
  id: string;
  empCode: string;
  employeeName: string;
  /** 'YYYY-MM' */
  periodKey: string;
  periodStart: string;
  periodEnd: string;
  /** Snapshot at time of payment — a later rate change must not rewrite history. */
  amount: number;
  daysWorked: number;
  hoursWorked: number;
  salaryMode: SalaryMode | null;
  /** Undo is a soft revert, so an accidental click and its correction both stay visible. */
  status: 'paid' | 'reverted';
  paidAt: string;
  paidBy: string;
  revertedAt?: string;
  revertedBy?: string;
}

/**
 * Shop-wide attendance rules. One document: `settings/attendance`.
 *
 * These are deliberately *not* stored per employee. The office runs one shift, and a single
 * set of rules is what makes "everyone is paid the same way" auditable. Because the rules
 * live here rather than being baked into each stored record, changing one and recalculating
 * a past month works — the raw punches are never rewritten.
 */
export interface AttendanceSettings {
  /** 'HH:mm' — the standard working day. Hours outside it still count towards pay. */
  officeStartTime: string;
  officeEndTime: string;
  /** Paid hours in a normal day. The divisor behind the hourly rate. */
  standardHoursPerDay: number;
  /**
   * Unpaid break deducted from a day where nobody punched out for lunch. When the punches
   * do show the person leaving and coming back, the real gap is used instead of this.
   */
  breakMinutes: number;
  /**
   * Repeat presses closer together than this are treated as one punch.
   *
   * People press the sensor again when they are unsure it read, and the terminal replays
   * a batch after a failed handshake. Without this the extra presses are read as leaving
   * and returning, which shreds the day into worthless fragments.
   */
  minPunchGapMinutes: number;
  /**
   * The shortest absence that counts as an unpaid break. Anything briefer stays paid —
   * stepping out for three minutes is not lunch.
   */
  minBreakMinutes: number;
  /** Weekday numbers that are not working days. 0 = Sunday. */
  weeklyOffDays: number[];
  /** Festivals and closures. Paid inside a monthly salary; working one earns holiday pay. */
  holidays?: ShopHoliday[];
  /** Minutes of work on a Sunday or holiday that earn a full day's pay. Less is pro-rata. */
  holidayFullDayMinutes?: number;
  /** Extra time shorter than this is not paid — a few minutes past closing is not overtime. */
  extraMinMinutes?: number;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  officeStartTime: '10:00',
  officeEndTime: '20:00',
  standardHoursPerDay: 9,
  breakMinutes: 60,
  minPunchGapMinutes: 5,
  minBreakMinutes: 20,
  weeklyOffDays: [0],
  holidays: [],
  holidayFullDayMinutes: 360,
  extraMinMinutes: 15,
};

/**
 * A fingerprint terminal that has contacted the ingest server.
 * Firestore doc ID = the device's serial number.
 */
export interface AttendanceDevice {
  id: string;
  sn: string;
  name: string;
  /**
   * 'pending' = seen but not yet trusted. Its punches are stored but kept out of
   * payroll until an admin approves it, so the public ingest endpoint cannot be used
   * by a stranger to invent attendance.
   */
  status: 'pending' | 'approved' | 'blocked';
  /** Any contact at all, including the empty command polls the device sends every ~30s. */
  lastSeenAt?: string;
  /** The last time an actual punch arrived. */
  lastPunchAt?: string;
  punchCount?: number;
  /** When the server last pushed the clock to this terminal. */
  lastClockSyncAt?: string;
  /**
   * How far out the device's clock was, in minutes, the last time a punch let us check.
   * Positive = the device is behind. Surfaced in the UI so a wrong clock is visible
   * before it turns into a month of wrong hours.
   */
  lastClockDriftMinutes?: number;
  /**
   * Minutes added to this terminal's punch times before they are stored.
   *
   * For a device whose clock cannot be made right. The wall display stays wrong, which is
   * cosmetic; the recorded hours become right, which is payroll.
   */
  clockOffsetMinutes?: number;
  ip?: string;
  firmware?: string;
  firstSeenAt?: string;
  updatedAt?: string;
  approvedAt?: string;
  approvedBy?: string;
}

/**
 * One fingerprint press, exactly as the device reported it.
 * Firestore doc ID = `${sn}_${userPin}_${YYYYMMDDHHmmss}` — deterministic, which is what
 * makes the device's retries idempotent instead of duplicating punches.
 */
export interface DevicePunch {
  id: string;
  deviceSn: string;
  userPin: string;
  employeeName?: string;
  /** The device's original string, stored verbatim and never reformatted. */
  punchTimeRaw: string;
  /** 'YYYY-MM-DD HH:mm:ss' */
  punchTimeLocal: string;
  /** 'YYYY-MM-DD' */
  punchDate: string;
  /** ISO 8601 UTC, derived by applying the configured device offset. */
  punchTimeUtc?: string;
  punchState?: string;
  punchStateLabel?: string;
  verifyMode?: string;
  workCode?: string;
  source?: string;
  /** True while the sending device was still awaiting approval. */
  parked?: boolean;
  receivedAt?: string;
}
