/**
 * Night-shift tests: a shift that runs past midnight is ONE work day.
 *
 * The bug (owner, 2026-11-15): someone works from the morning until 01:00, and the 01:00
 * punch-out was counted as the NEXT day's first punch (a check-in). The work day now starts
 * at 05:00, so that punch closes the night before and is stored as '25:00'.
 *
 *   npm run test:salary
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-test-'));
  for (const name of ['dayPay.ts', 'punchSessions.ts', 'punchFolding.ts', 'types.ts']) {
    const source = fs.readFileSync(path.join('src', 'utils', 'attendance', name), 'utf8');
    fs.writeFileSync(path.join(dir, name), source.replace(/from '\.\/([A-Za-z0-9_]+)'/g, "from './$1.ts'"));
  }
  return Promise.all([
    import(pathToFileURL(path.join(dir, 'punchFolding.ts')).href),
    import(pathToFileURL(path.join(dir, 'dayPay.ts')).href),
    import(pathToFileURL(path.resolve('api', '_deviceIngest.ts')).href),
  ]);
}

const [fold, pay, ingest] = await loadModules();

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
const show = (value: unknown) => JSON.stringify(value);

console.log('\nWork day of a punch');
check('01:10 on the 15th belongs to the 14th as 25:10',
  show(fold.toWorkDay('2026-11-15', '01:10')) === show({ date: '2026-11-14', time: '25:10' }));
check('00:05 on 1 Nov belongs to 31 Oct',
  show(fold.toWorkDay('2026-11-01', '00:05')) === show({ date: '2026-10-31', time: '24:05' }));
check('05:00 stays on its own day', show(fold.toWorkDay('2026-11-15', '05:00')) === show({ date: '2026-11-15', time: '05:00' }));
check('09:30 stays on its own day', show(fold.toWorkDay('2026-11-15', '09:30')) === show({ date: '2026-11-15', time: '09:30' }));
check('server rule agrees (01:10, month edge)',
  show(ingest.toWorkDay('2026-11-01', '01:10')) === show(fold.toWorkDay('2026-11-01', '01:10')));
check('server rule agrees (1 Jan)', show(ingest.toWorkDay('2026-01-01', '00:30')) === show({ date: '2025-12-31', time: '24:30' }));
check('shown as "01:10 (next day)"', fold.showClock('25:10') === '01:10 (next day)', fold.showClock('25:10'));
check('a normal time is shown as it is', fold.showClock('21:10') === '21:10');

console.log('\nFolding the device punches');
const punch = (time: string, code = '7') => ({
  id: `${code}-${time}`, empCode: code, empName: 'Srinu', punchTime: time, punchState: '0', terminal: 'T1',
});
const records = fold.foldPunchesIntoRecords(
  [punch('2026-11-14 09:00:00'), punch('2026-11-14 14:00:00'), punch('2026-11-14 14:45:00'),
    punch('2026-11-15 01:00:00'), punch('2026-11-15 10:00:00'), punch('2026-11-15 20:00:00')],
  new Map([['7', 'Srinu']])
);
const day14 = records.find((r: { date: string }) => r.date === '2026-11-14');
const day15 = records.find((r: { date: string }) => r.date === '2026-11-15');
check('14th ends at 25:00 (1 am)', day14?.checkOut === '25:00', show(day14));
check('14th holds all four punches', show(day14?.punches) === show(['09:00', '14:00', '14:45', '25:00']));
check('14th is 16 h in the shop', day14?.hoursWorked === 16, String(day14?.hoursWorked));
check('15th starts at 10:00, not 01:00', day15?.checkIn === '10:00' && day15?.checkOut === '20:00', show(day15));

console.log('\nOld records saved on the wrong day are put right when read');
const stored = [
  { id: '7_2026-11-14', empCode: '7', employeeName: 'Srinu', date: '2026-11-14', checkIn: '09:00', checkOut: '14:45',
    hoursWorked: 5.75, status: 'present', punches: ['09:00', '14:00', '14:45'], source: 'device' },
  { id: '7_2026-11-15', empCode: '7', employeeName: 'Srinu', date: '2026-11-15', checkIn: '01:00', checkOut: '20:00',
    hoursWorked: 19, status: 'present', punches: ['01:00', '10:00', '20:00'], source: 'device' },
  // Only the after-midnight punch on this day: the day itself was off.
  { id: '8_2026-11-14', empCode: '8', employeeName: 'Bhavani', date: '2026-11-14', checkIn: '10:00', checkOut: '',
    hoursWorked: 0, status: 'incomplete', punches: ['10:00'], source: 'device' },
  { id: '8_2026-11-15', empCode: '8', employeeName: 'Bhavani', date: '2026-11-15', checkIn: '00:40', checkOut: '',
    hoursWorked: 0, status: 'incomplete', punches: ['00:40'], source: 'device' },
  // An admin already corrected this day by hand: left alone.
  { id: '9_2026-11-15', empCode: '9', employeeName: 'Lakshmi', date: '2026-11-15', checkIn: '01:00', checkOut: '20:00',
    hoursWorked: 19, status: 'present', punches: ['01:00', '10:00', '20:00'], source: 'manual', manuallyEdited: true },
];
const fixed = fold.moveNightPunches(stored);
const get = (id: string) => fixed.find((r: { id: string }) => r.id === id);
check('Srinu 14th now ends 25:00', get('7_2026-11-14')?.checkOut === '25:00' && get('7_2026-11-14')?.hoursWorked === 16,
  show(get('7_2026-11-14')));
check('Srinu 15th now 10:00 → 20:00', get('7_2026-11-15')?.checkIn === '10:00' && show(get('7_2026-11-15')?.punches) === show(['10:00', '20:00']),
  show(get('7_2026-11-15')));
check('Bhavani 14th complete: 10:00 → 00:40', get('8_2026-11-14')?.checkOut === '24:40' && get('8_2026-11-14')?.status === 'present',
  show(get('8_2026-11-14')));
check('Bhavani 15th (only the 00:40 punch) is gone', !get('8_2026-11-15'));
check('hand-edited day untouched', show(get('9_2026-11-15')) === show(stored[4]));
check('reading twice changes nothing', show(fold.moveNightPunches(fixed)) === show(fixed));
check('the input list is not changed', stored[1].checkIn === '01:00');

console.log('\nPay for the night');
const employee = { id: '7', empCode: '7', name: 'Srinu', salaryMode: 'daily', salaryAmount: 900, standardHoursPerDay: 9, active: true, source: 'device' };
const SETTINGS = { officeStartTime: '10:00', officeEndTime: '20:00', standardHoursPerDay: 8, breakMinutes: 60, minPunchGapMinutes: 5, minBreakMinutes: 20, weeklyOffDays: [0], holidays: [] };
const nightPay = pay.computeDay(employee, get('7_2026-11-14'), '2026-11-14', SETTINGS, '2026-11-16');
// 09:00–14:00 + 14:45–01:00 = 5:00 + 10:15 = 15:15 worked.
check('night worked 15:15 (lunch 0:45 taken off)', pay.formatHM(nightPay.workedMinutes) === '15:15', pay.formatHM(nightPay.workedMinutes));
check('night has extra time (over 9 h)', nightPay.extraMinutes > 0, String(nightPay.extraMinutes));
const nextPay = pay.computeDay(employee, get('7_2026-11-15'), '2026-11-15', SETTINGS, '2026-11-16');
check('next day starts 10:00', nextPay.checkIn === '10:00', String(nextPay.checkIn));

console.log('\nNight shift ending at 06:00 (client, 3 Dec): 08:00–14:00, 15:00–06:00, then Sunday 10:00–19:00');
const rec = (code: string, date: string, punches: string[], extra: Record<string, unknown> = {}) => ({
  id: `${code}_${date}`, empCode: code, employeeName: code, date, punches, checkIn: punches[0],
  checkOut: punches.length > 1 ? punches[punches.length - 1] : '', hoursWorked: 0, status: 'present', source: 'device', ...extra,
});
const night6 = fold.moveNightPunches([
  rec('7', '2026-11-30', ['06:00', '10:00', '19:00']), // newest first, as the app reads them
  rec('7', '2026-11-29', ['08:00', '14:00', '15:00']),
  // Forgot to punch out, next day a normal four-punch day: left alone.
  rec('8', '2026-11-30', ['07:45', '13:00', '14:00', '19:00']),
  rec('8', '2026-11-29', ['09:00', '13:00', '14:00']),
  // Only the 06:00 leave on the next day.
  rec('9', '2026-11-30', ['06:10']),
  rec('9', '2026-11-29', ['08:00', '14:00', '15:00']),
]);
const g6 = (id: string) => night6.find((r: { id: string }) => r.id === id);
check('Saturday ends 06:00 next morning (30:00)', show(g6('7_2026-11-29')?.punches) === show(['08:00', '14:00', '15:00', '30:00']), show(g6('7_2026-11-29')));
check('Sunday is its own day 10:00 → 19:00', show(g6('7_2026-11-30')?.punches) === show(['10:00', '19:00']), show(g6('7_2026-11-30')));
check('order kept (newest first)', night6[0].id === '7_2026-11-30');
check('forgotten punch-out not moved', show(g6('8_2026-11-29')?.punches) === show(['09:00', '13:00', '14:00']) && g6('8_2026-11-30')?.checkIn === '07:45');
check('a day holding only the 06:10 leave is gone', !g6('9_2026-11-30') && g6('9_2026-11-29')?.checkOut === '30:10');
check('reading twice changes nothing', show(fold.moveNightPunches(night6)) === show(night6));
const satPay = pay.computeDay(employee, g6('7_2026-11-29'), '2026-11-29', SETTINGS, '2026-12-02');
check('Saturday worked 21:00 (8–2 and 3–6 am, lunch 1:00 off)', pay.formatHM(satPay.workedMinutes) === '21:00', pay.formatHM(satPay.workedMinutes));
const sunPay = pay.computeDay(employee, g6('7_2026-11-30'), '2026-11-30', SETTINGS, '2026-12-02');
check('Sunday 10–19 paid as its own day', sunPay.checkIn === '10:00' && sunPay.total > 0, show({ in: sunPay.checkIn, total: sunPay.total }));
check('typed next-morning leave: 06:00 → 30:00', fold.asNextDay('06:00') === '30:00' && fold.asNextDay('30:00') === '30:00');

console.log('\nServer device feed');
const docs = new Map<string, Record<string, unknown>>();
const store = {
  get: async (_c: string, id: string) => docs.get(id) || null,
  getMany: async (_c: string, ids: string[]) => new Map(ids.filter((id) => docs.has(id)).map((id) => [id, docs.get(id)!])),
  setMany: async (_c: string, entries: { id: string; data: Record<string, unknown> }[]) => {
    for (const entry of entries) docs.set(entry.id, { ...(docs.get(entry.id) || {}), ...entry.data });
    return entries.length;
  },
  set: async (_c: string, id: string, data: Record<string, unknown>) => { docs.set(id, data); },
};
const row = (local: string) => ({
  userPin: '7', raw: '', timestampRaw: local, punchState: '0', verifyMode: '1', workCode: '0',
  normalised: { local, date: local.slice(0, 10), time: local.slice(11, 16), compact: '' },
});
await ingest.foldIntoDayRecords(store, [row('2026-11-14 09:00:00'), row('2026-11-14 14:00:00')], new Map([['7', 'Srinu']]));
// The 1 am punch-out arrives in a later upload.
await ingest.foldIntoDayRecords(store, [row('2026-11-15 01:00:00')], new Map([['7', 'Srinu']]));
check('feed: 14th ends 25:00', docs.get('7_2026-11-14')?.checkOut === '25:00', show(docs.get('7_2026-11-14')));
check('feed: no record made for the 15th', !docs.has('7_2026-11-15'), show(docs.get('7_2026-11-15')));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
