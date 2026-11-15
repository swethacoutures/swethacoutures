/**
 * ZKTeco ADMS protocol + ingest logic — SERVER SIDE ONLY.
 *
 * Deliberately self-contained: no imports at all. That is what lets the same code run in
 * three places without a build step — the Vercel serverless function, the Vite dev server
 * (so the device can be tested over the office LAN), and the simulator in
 * scripts/simulate-device.ts. The database is injected as a `DocStore`, so the simulator
 * can exercise every path against an in-memory store with no Firebase project at all.
 *
 * The device is an unforgiving HTTP client: it reads the response *body* literally, ignores
 * JSON entirely, and treats anything it does not understand as a failure it must retry
 * forever. Every rule below that looks strange exists because of that.
 */

/* ------------------------------------------------------------------ collections */

export const COLLECTIONS = {
  devices: 'devices',
  punches: 'devicePunches',
  rawLogs: 'deviceRawLogs',
  employees: 'attendanceEmployees',
  records: 'attendanceRecords',
  commands: 'deviceCommands',
} as const;

/* ---------------------------------------------------------------------- types */

export type DocData = Record<string, unknown>;

/** The minimal database surface this module needs. */
export interface DocStore {
  get(collection: string, id: string): Promise<DocData | null>;
  getMany(collection: string, ids: string[]): Promise<Map<string, DocData>>;
  setMany(collection: string, entries: { id: string; data: DocData }[]): Promise<number>;
  set(collection: string, id: string, data: DocData): Promise<void>;
}

export interface IngestConfig {
  /** Minutes east of UTC that the device's clock is set to. India = 330. */
  timezoneOffsetMinutes: number;
  /**
   * What the terminal internally believes its timezone to be, in minutes east of UTC.
   *
   * ZKTeco ships from China with a factory default of **GMT+8 (480)**. The device reads the
   * HTTP `Date` header (UTC) and adds this offset to get the time it displays and stamps on
   * punches. If the device shows a different timezone, this value must match.
   *
   * When this differs from `timezoneOffsetMinutes` (the shop's actual timezone), the server
   * compensates both the `Date` header and the `SET OPTION DateTime=` command so the device
   * displays and stamps the correct local time.
   */
  deviceInternalTzMinutes: number;
  /** Trust any device that connects. Off by default; approve in the app instead. */
  autoApproveDevices: boolean;
  /** 'data' logs uploads only, 'all' also logs the ~30s command polls, 'off' logs nothing. */
  rawLogMode: 'data' | 'all' | 'off';
  rawLogMaxBytes: number;
  rawLogRetentionDays: number;
  /** Optional serial-number allowlist. Empty = accept any device (then quarantine it). */
  deviceSerials: string[];
}

export interface DeviceRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  /** Already decoded to text by the adapter. */
  body: string;
  bodyBytes: number;
  headers: Record<string, string>;
  remoteAddress: string;
}

export interface DeviceResponse {
  status: number;
  body: string;
  /** Short line for the server log. */
  log: string;
  /**
   * Minutes to shift this reply's `Date` header by, learned from this device's own drift.
   * Undefined when the request never got as far as identifying a device; the adapter then
   * falls back to the config default.
   */
  clockShiftMinutes?: number;
}

export function defaultConfig(env: Record<string, string | undefined> = {}): IngestConfig {
  const offset = /^([+-])(\d{2}):?(\d{2})$/.exec((env.DEVICE_TZ_OFFSET || '+05:30').trim());
  const minutes = offset
    ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3]))
    : 330;

  /*
   * What the terminal's own clock believes its timezone is.
   *
   * 🔴 The default is the shop's own offset — that is, NO compensation, send the honest
   * time. It used to default to +08:00 on the theory that ZKTeco ships from China on
   * Beijing time. Guessing that is what put the shop's clock 2h30m WRONG: the replacement
   * terminal's Time Zone was already correct, so subtracting 150 minutes from the `Date`
   * header dragged it 2h30m behind instead of fixing anything.
   *
   * A terminal that keeps correct time needs nothing from us. One that does not is
   * corrected per-device, from measurement, by `noticeClockDrift`. This variable only
   * chooses the starting point for a device we have never heard from.
   */
  const internalTz = /^([+-])(\d{2}):?(\d{2})$/.exec((env.DEVICE_INTERNAL_TZ || '').trim());
  const internalTzMinutes = internalTz
    ? (internalTz[1] === '-' ? -1 : 1) * (Number(internalTz[2]) * 60 + Number(internalTz[3]))
    : minutes;

  const rawMode = (env.RAW_LOG_MODE || 'data').trim().toLowerCase();

  return {
    timezoneOffsetMinutes: minutes,
    deviceInternalTzMinutes: internalTzMinutes,
    autoApproveDevices: /^(1|true|yes|on)$/i.test(String(env.AUTO_APPROVE_DEVICES || '')),
    rawLogMode: rawMode === 'all' || rawMode === 'off' ? rawMode : 'data',
    rawLogMaxBytes: Number(env.RAW_LOG_MAX_BYTES) || 16 * 1024,
    rawLogRetentionDays: Number(env.RAW_LOG_RETENTION_DAYS) || 14,
    deviceSerials: (env.DEVICE_SERIALS || '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  };
}

/* ------------------------------------------------------------------- protocol */

/**
 * Decodes a raw body without trusting the device's declared charset.
 *
 * These terminals routinely send a wrong or absent Content-Type and a Content-Length that
 * does not match the bytes. UTF-8 is tried first and falls back to latin1, which cannot
 * throw and preserves the tab-separated numeric data we actually want.
 */
export function decodeBody(buffer: Buffer): string {
  if (!buffer || buffer.length === 0) return '';
  const utf8 = buffer.toString('utf8');
  return utf8.includes('�') ? buffer.toString('latin1') : utf8;
}

/** Splits an upload body into rows, tolerating \r\n, \n and bare \r. */
export function splitRows(body: string): string[] {
  return String(body || '')
    .split(/\r\n|\n|\r/)
    .map((row) => row.replace(/\s+$/, ''))
    .filter((row) => row.length > 0);
}

/** Splits a key=value row (USERINFO and friends). */
export function splitFields(row: string): string[] {
  if (row.includes('\t')) return row.split('\t');
  return row.trim().split(/ {1,}/);
}

/**
 * Splits one ATTLOG row into fields.
 *
 * ATTLOG cannot use the generic splitter for its space fallback, because its second field
 * is a timestamp that *contains a space*. Splitting `1003 2026-08-09 10:00:00 0 1` on
 * whitespace tears the date from the time, and the row is dropped as malformed — a silent
 * loss of a real punch. So the fallback matches the timestamp as a unit.
 */
export function splitAttlogRow(row: string): string[] {
  if (row.includes('\t')) return row.split('\t');

  const spaced =
    /^(\S+)[ \t]+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)(?:[ \t]+(\S+))?(?:[ \t]+(\S+))?/.exec(
      row.trim()
    );

  if (spaced) return [spaced[1], spaced[2], spaced[3] ?? '', spaced[4] ?? ''];
  return row.trim().split(/ {1,}/);
}

export interface NormalisedTime {
  /** 'YYYY-MM-DD HH:mm:ss' */
  local: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** 'HH:mm' */
  time: string;
  /** 'YYYYMMDDHHmmss' — used in the punch document ID. */
  compact: string;
}

/** Validates and normalises a device timestamp. Returns null for anything unparseable. */
export function normaliseTimestamp(
  raw: string,
  /**
   * Minutes to add to whatever the device said, to turn its clock into the real one.
   *
   * 🔴 THIS IS THE ONE THAT ACTUALLY PROTECTS PAYROLL. Some terminals cannot be made to
   * keep the right time — this shop's K40 Pro re-synchronises from the network on every
   * request and can only hold a whole-hour timezone, so on India's UTC+5:30 it sits exactly
   * 30 minutes behind no matter what is set on the keypad or sent as a command.
   *
   * Rather than keep fighting the device, the correction is applied here, where we have
   * complete control: the punch is stored at the time it really happened. The screen on the
   * wall stays half an hour out — cosmetic — while the hours people are paid for are right,
   * which is the part that matters.
   */
  offsetMinutes = 0
): NormalisedTime | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    String(raw || '').trim()
  );
  if (!match) return null;

  let [, year, month, day, hour, minute, second = '00'] = match;

  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;


  // Reject impossible dates rather than letting Date silently roll them over —
  // '2026-02-31' quietly becoming 3 March would be a wrong attendance day.
  const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    probe.getUTCFullYear() !== Number(year) ||
    probe.getUTCMonth() !== Number(month) - 1 ||
    probe.getUTCDate() !== Number(day)
  ) {
    return null;
  }

  /*
   * The correction is applied AFTER the date has been validated, never before. Shifting
   * first would turn an impossible date into a plausible one — '2026-02-31' plus half an
   * hour becomes 3 March, which then passes every check and quietly files a punch on a day
   * it did not happen. Rejecting nonsense is the whole point of the probe above.
   *
   * Shifted by arithmetic on a UTC instant and read back with UTC getters — never local
   * ones, because the server runs in UTC and a laptop in Kakinada does not, and the answer
   * must not depend on which. This also carries a punch across midnight, and across a month
   * or year boundary, which a naive minute-add would not.
   */
  if (offsetMinutes) {
    const shifted = new Date(
      Date.UTC(
        Number(year), Number(month) - 1, Number(day),
        Number(hour), Number(minute), Number(second)
      ) + offsetMinutes * 60 * 1000
    );
    const pad = (value: number) => String(value).padStart(2, '0');
    year = String(shifted.getUTCFullYear());
    month = pad(shifted.getUTCMonth() + 1);
    day = pad(shifted.getUTCDate());
    hour = pad(shifted.getUTCHours());
    minute = pad(shifted.getUTCMinutes());
    second = pad(shifted.getUTCSeconds());
  }

  return {
    local: `${year}-${month}-${day} ${hour}:${minute}:${second}`,
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}`,
    compact: `${year}${month}${day}${hour}${minute}${second}`,
  };
}

/**
 * Converts the device's naive local wall-clock to a UTC instant.
 *
 * Done by arithmetic on the parsed parts rather than `new Date(string)`, which would apply
 * the *server's* timezone — and Vercel runs in UTC, so every punch would land 5.5 hours out.
 */
export function toUtcIso(time: NormalisedTime, offsetMinutes: number): string {
  const [datePart, timePart] = time.local.split(' ');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second] = timePart.split(':').map(Number);
  return new Date(
    Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60000
  ).toISOString();
}

export interface AttlogRow {
  userPin: string;
  raw: string;
  timestampRaw: string;
  normalised: NormalisedTime;
  punchState: string;
  verifyMode: string;
  workCode: string;
}

/**
 * Parses an ATTLOG upload.
 * `user_pin, timestamp, punch_state, verify_mode, work_code, reserved, reserved`
 *
 * A bad row is skipped and counted, never thrown. Rejecting the whole upload would make the
 * device replay it forever, so one corrupt row would block every good punch behind it.
 */
export function parseAttlog(
  body: string,
  /** Minutes to add to every timestamp — see `normaliseTimestamp`. */
  offsetMinutes = 0
): {
  rows: AttlogRow[];
  skipped: { line: number; raw: string; reason: string }[];
} {
  const rows: AttlogRow[] = [];
  const skipped: { line: number; raw: string; reason: string }[] = [];

  splitRows(body).forEach((line, index) => {
    const [pin, timestamp, punchState = '', verifyMode = '', workCode = ''] =
      splitAttlogRow(line);

    if (!pin || !timestamp) {
      skipped.push({ line: index + 1, raw: line, reason: 'missing user pin or timestamp' });
      return;
    }

    const normalised = normaliseTimestamp(timestamp, offsetMinutes);
    if (!normalised) {
      skipped.push({ line: index + 1, raw: line, reason: `unparseable timestamp "${timestamp}"` });
      return;
    }

    rows.push({
      userPin: String(pin).trim(),
      raw: line,
      timestampRaw: String(timestamp).trim(),
      normalised,
      punchState: String(punchState).trim(),
      verifyMode: String(verifyMode).trim(),
      workCode: String(workCode).trim(),
    });
  });

  return { rows, skipped };
}

/**
 * Parses a USERINFO upload — `PIN=1<TAB>Name=Asha<TAB>...` per row.
 *
 * Only the PIN and name are taken. Fingerprint templates, passwords and card numbers are
 * deliberately never stored: we want the punch event, and biometrics stay on the device.
 */
export function parseUserInfo(body: string): { pin: string; name: string }[] {
  const entries: { pin: string; name: string }[] = [];

  for (const line of splitRows(body)) {
    const pairs: Record<string, string> = {};
    for (const field of splitFields(line)) {
      const separator = field.indexOf('=');
      if (separator <= 0) continue;
      pairs[field.slice(0, separator).trim().toLowerCase()] = field.slice(separator + 1).trim();
    }
    if (pairs.pin) entries.push({ pin: pairs.pin, name: pairs.name || '' });
  }

  return entries;
}

const PUNCH_STATE_LABELS: Record<number, string> = {
  0: 'Check in',
  1: 'Check out',
  2: 'Break out',
  3: 'Break in',
  4: 'Overtime in',
  5: 'Overtime out',
};

export function punchStateLabel(state: string): string {
  return PUNCH_STATE_LABELS[Number.parseInt(String(state ?? '').trim(), 10)] || 'Punch';
}

/**
 * How far to shift the `Date` header we send a device.
 *
 * 🔴 THE CLOCK FIX. The device reads the HTTP `Date` header (which is in UTC per the HTTP
 * spec) and then adds its own internal timezone to display and stamp punches. When the
 * device's internal timezone differs from the shop's, every response pushes the wrong time.
 *
 * The compensation is: `shopTz − deviceTz`. For India (+5:30 = 330 min) and a Chinese
 * factory-default device (+8:00 = 480 min), that is 330 − 480 = **−150 minutes**: the
 * header is sent 2h30m behind UTC so the device's +8:00 addition lands on India time.
 *
 *     header (UTC − 150 min) + device's +8:00 = UTC + 330 min = correct India time ✅
 *
 * If a replacement device keeps correct time on its own, set `DEVICE_INTERNAL_TZ` equal to
 * `DEVICE_TZ_OFFSET` (both +05:30) and the shift becomes zero — no compensation needed.
 *
 * 🔴 A shift is a LAST RESORT, and the default is zero. Measured 2026-09-04: this function
 * was returning −150 for a terminal whose Time Zone was already +05:30, and the shop clock
 * read 2h30m BEHIND — the shift was the entire fault. A device that keeps correct time must
 * be sent the correct time. Never assume a device's timezone; measure it.
 *
 * The per-device value learned by `noticeClockDrift` overrides this. This function only
 * supplies the opening guess for a terminal we have never heard from.
 */
export function clockCompensationMinutes(config: IngestConfig): number {
  return config.timezoneOffsetMinutes - config.deviceInternalTzMinutes;
}

/** Nothing legitimate exceeds a whole timezone's worth of correction. */
export const CLOCK_SHIFT_LIMIT_MINUTES = 14 * 60;

/**
 * The `Date` header value to send a device.
 *
 * The terminal re-derives its displayed clock from this header on every poll (~16s), which
 * is why the shop clock follows whatever we put here and why closing ZKBioTime handed the
 * clock straight back to us. `shiftMinutes` is that device's learned correction; omitted,
 * the config default applies, and both are normally zero — the honest time.
 */
export function deviceDateHeader(
  config: IngestConfig,
  now: Date = new Date(),
  shiftMinutes?: number | null
): string {
  const shift =
    typeof shiftMinutes === 'number' && Number.isFinite(shiftMinutes)
      ? shiftMinutes
      : clockCompensationMinutes(config);
  const clamped = Math.max(-CLOCK_SHIFT_LIMIT_MINUTES, Math.min(CLOCK_SHIFT_LIMIT_MINUTES, shift));
  return new Date(now.getTime() + clamped * 60 * 1000).toUTCString();
}

/**
 * The `TimeZone=` line, or nothing at all.
 *
 * 🔴 India is UTC+**5:30**, and this used to send `TimeZone=5.5`. The terminal parses that
 * field as a whole number of hours, so it read `5` and sat exactly **30 minutes behind** —
 * a punch at 00:22 was recorded as 23:52 the previous day, which also throws the date out
 * either side of midnight.
 *
 * A half-hour zone simply cannot be expressed in this field, so for one we send nothing and
 * let `SET OPTION DateTime=` carry the absolute local time instead. That is unambiguous: it
 * is the wall-clock time we want the device to show, with no offset arithmetic on its side.
 */
function timeZoneLines(config: IngestConfig): string[] {
  const hours = config.timezoneOffsetMinutes / 60;
  return Number.isInteger(hours) ? [`TimeZone=${hours}`] : [];
}

/**
 * The boot handshake reply.
 *
 * Not JSON and not free-form: a `GET OPTION FROM: <SN>` header followed by key=value lines.
 * This is what tells the device how to behave — how often to talk to us, what it may upload,
 * and that we want realtime delivery rather than batching. `Stamp=0` asks it to send
 * everything it holds, so a device that buffered while we were unreachable flushes on
 * reconnect.
 */
export function buildHandshakeResponse(serialNumber: string, config: IngestConfig): string {
  return [
    `GET OPTION FROM: ${serialNumber}`,
    'Stamp=0',
    'OpStamp=0',
    'ErrorDelay=30',
    'Delay=30',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    // Which tables the device may push: attendance, operation log, user info, fingerprint.
    'TransFlag=1111000000',
    ...timeZoneLines(config),
    'Realtime=1',
    'Encrypt=0',
    'ATTLOGStamp=0',
    'OPERLOGStamp=0',
    'ATTPHOTOStamp=0',
    '',
  ].join('\n');
}

/**
 * PushSDK 2.x registration reply.
 *
 * Firmware with a "Push Service 2.x" build (this shop's K40 Pro reports 2.0.33S) may call
 * `/iclock/registry` before anything else and refuse to continue without a RegistryCode.
 * The code is server-assigned and opaque to us, so the serial itself is a fine value.
 */
export function buildRegistryResponse(serialNumber: string): string {
  return `RegistryCode=${serialNumber}\n`;
}

/**
 * PushSDK 2.x configuration reply for `/iclock/push`.
 *
 * The 2.x handshake asks for its operating parameters here rather than in the `cdata`
 * GET. `TransTables=User Transaction` is what subscribes us to attendance records;
 * without it the device connects happily and then never sends a punch.
 */
export function buildPushConfigResponse(serialNumber: string, config: IngestConfig): string {
  return [
    `registry=ok`,
    `RegistryCode=${serialNumber}`,
    `ServerVersion=2.4.1`,
    `ServerName=ADMS`,
    `PushProtVer=2.4.1`,
    `ErrorDelay=30`,
    `RequestDelay=10`,
    `TransTimes=00:00;14:05`,
    `TransInterval=1`,
    `TransTables=User Transaction`,
    `Realtime=1`,
    `SessionID=${serialNumber}`,
    `TimeoutSec=10`,
    ...timeZoneLines(config),
    '',
  ].join('\n');
}

/* --------------------------------------------------------------------- helpers */

const nowIso = () => new Date().toISOString();

/** Firestore document IDs may not contain '/' and may not be '.' or '..'. */
export function safeId(value: string): string {
  return String(value ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '_') || 'unknown';
}

/**
 * Decimal hours between two 'HH:mm' times.
 * Must stay in step with `hoursBetween` in src/utils/attendance/salaryCalc.ts.
 */
export function hoursBetween(checkIn?: string, checkOut?: string): number {
  if (!checkIn || !checkOut) return 0;
  const [inHour, inMinute] = checkIn.split(':').map(Number);
  const [outHour, outMinute] = checkOut.split(':').map(Number);
  if ([inHour, inMinute, outHour, outMinute].some((part) => Number.isNaN(part))) return 0;

  let minutes = outHour * 60 + outMinute - (inHour * 60 + inMinute);
  if (minutes < 0) minutes += 24 * 60; // shift crossed midnight
  return Math.round((minutes / 60) * 100) / 100;
}

/* --------------------------------------------------------------------- devices */

export interface DeviceState {
  id: string;
  status: string;
  punchCount: number;
  isNew: boolean;
  /** Minutes added to this terminal's punch times to correct a clock that cannot be fixed. */
  clockOffsetMinutes?: number;
  /**
   * When the server last pushed the clock to this device. Carried on the returned state so
   * the command poll can decide whether another sync is due without a second read — leaving
   * it off meant the check saw `undefined` every time and re-sent the command on every poll.
   */
  lastClockSyncAt?: string;
  /**
   * Minutes this device's `Date` header is shifted by, learned from its own drift.
   * Zero for a terminal that keeps correct time, which is the normal case.
   */
  clockShiftMinutes?: number;
}

/**
 * Records that we heard from a device, and returns its current state.
 *
 * An unknown serial is created as `pending`, not rejected. The endpoint is public — the
 * device cannot authenticate — so an allowlist is needed, but demanding the serial be known
 * before the device is plugged in makes deployment needlessly brittle. Quarantine plus a
 * one-click Approve in the app gives the same protection with none of that friction.
 */
export async function touchDevice(
  store: DocStore,
  config: IngestConfig,
  serialNumber: string,
  info: { ip?: string; firmware?: string; options?: string } = {}
): Promise<DeviceState> {
  const id = safeId(serialNumber);
  const existing = await store.get(COLLECTIONS.devices, id);
  const timestamp = nowIso();

  if (!existing) {
    const status = config.autoApproveDevices ? 'approved' : 'pending';
    await store.set(COLLECTIONS.devices, id, {
      sn: String(serialNumber),
      name: `Device ${serialNumber}`,
      status,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
      punchCount: 0,
      ip: info.ip || '',
      firmware: info.firmware || '',
      options: info.options || '',
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    return {
      id,
      status,
      punchCount: 0,
      isNew: true,
      clockShiftMinutes: clockCompensationMinutes(config),
    };
  }

  // Heartbeat only — a merge write, so an admin's rename or status change is not clobbered.
  const patch: DocData = { lastSeenAt: timestamp, updatedAt: timestamp };
  if (info.ip) patch.ip = info.ip;
  if (info.firmware) patch.firmware = info.firmware;
  if (info.options) patch.options = info.options;
  await store.set(COLLECTIONS.devices, id, patch);

  return {
    id,
    status: String(existing.status || 'pending'),
    punchCount: Number(existing.punchCount || 0),
    isNew: false,
    lastClockSyncAt: existing.lastClockSyncAt ? String(existing.lastClockSyncAt) : undefined,
    clockOffsetMinutes: Number(existing.clockOffsetMinutes) || 0,
    // `??` not `||`: a learned shift of 0 is the answer for a healthy device, and `||`
    // would throw it away and re-apply the config guess on every single reply.
    clockShiftMinutes:
      existing.clockShiftMinutes === undefined || existing.clockShiftMinutes === null
        ? clockCompensationMinutes(config)
        : Number(existing.clockShiftMinutes) || 0,
  };
}

/**
 * Notices that the terminal's clock is wrong, from the punches themselves.
 *
 * A punch carries the time the device believed it was. Comparing that with the time the
 * request actually arrived is the only clock check available — and it is a good one, because
 * a punch is delivered within a second or two of being made.
 *
 * When they disagree by more than `CLOCK_DRIFT_TOLERANCE_MINUTES`, the stored sync stamp is
 * cleared so the very next command poll (~30 seconds away) re-sends the time. That turns a
 * wrong clock into a self-correcting problem instead of one that waits for the next
 * scheduled sync — or for somebody to notice the hours are wrong on payday.
 */
export const CLOCK_DRIFT_TOLERANCE_MINUTES = 3;

/**
 * The shortest gap between two drift-triggered clock pushes.
 *
 * Without it the server and a misconfigured terminal fight each other every minute: we set
 * the time, the device's own stored timezone shoves it back, the next punch reports drift,
 * and we set it again. The observed shop device did exactly that — correct stamp, wrong
 * stamp, correct stamp, once a minute. Re-sending faster than this cannot win that argument
 * (only fixing the device's Time Zone setting can), and it fills the command channel and the
 * logs while trying.
 */
export const CLOCK_RESYNC_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * How long an unconfirmed drift reading stays eligible to be the first of a matching pair.
 *
 * Long enough to span a quiet morning with only a couple of punches, short enough that a
 * reading from a fault fixed last week cannot pair with one from today.
 */
export const CLOCK_CALIBRATION_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function noticeClockDrift(
  store: DocStore,
  config: IngestConfig,
  serialNumber: string,
  deviceLocalTimes: string[],
  now: Date = new Date()
): Promise<number | null> {
  const latest = deviceLocalTimes.filter(Boolean).sort().pop();
  if (!latest) return null;

  // 'YYYY-MM-DD HH:mm:ss' as the device believes it. Parsed by arithmetic, never by
  // `new Date(string)` — the server runs in UTC and that would shift it.
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(latest.trim());
  if (!match) return null;

  const [, year, month, day, hour, minute, second] = match;
  const deviceMs = Date.UTC(
    Number(year), Number(month) - 1, Number(day),
    Number(hour), Number(minute), Number(second || '0')
  );

  // The same instant expressed the way the device should be showing it.
  const shopMs = now.getTime() + config.timezoneOffsetMinutes * 60 * 1000;
  const driftMinutes = Math.round((shopMs - deviceMs) / 60000);

  const id = safeId(serialNumber);
  const device = await store.get(COLLECTIONS.devices, id);

  // Record the drift either way — the number is what makes a wrong clock visible in the
  // app instead of a mystery at month end.
  const patch: DocData = { lastClockDriftMinutes: driftMinutes, updatedAt: nowIso() };

  if (Math.abs(driftMinutes) <= CLOCK_DRIFT_TOLERANCE_MINUTES) {
    // The clock is right. Abandon any half-finished calibration so a single odd reading
    // from weeks ago cannot pair with an unrelated one today and move a good clock.
    if (device?.pendingDriftMinutes !== undefined && device?.pendingDriftMinutes !== null) {
      patch.pendingDriftMinutes = null;
    }
    await store.set(COLLECTIONS.devices, id, patch);
    return driftMinutes;
  }

  /*
   * The clock is wrong. Learn the correction rather than guessing it.
   *
   * The terminal displays `Date` header + its own stored timezone, so:
   *     drift = shopTz − shift − deviceTz
   * and the shift that drives drift to zero is simply `shift + drift`. That is stable:
   * once the clock is right the drift is zero and the shift stops moving.
   *
   * 🔴 Two agreeing measurements are required before applying it. A terminal that was
   * offline flushes its stored punches on reconnect, and those carry old timestamps — a
   * single reading of "three hours behind" may be a replayed buffer, not a wrong clock.
   * A real timezone error reproduces exactly; a backlog does not.
   */
  const previous = device?.pendingDriftMinutes;
  const pending =
    previous === undefined || previous === null ? null : Number(previous);
  const pendingAt = Date.parse(String(device?.pendingDriftAt || '')) || 0;
  const pendingFresh =
    pending !== null &&
    Number.isFinite(pending) &&
    now.getTime() - pendingAt <= CLOCK_CALIBRATION_WINDOW_MS;

  if (pendingFresh && Math.abs(driftMinutes - (pending as number)) <= CLOCK_DRIFT_TOLERANCE_MINUTES) {
    const current =
      device?.clockShiftMinutes === undefined || device?.clockShiftMinutes === null
        ? clockCompensationMinutes(config)
        : Number(device.clockShiftMinutes) || 0;

    patch.clockShiftMinutes = Math.max(
      -CLOCK_SHIFT_LIMIT_MINUTES,
      Math.min(CLOCK_SHIFT_LIMIT_MINUTES, current + driftMinutes)
    );
    patch.clockCalibratedAt = nowIso();
    patch.pendingDriftMinutes = null;
  } else {
    patch.pendingDriftMinutes = driftMinutes;
    patch.pendingDriftAt = nowIso();
  }

  const lastSync = Date.parse(String(device?.lastClockSyncAt || '')) || 0;
  if (now.getTime() - lastSync >= CLOCK_RESYNC_COOLDOWN_MS) {
    // Clearing the stamp is what arms the next poll to push the time.
    patch.lastClockSyncAt = '';
  }

  await store.set(COLLECTIONS.devices, id, patch);

  return driftMinutes;
}

/** Bumps the device's punch counters after a successful batch. */
export async function markDevicePunches(
  store: DocStore,
  serialNumber: string,
  device: DeviceState,
  count: number
): Promise<void> {
  if (count <= 0) return;
  const timestamp = nowIso();
  await store.set(COLLECTIONS.devices, safeId(serialNumber), {
    lastPunchAt: timestamp,
    punchCount: device.punchCount + count,
    updatedAt: timestamp,
  });
}

/* -------------------------------------------------------------------- raw logs */

/**
 * Stores a request exactly as it arrived, before anything tries to interpret it.
 *
 * This is the debugging surface for the whole integration. When the device sends something
 * the parser does not expect, the alternative to this collection is a silent gap in
 * attendance and no evidence of what happened.
 */
export async function writeRawLog(
  store: DocStore,
  config: IngestConfig,
  entry: {
    sn?: string;
    method?: string;
    path?: string;
    query?: string;
    headers?: Record<string, string>;
    body?: string;
    bodyBytes?: number;
    outcome?: string;
    error?: string;
    remoteAddress?: string;
  }
): Promise<void> {
  if (config.rawLogMode === 'off') return;

  const body = entry.body || '';
  const truncated = body.length > config.rawLogMaxBytes;
  const id = `${new Date().toISOString().replace(/[-:.]/g, '')}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  await store.set(COLLECTIONS.rawLogs, id, {
    sn: entry.sn || '',
    method: entry.method || '',
    path: entry.path || '',
    query: entry.query || '',
    headers: entry.headers || {},
    body: truncated ? body.slice(0, config.rawLogMaxBytes) : body,
    bodyTruncated: truncated,
    bodyBytes: entry.bodyBytes ?? 0,
    outcome: entry.outcome || 'received',
    error: entry.error || '',
    remoteAddress: entry.remoteAddress || '',
    receivedAt: nowIso(),
    // A Firestore TTL policy on this field deletes old logs for free — see the docs.
    expiresAt: new Date(
      Date.now() + config.rawLogRetentionDays * 24 * 60 * 60 * 1000
    ).toISOString(),
  });
}

/* ------------------------------------------------------------------- employees */

/**
 * Creates an `attendanceEmployees` doc for any PIN we have not seen.
 *
 * Doc ID is the PIN, which is exactly what the ADMS payload carries, so no translation
 * table is needed. New people land flagged "Needs setup" and contribute 0 to payroll until
 * an admin sets their pay basis — the behaviour the attendance module already has.
 */
export async function ensureEmployees(
  store: DocStore,
  pins: string[]
): Promise<{ created: number; names: Map<string, string> }> {
  const ids = [...new Set(pins.map(safeId))].filter(Boolean);
  if (ids.length === 0) return { created: 0, names: new Map() };

  const existing = await store.getMany(COLLECTIONS.employees, ids);
  const names = new Map<string, string>();
  const toCreate: { id: string; data: DocData }[] = [];
  const timestamp = nowIso();

  for (const id of ids) {
    const found = existing.get(id);
    if (found) {
      names.set(id, String(found.name || id));
      continue;
    }
    names.set(id, id);
    toCreate.push({
      id,
      data: {
        empCode: id,
        name: id,
        salaryMode: null,
        salaryAmount: 0,
        standardHoursPerDay: 8,
        active: true,
        source: 'device',
        firstSeenAt: timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    });
  }

  if (toCreate.length > 0) await store.setMany(COLLECTIONS.employees, toCreate);
  return { created: toCreate.length, names };
}

/**
 * Applies names from a USERINFO upload.
 *
 * ATTLOG carries only the PIN, so without this everyone shows up as a number until an admin
 * types their name in. Existing names are never overwritten — an admin's spelling beats
 * whatever was typed on the terminal keypad.
 */
export async function applyUserInfoNames(
  store: DocStore,
  entries: { pin: string; name: string }[]
): Promise<number> {
  const ids = entries.map((entry) => safeId(entry.pin)).filter(Boolean);
  if (ids.length === 0) return 0;

  const existing = await store.getMany(COLLECTIONS.employees, ids);
  const updates: { id: string; data: DocData }[] = [];
  const timestamp = nowIso();

  for (const entry of entries) {
    const id = safeId(entry.pin);
    if (!id || !entry.name) continue;

    const found = existing.get(id);
    // Only fill a blank or placeholder name; never overwrite a real one.
    if (found && found.name && found.name !== id) continue;

    updates.push({
      id,
      data: found
        ? { name: entry.name, updatedAt: timestamp }
        : {
            empCode: id,
            name: entry.name,
            salaryMode: null,
            salaryAmount: 0,
            standardHoursPerDay: 8,
            active: true,
            source: 'device',
            firstSeenAt: timestamp,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
    });
  }

  if (updates.length > 0) await store.setMany(COLLECTIONS.employees, updates);
  return updates.length;
}

/* --------------------------------------------------------------------- punches */

/**
 * The work day starts at 05:00, not midnight: a 01:10 punch-out closes the PREVIOUS day and
 * is stored there as '25:10'. Grouped by calendar date it became the next day's first punch
 * (a check-in) and broke both days. Same rule as src/utils/attendance/punchFolding.ts
 * (`toWorkDay`); this module must stay import-free, so change both together.
 */
const WORK_DAY_START_HOUR = 5;

export function toWorkDay(date: string, time: string): { date: string; time: string } {
  const hour = Number(time.slice(0, 2));
  if (Number.isNaN(hour) || hour >= WORK_DAY_START_HOUR) return { date, time };
  const [year, month, day] = date.split('-').map(Number);
  const previous = new Date(Date.UTC(year, month - 1, day - 1));
  const key = `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}-${String(previous.getUTCDate()).padStart(2, '0')}`;
  return { date: key, time: `${String(hour + 24).padStart(2, '0')}${time.slice(2)}` };
}

/**
 * Collapses punches into one record per employee per day — the shape the app's Records and
 * Payroll tabs read.
 *
 * check-in = earliest punch of the day, check-out = latest. Naive in/out pairing breaks on
 * the ordinary lunch-break pattern (in, out, in, out) by dropping the afternoon; first/last
 * is right for that and for a simple two-punch day alike.
 */
export async function foldIntoDayRecords(
  store: DocStore,
  rows: AttlogRow[],
  names: Map<string, string>
): Promise<number> {
  const byDay = new Map<string, { empCode: string; date: string; times: Set<string> }>();

  for (const row of rows) {
    const empCode = safeId(row.userPin);
    const { date, time } = toWorkDay(row.normalised.date, row.normalised.time);
    const id = `${empCode}_${date}`;
    const entry = byDay.get(id) || { empCode, date, times: new Set<string>() };
    entry.times.add(time);
    byDay.set(id, entry);
  }

  const existing = await store.getMany(COLLECTIONS.records, [...byDay.keys()]);
  const updates: { id: string; data: DocData }[] = [];
  const timestamp = nowIso();

  for (const [id, entry] of byDay) {
    const prior = existing.get(id);

    // Merge with punches already on record: this batch may be only part of the day, and
    // the device re-sends overlapping windows.
    const priorPunches = Array.isArray(prior?.punches) ? (prior!.punches as string[]) : [];
    const merged = [...new Set([...priorPunches, ...entry.times])].sort();

    const checkIn = merged[0];
    const checkOut = merged.length > 1 ? merged[merged.length - 1] : '';
    const hoursWorked = hoursBetween(checkIn, checkOut);
    const employeeName =
      names.get(entry.empCode) || String(prior?.employeeName || '') || entry.empCode;

    // An admin correction must never be silently reverted. Only the raw punch trail is
    // refreshed on a hand-edited record.
    if (prior?.manuallyEdited) {
      if (JSON.stringify(priorPunches) !== JSON.stringify(merged)) {
        updates.push({ id, data: { punches: merged, updatedAt: timestamp } });
      }
      continue;
    }

    /*
     * Nothing about this day changed.
     *
     * The punch array is part of that comparison, not an afterthought: pay is worked out
     * from the PERIODS inside the day, so a punch landing between the existing first and
     * last still changes the money even though neither end moves. A delayed batch carrying
     * a lunch punch — in 09:00 and out 18:00 already stored, 13:00 and 14:00 arriving
     * afterwards — leaves check-in, check-out and the span identical, and without this
     * check the lunch break would be dropped on the floor and paid for.
     */
    if (
      prior &&
      (prior.checkIn || '') === (checkIn || '') &&
      (prior.checkOut || '') === checkOut &&
      (prior.hoursWorked || 0) === hoursWorked &&
      prior.employeeName === employeeName &&
      JSON.stringify(priorPunches) === JSON.stringify(merged)
    ) {
      continue;
    }

    updates.push({
      id,
      data: {
        empCode: entry.empCode,
        employeeName,
        date: entry.date,
        checkIn: checkIn || '',
        checkOut,
        hoursWorked,
        status: checkOut ? 'present' : 'incomplete',
        punches: merged,
        source: 'device',
        manuallyEdited: false,
        createdAt: prior?.createdAt || timestamp,
        updatedAt: timestamp,
      },
    });
  }

  if (updates.length > 0) await store.setMany(COLLECTIONS.records, updates);
  return updates.length;
}

/**
 * Stores parsed ATTLOG rows and folds them into day records.
 *
 * Deduplication is the deterministic document ID `${sn}_${pin}_${YYYYMMDDHHmmss}`: the
 * device replays its whole batch after any failed handshake, and an already-present ID is
 * simply not written again. No unique index, no transaction, no read-modify-write race.
 */
export async function recordPunches(
  store: DocStore,
  config: IngestConfig,
  serialNumber: string,
  rows: AttlogRow[],
  { fold = true }: { fold?: boolean } = {}
): Promise<{ stored: number; duplicates: number; employeesCreated: number; daysWritten: number }> {
  if (rows.length === 0) {
    return { stored: 0, duplicates: 0, employeesCreated: 0, daysWritten: 0 };
  }

  const sn = safeId(serialNumber);
  const timestamp = nowIso();

  const candidates = rows.map((row) => ({
    id: `${sn}_${safeId(row.userPin)}_${row.normalised.compact}`,
    row,
  }));

  const existingPunches = await store.getMany(
    COLLECTIONS.punches,
    candidates.map((candidate) => candidate.id)
  );
  const fresh = candidates.filter((candidate) => !existingPunches.has(candidate.id));

  /**
   * A device awaiting approval still has its punches stored — they are evidence, and
   * discarding them would lose everything punched between plugging the device in and
   * approving it in the app. What it does not get is an employee record or a
   * payroll-visible day record; approving the device backfills those.
   */
  const { created: employeesCreated, names } = fold
    ? await ensureEmployees(store, rows.map((row) => row.userPin))
    : { created: 0, names: new Map<string, string>() };

  if (fresh.length > 0) {
    await store.setMany(
      COLLECTIONS.punches,
      fresh.map(({ id, row }) => ({
        id,
        data: {
          deviceSn: String(serialNumber),
          userPin: row.userPin,
          employeeName: names.get(safeId(row.userPin)) || row.userPin,
          // The exact bytes the device sent, kept verbatim so the evidence survives even if
          // the assumed timezone offset later turns out to be wrong.
          punchTimeRaw: row.timestampRaw,
          punchTimeLocal: row.normalised.local,
          punchDate: row.normalised.date,
          punchTimeUtc: toUtcIso(row.normalised, config.timezoneOffsetMinutes),
          punchState: row.punchState,
          punchStateLabel: punchStateLabel(row.punchState),
          verifyMode: row.verifyMode,
          workCode: row.workCode,
          source: 'adms',
          // True while the device was unapproved. Cleared when the punch is backfilled.
          parked: !fold,
          receivedAt: timestamp,
        },
      }))
    );
  }

  const daysWritten = fold ? await foldIntoDayRecords(store, rows, names) : 0;

  return {
    stored: fresh.length,
    duplicates: candidates.length - fresh.length,
    employeesCreated,
    daysWritten,
  };
}

/* -------------------------------------------------------------------- commands */

/**
 * The ADMS command channel.
 *
 * ATTLOG carries only a numeric PIN, never a name, so everyone would show up in the app as
 * a number forever. The protocol's answer is the command queue: the device polls
 * `/iclock/getrequest`, and anything we return there it executes and reports back on
 * `/iclock/devicecmd`. Asking it for `DATA QUERY USERINFO` makes it upload the names it
 * already holds — no LAN access, no second connection, over the same link the punches use.
 *
 * The whole queue for a device lives in ONE document (`deviceCommands/{sn}`) rather than a
 * document per command. That keeps the poll to a single read — and the device polls every
 * ~16 seconds forever, so a listing query here would be the most expensive thing in the
 * system by a wide margin.
 */
interface QueuedCommand {
  id: string;
  command: string;
  queuedAt: string;
}

/**
 * How often the server re-sends the clock, in milliseconds.
 *
 * The terminal's real-time clock drifts by a few seconds a day and loses the time entirely
 * whenever it is unplugged long enough to flatten its coin cell. One hour is often enough
 * that nobody ever sees a wrong time, and rare enough that it costs a few extra commands
 * a day. (Was 6 hours, reduced to 1 hour because the `Date` header compensation can be
 * overridden by Cloudflare's edge, making this command the primary clock correction.)
 */
export const CLOCK_SYNC_INTERVAL_MS = 1 * 60 * 60 * 1000;

/**
 * ZKTeco's date-time encoding.
 *
 * The terminal does not accept an ISO string or a Unix timestamp. `SET OPTION DateTime=`
 * wants a single integer in ZKTeco's own scheme, where every month is treated as 31 days
 * long — so the value is not seconds since an epoch and cannot be produced by date maths.
 * The formula is fixed by the firmware; do not "correct" the 31.
 */
export function encodeDeviceTime(local: Date): number {
  const days =
    (local.getUTCFullYear() - 2000) * 12 * 31 +
    local.getUTCMonth() * 31 +
    (local.getUTCDate() - 1);

  return (
    days * 24 * 60 * 60 +
    local.getUTCHours() * 60 * 60 +
    local.getUTCMinutes() * 60 +
    local.getUTCSeconds()
  );
}

/**
 * The command that sets the terminal's clock to the shop's wall-clock time.
 *
 * `now` is a real instant; the shop's local time is that instant shifted by the configured
 * offset. The shifted Date is then read with its **UTC** getters, which is what makes the
 * arithmetic independent of whatever timezone the server happens to run in — Vercel is UTC,
 * a laptop in Kakinada is not, and both must produce the same answer.
 *
 * 🔴 When the device's internal timezone differs from the shop's, `SET OPTION DateTime`
 * is interpreted by the device as "set my wall clock to this value" — but some firmware
 * versions then re-derive the display time from the `Date` header on the very next poll.
 * In that case the `Date` header shift (see `deviceDateHeader`) is what keeps the time
 * right between command pushes. This command serves as a backstop.
 */
export function buildClockSyncCommand(now: Date, config: IngestConfig): string {
  const local = new Date(now.getTime() + config.timezoneOffsetMinutes * 60 * 1000);
  return `SET OPTION DateTime=${encodeDeviceTime(local)}`;
}

/** Reads and clears the queue, returning the ADMS-formatted command lines. */
export async function takePendingCommands(
  store: DocStore,
  serialNumber: string
): Promise<string[]> {
  const id = safeId(serialNumber);
  const doc = await store.get(COLLECTIONS.commands, id);
  const pending = Array.isArray(doc?.pending) ? (doc!.pending as QueuedCommand[]) : [];
  if (pending.length === 0) return [];

  const timestamp = nowIso();

  // Moved to `sent` in the same write that empties `pending`, so a command cannot be
  // delivered twice if the device re-polls before it has finished executing.
  await store.set(COLLECTIONS.commands, id, {
    pending: [],
    sent: [
      ...pending.map((command) => ({ ...command, sentAt: timestamp })),
      ...(Array.isArray(doc?.sent) ? (doc!.sent as unknown[]).slice(0, 40) : []),
    ].slice(0, 50),
    updatedAt: timestamp,
  });

  return pending.map((command) => `C:${command.id}:${command.command}`);
}

/** Records the device's reply to a command, for the UI to show. */
export async function recordCommandResult(
  store: DocStore,
  serialNumber: string,
  body: string
): Promise<string> {
  // Body looks like `ID=3&Return=0&CMD=DATA`. Return=0 means success.
  const fields: Record<string, string> = {};
  for (const pair of String(body || '').split('&')) {
    const [key, value = ''] = pair.split('=');
    if (key) fields[key.trim()] = value.trim();
  }

  const id = safeId(serialNumber);
  const doc = await store.get(COLLECTIONS.commands, id);
  const sent = Array.isArray(doc?.sent) ? (doc!.sent as Record<string, unknown>[]) : [];

  await store.set(COLLECTIONS.commands, id, {
    sent: sent.map((entry) =>
      entry.id === fields.ID
        ? { ...entry, result: fields.Return ?? '', completedAt: nowIso() }
        : entry
    ),
    lastResult: `ID=${fields.ID ?? '?'} Return=${fields.Return ?? '?'}`,
    updatedAt: nowIso(),
  });

  return fields.ID ? `command ${fields.ID} returned ${fields.Return}` : 'command ack';
}

/* ------------------------------------------------------------- request handler */

/** The one response the device accepts after data. Anything else starts a retry loop. */
const OK: DeviceResponse = { status: 200, body: 'OK', log: '' };
const ok = (log: string): DeviceResponse => ({ ...OK, log });

/**
 * Handles one device request end to end.
 *
 * Framework-agnostic so the Vercel function, the Vite dev server and the simulator all run
 * exactly the same code path.
 */
export async function handleDeviceRequest(
  request: DeviceRequest,
  store: DocStore,
  config: IngestConfig
): Promise<DeviceResponse> {
  /*
   * The device's learned clock shift is discovered part-way through, but it has to reach
   * the reply whichever branch returns: every reply carries a `Date` header and the
   * terminal re-derives its clock from all of them, not just the ones carrying punches.
   * Collected here rather than threaded through a dozen return statements.
   */
  const clock: { shiftMinutes?: number } = {};
  const response = await routeDeviceRequest(request, store, config, clock);
  return clock.shiftMinutes === undefined
    ? response
    : { ...response, clockShiftMinutes: clock.shiftMinutes };
}

async function routeDeviceRequest(
  request: DeviceRequest,
  store: DocStore,
  config: IngestConfig,
  clock: { shiftMinutes?: number }
): Promise<DeviceResponse> {
  const { method, path, query, body } = request;
  const serialNumber = query.SN || query.sn || '';
  const table = (query.table || '').toUpperCase();

  /**
   * Log the raw request BEFORE parsing anything.
   *
   * Guarded so a logging failure can never stop a punch being stored, and never stops the
   * device getting its OK. Command polls are excluded by default: they arrive every ~30s
   * and carry nothing.
   */
  // Everything except the command poll, which arrives every ~30s and carries nothing.
  // Registration and config exchanges are exactly what you need when a device will not
  // connect, so they must not be filtered out.
  const shouldLog = config.rawLogMode === 'all' || !path.endsWith('/getrequest');
  if (shouldLog) {
    try {
      await writeRawLog(store, config, {
        sn: serialNumber,
        method,
        path,
        query: new URLSearchParams(query).toString(),
        headers: request.headers,
        body,
        bodyBytes: request.bodyBytes,
        remoteAddress: request.remoteAddress,
      });
    } catch {
      // Already have the punch in hand; a missing log entry must not cost us the punch.
    }
  }

  /**
   * Optional serial-number allowlist. Answered OK on purpose: a rejected device retries in
   * a loop, and a stranger being quietly ignored beats one hammering the endpoint.
   */
  if (
    config.deviceSerials.length > 0 &&
    serialNumber &&
    !config.deviceSerials.includes(serialNumber)
  ) {
    return ok(`Ignored unlisted serial "${serialNumber}"`);
  }

  if (!serialNumber) {
    // Nothing can be attributed without a serial, but the raw log has the evidence and a
    // device stuck retrying is worse than a logged anomaly.
    return ok(`${method} ${path} with no SN`);
  }

  let device: DeviceState;
  try {
    device = await touchDevice(store, config, serialNumber, {
      ip: request.remoteAddress,
      firmware: request.headers['user-agent'] || '',
      options: query.options || '',
    });
  } catch (error) {
    return ok(`Could not record device ${serialNumber}: ${(error as Error).message}`);
  }

  clock.shiftMinutes = device.clockShiftMinutes;

  const approved = device.status === 'approved';
  const blocked = device.status === 'blocked';

  try {
    /* ------------------------------------------------ PushSDK 2.x registration */
    if (path.endsWith('/registry')) {
      return {
        status: 200,
        body: buildRegistryResponse(serialNumber),
        log: `PushSDK registry from ${serialNumber} (${device.status})`,
      };
    }

    if (path.endsWith('/push')) {
      return {
        status: 200,
        body: buildPushConfigResponse(serialNumber, config),
        log: `PushSDK config request from ${serialNumber} (${device.status})`,
      };
    }

    /* -------------------------------------------------- registration handshake */
    if (path.endsWith('/cdata') && method === 'GET') {
      return {
        status: 200,
        body: buildHandshakeResponse(serialNumber, config),
        log:
          `Handshake from ${serialNumber} (${device.status})` +
          (device.isNew ? ' — NEW DEVICE, approve it on the Attendance page' : ''),
      };
    }

    /* ------------------------------------------------------------ data upload */
    if (path.endsWith('/cdata')) {
      if (blocked) return ok(`Ignored ${table || 'data'} from blocked device ${serialNumber}`);

      if (table === 'ATTLOG') {
        // Correct a terminal whose clock cannot be fixed, before anything is stored.
        const { rows, skipped } = parseAttlog(body, device.clockOffsetMinutes || 0);
        const result = await recordPunches(store, config, serialNumber, rows, { fold: approved });
        if (approved) await markDevicePunches(store, serialNumber, device, result.stored);

        // The punches double as a clock check — see noticeClockDrift.
        let drift: number | null = null;
        if (approved && rows.length > 0) {
          try {
            drift = await noticeClockDrift(
              store,
              config,
              serialNumber,
              rows.map((row) => row.normalised.local)
            );
          } catch {
            // A clock check must never cost us a punch we already hold.
          }
        }

        return ok(
          `${serialNumber}: ${rows.length} punch(es) in — ${result.stored} new, ` +
            `${result.duplicates} already seen, ${result.daysWritten} day record(s) updated` +
            (skipped.length ? `, ${skipped.length} malformed row(s) skipped` : '') +
            (drift !== null && Math.abs(drift) > CLOCK_DRIFT_TOLERANCE_MINUTES
              ? `, device clock is ${drift} min out — resync queued`
              : '') +
            (approved ? '' : ' [device not approved, punches parked]')
        );
      }

      if (table === 'USERINFO') {
        const entries = parseUserInfo(body);
        const updated = approved ? await applyUserInfoNames(store, entries) : 0;
        return ok(`${serialNumber}: USERINFO for ${entries.length} user(s), ${updated} name(s) applied`);
      }

      // OPERLOG and the rest are acknowledged and left in the raw log. We only want the
      // punch event; door events and fingerprint templates are not our business.
      return ok(`${serialNumber}: ${table || 'untyped'} upload acknowledged`);
    }

    /* ---------------------------------------------------------- command queue */
    if (path.endsWith('/devicecmd')) {
      const note = blocked ? 'ignored (blocked)' : await recordCommandResult(store, serialNumber, body);
      return ok(`${serialNumber}: ${note}`);
    }

    if (path.endsWith('/getrequest')) {
      // Only approved devices are ever driven — a queued command to an unapproved
      // terminal would be us acting on a device we have not yet vouched for.
      const commands = approved ? await takePendingCommands(store, serialNumber) : [];

      /**
       * Keep the terminal's clock right, from here.
       *
       * The K40's own clock drifts and resets, and setting it by hand on the keypad does
       * not stick — which is exactly what it looks like from the shop floor: you fix the
       * time, and a while later it is wrong again. A punch is only ever as good as the
       * clock that stamped it, so the server (which knows the real time) pushes it rather
       * than trusting the device to keep it. Sent on the command poll because that is the
       * one request the device makes constantly whether or not anyone is punching.
       */
      if (approved) {
        const lastSync = Date.parse(String(device.lastClockSyncAt || '')) || 0;
        if (Date.now() - lastSync >= CLOCK_SYNC_INTERVAL_MS) {
          commands.push(`C:clock${Date.now().toString().slice(-8)}:${buildClockSyncCommand(new Date(), config)}`);
          await store.set(COLLECTIONS.devices, safeId(serialNumber), {
            lastClockSyncAt: nowIso(),
            updatedAt: nowIso(),
          });
        }
      }
      if (commands.length > 0) {
        return {
          status: 200,
          body: commands.join('\n') + '\n',
          log: `${serialNumber}: sent ${commands.length} command(s)`,
        };
      }
      // An empty queue must still be a well-formed OK or the device retries in a loop.
      return ok('');
    }

    return ok(`${serialNumber}: ${path}`);
  } catch (error) {
    const message = (error as Error).message || String(error);

    try {
      await writeRawLog(store, config, {
        sn: serialNumber,
        method,
        path,
        query: new URLSearchParams(query).toString(),
        headers: request.headers,
        body,
        bodyBytes: request.bodyBytes,
        outcome: 'error',
        error: message,
        remoteAddress: request.remoteAddress,
      });
    } catch {
      // Already failing; nothing useful left to do.
    }

    /**
     * Answer OK even though we failed.
     *
     * Counter-intuitive but correct: the body is already in deviceRawLogs so nothing is
     * lost, whereas a non-OK reply puts the device into a retry loop that hammers this
     * endpoint and stalls every later punch behind the failed batch.
     */
    return ok(`ERROR handling ${method} ${path} for ${serialNumber}: ${message}`);
  }
}

/* ---------------------------------------------------------------- memory store */

/**
 * In-memory DocStore with the same semantics as the Firestore one.
 * Lets the simulator exercise every path with no Firebase project and no mocking framework.
 */
export function createMemoryStore(): DocStore & {
  dump(collection: string): DocData[];
} {
  const collections = new Map<string, Map<string, DocData>>();

  const collectionOf = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const clone = <T,>(value: T): T =>
    value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);

  return {
    async get(collection, id) {
      return clone(collectionOf(collection).get(id)) ?? null;
    },
    async getMany(collection, ids) {
      const store = collectionOf(collection);
      const found = new Map<string, DocData>();
      for (const id of new Set(ids)) {
        if (store.has(id)) found.set(id, clone(store.get(id)!));
      }
      return found;
    },
    async setMany(collection, entries) {
      const store = collectionOf(collection);
      for (const entry of entries) {
        // Mirror Firestore's merge: undefined values leave the field alone.
        const merged: DocData = { ...(store.get(entry.id) || {}) };
        for (const [key, value] of Object.entries(entry.data)) {
          if (value !== undefined) merged[key] = value;
        }
        store.set(entry.id, clone(merged));
      }
      return entries.length;
    },
    async set(collection, id, data) {
      await this.setMany(collection, [{ id, data }]);
    },
    dump(collection) {
      return [...collectionOf(collection).entries()].map(([id, data]) => ({ id, ...data }));
    },
  };
}
