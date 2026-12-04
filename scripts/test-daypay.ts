/**
 * Day-by-day pay tests — the owner's rules of 2026-10-16, checked on the shop's own punches.
 *
 *   npm run test:salary
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function loadModule() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daypay-test-'));
  for (const name of ['dayPay.ts', 'punchSessions.ts', 'types.ts']) {
    const source = fs.readFileSync(path.join('src', 'utils', 'attendance', name), 'utf8');
    fs.writeFileSync(path.join(dir, name), source.replace(/from '\.\/([A-Za-z0-9_]+)'/g, "from './$1.ts'"));
  }
  return import(pathToFileURL(path.join(dir, 'dayPay.ts')).href);
}

const m = await loadModule();
const { computeDay, computePeriod, formatHM, parseHM, workingDaysInMonth } = m;

let passed = 0;
const failures: string[] = [];
function check(label: string, condition: boolean, detail = '') {
  if (condition) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    failures.push(label);
    console.log(`  \x1b[31m✗ ${label}\x1b[0m ${detail}`);
  }
}
const near = (a: number, b: number, tolerance = 0.01) => Math.abs(a - b) <= tolerance;

const TODAY = '2026-10-16';
const SETTINGS = {
  officeStartTime: '10:00',
  officeEndTime: '20:00',
  standardHoursPerDay: 8, // production still says 8; each employee's own 9/10 must win
  breakMinutes: 60,
  minPunchGapMinutes: 5,
  minBreakMinutes: 20,
  weeklyOffDays: [0],
  holidays: [] as { date: string; name: string }[],
  holidayFullDayMinutes: 360,
  extraMinMinutes: 15,
};

const daily = (code: string, rate = 1000, hours = 9, extra: Record<string, unknown> = {}) => ({
  id: code, empCode: code, name: `emp${code}`, salaryMode: 'daily', salaryAmount: rate,
  standardHoursPerDay: hours, active: true, source: 'device', ...extra,
});
const monthly = (code: string, rate = 12000, hours = 10, extra: Record<string, unknown> = {}) => ({
  ...daily(code, rate, hours, extra), salaryMode: 'monthly',
});
const rec = (code: string, date: string, punches: string[], extra: Record<string, unknown> = {}) => ({
  id: `${code}_${date}`, empCode: code, employeeName: code, date, punches,
  checkIn: punches[0], checkOut: punches.length > 1 ? punches[punches.length - 1] : '',
  hoursWorked: 0, status: punches.length > 1 ? 'present' : 'incomplete', source: 'device', ...extra,
});
const day = (emp: unknown, r: unknown, date: string, settings = SETTINGS) =>
  computeDay(emp, r, date, settings, TODAY);

console.log('\nFormatting');
check('608 minutes reads 10:08', formatHM(608) === '10:08');
check('63 minutes reads 1:03', formatHM(63) === '1:03');
check('"9:30" is 570 minutes', parseHM('9:30') === 570);
check('"9" is 540 minutes', parseHM('9') === 540);
check('"9:75" is rejected', Number.isNaN(parseHM('9:75')));
const { parseClock } = m;
check('times typed as people type them', ['21:10', '2110', '9:10 pm', '9.10PM', '9:10p'].every((t) => parseClock(t) === '21:10'));
check('"10:30 am" and "10:30" are morning', parseClock('10:30 am') === '10:30' && parseClock('10:30') === '10:30');
check('"9 pm" is 21:00, "12 am" is 00:00, "9" alone is 09:00', parseClock('9 pm') === '21:00' && parseClock('12 am') === '00:00' && parseClock('9') === '09:00');
check('"7:30" without am/pm is evening (19:30)', parseClock('7:30') === '19:30');
check('nonsense is rejected', parseClock('25:00') === '' && parseClock('abc') === '' && parseClock('13 pm') === '');

console.log('\nSrinu — two punches a day, no lunch punch');
const srinu = daily('9');
const s9 = day(srinu, rec('9', '2026-10-09', ['11:03', '22:06']), '2026-10-09');
check('9 Oct: in shop 11:03', formatHM(s9.inShopMinutes) === '11:03', formatHM(s9.inShopMinutes));
check('9 Oct: 1:00 lunch taken off, shown as not punched', s9.lunchMinutes === 60 && s9.lunchSource === 'not-punched');
check('9 Oct: worked 10:03', formatHM(s9.workedMinutes) === '10:03');
check('9 Oct: agreed is his own 9:00, not the shop 8:00', s9.agreedMinutes === 540);
check('9 Oct: extra 1:03', s9.extraMinutes === 63);
check('9 Oct: day ₹1,000 + extra ₹116.67', s9.basePay === 1000 && near(s9.extraPay, 116.67), `${s9.basePay} ${s9.extraPay}`);
const s15 = day(srinu, rec('9', '2026-10-15', ['11:04', '21:12']), '2026-10-15');
check('15 Oct (the screenshot): worked 9:08, 8 min extra is under 15 so not paid', s15.workedMinutes === 548 && s15.extraMinutes === 0 && s15.rawExtraMinutes === 8);
check('15 Oct: pays exactly ₹1,000', s15.total === 1000);
const noLunch = daily('9', 1000, 9, { lunchIfNotPunchedMinutes: 0 });
const s15b = day(noLunch, rec('9', '2026-10-15', ['11:04', '21:12']), '2026-10-15');
check('per-person lunch 0: worked 10:08, extra 1:08 paid', s15b.workedMinutes === 608 && s15b.extraMinutes === 68);

console.log('\nShort day is cut by the minute');
const short = day(daily('3'), rec('3', '2026-10-09', ['09:36', '13:25', '15:00']), '2026-10-09');
check('samsheer 9 Oct: odd punches read 09:36 → 15:00 and flagged', short.checkIn === '09:36' && short.checkOut === '15:00' && short.flags.length === 1);
check('worked 4:24, short 4:36', short.workedMinutes === 264 && short.shortMinutes === 276);
check('pays ₹488.89', near(short.total, 488.89), String(short.total));

console.log('\nLunch actually punched');
const lunch = day(daily('2'), rec('2', '2026-10-05', ['10:05', '14:02', '14:59', '22:12']), '2026-10-05');
check('sahail 5 Oct: lunch 14:02 → 14:59 = 0:57', lunch.lunchMinutes === 57 && lunch.lunchFrom === '14:02' && lunch.lunchTo === '14:59');
check('worked 11:10, extra 2:10', lunch.workedMinutes === 670 && lunch.extraMinutes === 130);

console.log('\nSunday / holiday');
const sunday = day(daily('2'), rec('2', '2026-10-11', ['10:02', '14:04', '15:00', '15:04']), '2026-10-11');
check('11 Oct is a weekly off', sunday.calendar === 'weekly-off');
// 15:00 and 15:04 are one press (under the 5-min repeat window), so the day is one stretch.
check('worked 4:02 of a 6:00 holiday day', sunday.workedMinutes === 242 && sunday.agreedMinutes === 360, formatHM(sunday.workedMinutes));
check('holiday pay ₹672.22, nothing as extra', near(sunday.holidayPay, 672.22) && sunday.extraPay === 0 && sunday.basePay === 0);
const longSunday = day(daily('2'), rec('2', '2026-10-11', ['10:00', '17:30']), '2026-10-11');
check('6:30 on a Sunday = one full day, not more', longSunday.holidayPay === 1000);
const festival = { ...SETTINGS, holidays: [{ date: '2026-10-22', name: 'Festival' }] };
const fest = day(daily('2'), rec('2', '2026-10-22', ['10:00', '13:00']), '2026-10-22', festival);
check('declared festival is a holiday with its name', fest.calendar === 'holiday' && fest.holidayName === 'Festival');
check('3:00 on a festival = half a day', near(fest.holidayPay, 500));

const oddFull = day(daily('2'), rec('2', '2026-10-08', ['08:57', '14:06', '22:16']), '2026-10-08');
check('odd punches on a clearly full day: not a flag, only a quiet hint', oddFull.flags.length === 0 && !!oddFull.hint && oddFull.workedMinutes === 739);

console.log('\nMissing check-out');
const open = day(srinu, rec('9', '2026-10-06', ['11:01']), '2026-10-06');
check('past single punch: ₹0, status no-checkout, flagged', open.total === 0 && open.status === 'no-checkout' && open.flags.length === 1);
const today = day(daily('2'), rec('2', TODAY, ['10:00', '14:04', '15:28']), TODAY);
check('today, back from lunch: still at work, not flagged', today.status === 'no-checkout' && today.flags.length === 0);

console.log('\nMonthly salary');
check('October 2026 has 27 working days', workingDaysInMonth('2026-10-01', SETTINGS) === 27);
check('a festival takes it to 26', workingDaysInMonth('2026-10-01', festival) === 26);
const bhavani = monthly('5', 12000, 10, { lunchIfNotPunchedMinutes: 0 });
const fullMonth: unknown[] = [];
for (let d = 1; d <= 31; d++) {
  const date = `2026-10-${String(d).padStart(2, '0')}`;
  if (new Date(2026, 9, d).getDay() !== 0) fullMonth.push(rec('5', date, ['10:00', '20:00']));
}
const month = computePeriod(bhavani, fullMonth, '2026-10-01', '2026-10-31', SETTINGS, '2026-11-01');
check('every working day in full = exactly ₹12,000', near(month.totals.total, 12000), String(month.totals.total));
check('Sundays are "in salary", not deducted', month.days.filter((x: { inSalary: boolean }) => x.inSalary).length === 4);
const workedSunday = computePeriod(bhavani, [...fullMonth, rec('5', '2026-10-11', ['10:00', '16:00'])], '2026-10-01', '2026-10-31', SETTINGS, '2026-11-01');
check('working a Sunday adds one day value on top (₹12,000 ÷ 31 = ₹387.10)', near(workedSunday.totals.total - 12000, 387.10), String(workedSunday.totals.total));
const absent = computePeriod(bhavani, fullMonth.slice(1), '2026-10-01', '2026-10-31', SETTINGS, '2026-11-01');
check('a missed working day costs one day value', near(12000 - absent.totals.total, 387.10) && absent.totals.absentDays === 1);

console.log('\nAdmin overrides win');
const base = rec('3', '2026-10-09', ['09:36', '13:25', '15:00']);
check('pay full day', day(daily('3'), { ...base, dayOverride: { payFullDay: true } }, '2026-10-09').total === 1000);
check('₹ amount', day(daily('3'), { ...base, dayOverride: { amount: 750 } }, '2026-10-09').total === 750);
check('leave pays nothing', day(daily('3'), { ...base, dayOverride: { kind: 'leave' } }, '2026-10-09').total === 0);
const fixedTimes = day(srinu, { ...rec('9', '2026-10-06', ['11:01']), dayOverride: { checkOut: '21:01', checkIn: '11:01' } }, '2026-10-06');
check('entering the missing check-out pays the day', fixedTimes.status === 'worked' && fixedTimes.workedMinutes === 540 && fixedTimes.total === 1000);
const lunchFix = day(srinu, { ...rec('9', '2026-10-09', ['11:03', '22:06']), dayOverride: { lunchMinutes: 30 } }, '2026-10-09');
check('lunch set to 0:30 → worked 10:33', lunchFix.workedMinutes === 633 && lunchFix.lunchSource === 'admin');
const workedFix = day(srinu, { ...rec('9', '2026-10-09', ['11:03', '22:06']), dayOverride: { workedMinutes: 540 } }, '2026-10-09');
check('worked set to 9:00 → no extra', workedFix.extraMinutes === 0 && workedFix.total === 1000);
const noExtra = day(srinu, { ...rec('9', '2026-10-09', ['11:03', '22:06']), dayOverride: { noExtra: true } }, '2026-10-09');
check('"don\'t pay extra" keeps the hours visible but ₹0', noExtra.rawExtraMinutes === 63 && noExtra.extraPay === 0);
const asWork = day(daily('2'), { ...rec('2', '2026-10-11', ['10:00', '20:00']), dayOverride: { kind: 'work' } }, '2026-10-11');
check('Sunday marked a normal working day pays as one', asWork.calendar === 'work' && asWork.basePay === 1000);
check('edited days say so', asWork.edited === true && s9.edited === false);
const legacy = day(srinu, { ...rec('9', '2026-10-09', ['11:03', '22:06']), overrideHours: 9 }, '2026-10-09');
check('old "paid hours" override still respected', legacy.workedMinutes === 540);

const onlyOut = day(srinu, { ...rec('9', '2026-10-06', ['11:01']), dayOverride: { checkOut: '21:01' } }, '2026-10-06');
check('typing only "Left 21:01" keeps the machine arrival 11:01', onlyOut.checkIn === '11:01' && onlyOut.workedMinutes === 540 && onlyOut.flags.length === 0);
const typo = day(srinu, { ...rec('9', '2026-10-06', ['11:01']), dayOverride: { checkOut: '09:10' } }, '2026-10-06');
check('"Left 09:10" after arriving 11:01 is a typo: ₹0 and flagged, never 21 hours', typo.total === 0 && typo.workedMinutes === 0 && typo.flags.some((f: string) => f.includes('24-hour')));
const outKeepsLunch = day(daily('2'), { ...rec('2', '2026-10-05', ['10:05', '14:02', '14:59', '22:12']), dayOverride: { checkOut: '20:00' } }, '2026-10-05');
check('changing the leave time keeps the punched lunch 0:57', outKeepsLunch.lunchMinutes === 57 && outKeepsLunch.workedMinutes === 538);

const marked = computePeriod(bhavani, [...fullMonth.filter((r: { date: string }) => r.date !== '2026-10-15'), { ...rec('5', '2026-10-15', []), dayOverride: { kind: 'holiday' } }], '2026-10-01', '2026-10-31', SETTINGS, '2026-11-01');
check('monthly: a working day marked holiday still totals ₹12,000', near(marked.totals.total, 12000), String(marked.totals.total));
check('a stored 07:30 reads back as 07:30, not 19:30', parseClock('07:30') === '07:30');
check('lunch "45" is 45 minutes, "1.30" is 1:30, "1.5" is 1:30', parseHM('45') === 45 && parseHM('1.30') === 90 && parseHM('1.5') === 90);

console.log('\nExtra rate per person');
const rateFix = day(daily('9', 1000, 9, { extraRatePerHour: 150 }), rec('9', '2026-10-09', ['11:03', '22:06']), '2026-10-09');
check('₹150/h extra for 1:03 = ₹157.50', near(rateFix.extraPay, 157.5));

console.log('\nsahail, week 5–11 Oct (real punches) — what the owner was told to pay');
const sahailWeek = [
  rec('2', '2026-10-05', ['10:05', '14:02', '14:59', '22:12']),
  rec('2', '2026-10-06', ['10:00', '14:02', '15:03', '21:54']),
  rec('2', '2026-10-07', ['09:53', '14:02', '15:08', '22:42']),
  rec('2', '2026-10-08', ['08:57', '14:06', '22:16']),
  rec('2', '2026-10-09', ['09:38', '14:02', '15:02', '22:07']),
  rec('2', '2026-10-10', ['09:57', '14:04', '14:59', '21:13']),
  rec('2', '2026-10-11', ['10:02', '14:04', '15:00', '15:04']),
];
const week = computePeriod(daily('2'), sahailWeek, '2026-10-05', '2026-10-11', SETTINGS, TODAY);
if (process.env.SHOW) for (const d of week.days) console.log(d.date, d.checkIn, d.checkOut, formatHM(d.inShopMinutes), d.lunchMinutes, d.lunchSource, formatHM(d.workedMinutes), d.extraMinutes, Math.round(d.total));
check('6 days + 1 Sunday', week.totals.daysWorked === 6 && week.totals.holidaysWorked === 1);
check('extra 13:55', formatHM(week.totals.extraMinutes) === '13:55', formatHM(week.totals.extraMinutes));
// The hand sheet read Sunday's lunch as punched (₹683); the engine treats the 15:00/15:04
// repeat as unclear, assumes a 1:00 lunch and flags it (₹672). So ₹12 less, and flagged.
check('total ₹8,218', Math.abs(week.totals.total - 8218) <= 1, String(week.totals.total));
check('Sunday flagged for the admin to check', week.days[6].flags.length === 1);

console.log('\nClient call 4 Dec: salary ÷ days in month, lunch in the hours, extra only when approved');
{
  // Nalini: ₹12,000/month, 10:00–20:30 with a 30-min lunch, agreed 10.5 h including lunch.
  const nalini = monthly('7', 12000, 10.5, { lunchIsPaid: true, extraNeedsApproval: true });
  const day = computeDay(nalini, rec('7', '2026-11-03', ['10:00', '14:00', '14:30', '20:30']), '2026-11-03', SETTINGS, '2026-12-01');
  check('day value = ₹12,000 ÷ 30 = ₹400', near(day.total, 400), String(day.total));
  check('lunch counts as work time: 10:30 worked, nothing short', day.workedMinutes === 630 && day.shortMinutes === 0, `${day.workedMinutes} ${day.shortMinutes}`);
  const late = computeDay(nalini, rec('7', '2026-11-04', ['10:00', '14:00', '14:30', '21:30']), '2026-11-04', SETTINGS, '2026-12-01');
  check('an hour extra waits for approval: still ₹400', near(late.total, 400) && late.extraAwaitingApproval === true, String(late.total));
  const approved = computeDay(nalini, rec('7', '2026-11-04', ['10:00', '14:00', '14:30', '21:30'], { dayOverride: { approveExtra: true } }), '2026-11-04', SETTINGS, '2026-12-01');
  check('approved: the hour is paid on top', approved.total > 400 && !approved.extraAwaitingApproval, String(approved.total));
  const full: unknown[] = [];
  for (let d = 1; d <= 30; d++) {
    const date = `2026-11-${String(d).padStart(2, '0')}`;
    if (new Date(2026, 10, d).getDay() !== 0) full.push(rec('7', date, ['10:00', '14:00', '14:30', '20:30']));
  }
  const nov = computePeriod(nalini, full, '2026-11-01', '2026-11-30', SETTINGS, '2026-12-01');
  check('full November = exactly ₹12,000 (Sundays paid in salary)', near(nov.totals.total, 12000), String(nov.totals.total));
  const none = computePeriod(nalini, [], '2026-11-01', '2026-11-30', SETTINGS, '2026-12-01');
  check('no records = ₹0 (Sundays are not paid to someone not working)', none.totals.total === 0, String(none.totals.total));
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
