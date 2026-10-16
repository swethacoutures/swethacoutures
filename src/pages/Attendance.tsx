import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { toast } from '@/hooks/use-toast';
import { Fingerprint } from 'lucide-react';
import QuickRangeToggle, { type QuickRange } from '@/components/QuickRangeToggle';
import DeviceHealthBar from '@/components/attendance/DeviceHealthBar';
import AttendanceRecordsTab from '@/components/attendance/AttendanceRecordsTab';
import EmployeesTab from '@/components/attendance/EmployeesTab';
import PayrollTab from '@/components/attendance/PayrollTab';
import PunchesTab from '@/components/attendance/PunchesTab';
import AttendanceSettingsDialog from '@/components/attendance/AttendanceSettingsDialog';
import ActivityLogTab from '@/components/attendance/ActivityLogTab';
import {
  fetchAttendanceSettings,
  fetchEmployees as fetchAttendanceEmployees,
  fetchRecords,
} from '@/utils/attendance/attendanceStore';
import { fetchDevices, fetchPunches } from '@/utils/attendance/deviceStore';
import { toDateKey } from '@/utils/attendance/salaryCalc';
import { buildNameResolver, withResolvedNames } from '@/utils/attendance/employeeNames';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  type AttendanceDevice,
  type AttendanceEmployee,
  type AttendanceRecord,
  type AttendanceSettings,
  type DevicePunch,
} from '@/utils/attendance/types';

/**
 * How often the page re-reads Firestore.
 *
 * The device pushes to /iclock/cdata, which writes straight to Firestore, so there is
 * nothing for the page to pull. This interval only controls how quickly an already-open
 * page notices a punch that has already landed.
 */
const DEVICE_REFRESH_MS = 30_000;

/** Date bounds for a quick range. `career` returns undefined bounds = fetch everything. */
function rangeBounds(range: QuickRange): { start?: string; end?: string } {
  const now = new Date();
  if (range === 'today') {
    const today = toDateKey(now);
    return { start: today, end: today };
  }
  if (range === 'month') {
    return {
      start: toDateKey(new Date(now.getFullYear(), now.getMonth(), 1)),
      end: toDateKey(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
    };
  }
  return {};
}

/**
 * Biometric attendance & payroll.
 *
 * Punches arrive by push from the office fingerprint terminal to /iclock/cdata, which
 * writes them to Firestore. Everything here only reads devices / devicePunches /
 * attendanceEmployees / attendanceRecords / salaryPayments. No existing collection is
 * touched.
 */
const Attendance: React.FC = () => {
  const [employees, setEmployees] = useState<AttendanceEmployee[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [punches, setPunches] = useState<DevicePunch[]>([]);
  const [devices, setDevices] = useState<AttendanceDevice[]>([]);
  const [staffOptions, setStaffOptions] = useState<
    { id: string; name: string; attendanceEmpCode?: string }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState<QuickRange>('month');
  const [settings, setSettings] = useState<AttendanceSettings>(DEFAULT_ATTENDANCE_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // The payroll tab needs its own month, which may sit outside the Records filter.
  // Tracked in a ref so asking for a range never re-triggers the effect that loads it.
  const [payrollRange, setPayrollRange] = useState<{ start: string; end: string } | null>(null);
  const payrollRangeRef = useRef<string>('');

  const bounds = useMemo(() => rangeBounds(range), [range]);

  /** Names the loaded window in plain words, for the bulk-delete confirmation. */
  const periodLabel = useMemo(() => {
    if (range === 'today') return 'today';
    if (range === 'month') {
      return new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    }
    return 'all time';
  }, [range]);

  const loadRecords = useCallback(async () => {
    // Widen the query to cover both the Records filter and the payroll month, so one
    // fetch serves both tabs and switching tabs does not blank the table.
    const starts = [bounds.start, payrollRange?.start].filter(Boolean) as string[];
    const ends = [bounds.end, payrollRange?.end].filter(Boolean) as string[];

    // A missing bound anywhere means "all time" — do not narrow the query.
    const start = bounds.start && payrollRange ? starts.sort()[0] : bounds.start;
    const end = bounds.end && payrollRange ? ends.sort()[ends.length - 1] : bounds.end;

    // Records and raw punches share the same window, so one pair of bounds serves both.
    const [rows, punchRows] = await Promise.all([
      fetchRecords(start, end),
      fetchPunches(bounds.start, bounds.end),
    ]);
    setRecords(rows);
    setPunches(punchRows);
  }, [bounds.start, bounds.end, payrollRange]);

  /** `silent` skips the skeleton — the background refresh must not blank the table. */
  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [employeeRows, deviceRows, settingsRow] = await Promise.all([
        fetchAttendanceEmployees(),
        fetchDevices().catch(() => [] as AttendanceDevice[]),
        fetchAttendanceSettings().catch(() => DEFAULT_ATTENDANCE_SETTINGS),
      ]);
      setEmployees(employeeRows);
      setDevices(deviceRows);
      setSettings(settingsRow);
      await loadRecords();
    } catch (error) {
      toast({
        title: 'Could not load attendance',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [loadRecords]);

  /*
   * The staff list, read once.
   *
   * It offers the "link to staff member" choice, and it is also the best answer to "who is
   * device number 4" — `attendanceEmpCode` is typed there by an admin, often before the
   * person has ever put a finger on the machine. Reading it here is what lets a punch that
   * arrived as a bare PIN still be shown under a name.
   */
  useEffect(() => {
    getDocs(collection(db, 'staff'))
      .then((snapshot) =>
        setStaffOptions(
          snapshot.docs.map((snap) => ({
            id: snap.id,
            name: (snap.data().name as string) || snap.id,
            attendanceEmpCode: (snap.data().attendanceEmpCode as string) || '',
          }))
        )
      )
      .catch(() => setStaffOptions([]));
  }, []);

  /**
   * Names worked out from the device numbers, every render.
   *
   * Records and punches store the name that was known when they were written, which for a
   * new employee is their PIN and stays their PIN forever. Resolving here means one answer
   * for the whole page — the tables, the filters, the payroll rows and the exports all
   * agree — and a name typed on the Employees page shows up on months of past attendance
   * immediately, with nothing to migrate.
   */
  const nameResolver = useMemo(
    () => buildNameResolver(employees, staffOptions),
    [employees, staffOptions]
  );

  const namedEmployees = useMemo(
    () => withResolvedNames(employees, nameResolver),
    [employees, nameResolver]
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  /**
   * Keeps an open page current with what the device has already pushed.
   *
   * A plain Firestore re-read — there is nothing to pull from anywhere, the punch is
   * already stored by the time this runs. Paused while the tab is hidden, and re-read
   * immediately on return so a backgrounded tab catches up in one go.
   */
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      loadAll(true);
    };

    const interval = window.setInterval(tick, DEVICE_REFRESH_MS);
    document.addEventListener('visibilitychange', tick);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [loadAll]);

  /*
   * Payroll, an open employee and the pay dialog can each ask for different dates at once.
   * The loaded window only ever GROWS to cover all of them — replacing it with the latest
   * request would blank the payroll table behind an employee looking at another month.
   */
  const handleNeedRange = useCallback((start: string, end: string) => {
    const [prevStart, prevEnd] = payrollRangeRef.current ? payrollRangeRef.current.split('_') : [start, end];
    const nextStart = start < prevStart ? start : prevStart;
    const nextEnd = end > prevEnd ? end : prevEnd;
    const key = `${nextStart}_${nextEnd}`;
    if (payrollRangeRef.current === key) return;
    payrollRangeRef.current = key;
    setPayrollRange({ start: nextStart, end: nextEnd });
  }, []);

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-gradient-to-r from-purple-600 to-blue-600 p-2.5">
            <Fingerprint className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Attendance</h1>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Fingerprint check-in / check-out and salary
            </p>
          </div>
        </div>
        <QuickRangeToggle value={range} onChange={setRange} />
      </div>

      <DeviceHealthBar devices={devices} loading={loading} onChanged={loadAll} />

      <AttendanceSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onSaved={setSettings}
      />

      <Tabs defaultValue="records" className="space-y-4">
        {/*
          h-auto matters: the base TabsList is a fixed h-10, which is right for one row of
          tabs and wrong for the wrapped grid a phone gets. Without it the five triggers are
          laid out in three rows inside a 40px box and print on top of each other.
        */}
        <TabsList className="grid h-auto w-full grid-cols-3 gap-1 sm:grid-cols-5 md:inline-flex md:h-10 md:w-auto md:gap-0">
          <TabsTrigger value="records">Records</TabsTrigger>
          <TabsTrigger value="punches">Punches</TabsTrigger>
          <TabsTrigger value="employees">Employees</TabsTrigger>
          <TabsTrigger value="payroll">Payroll</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="records">
          <AttendanceRecordsTab
            records={records}
            employees={namedEmployees}
            resolveName={nameResolver.resolve}
            loading={loading}
            onChanged={loadAll}
            periodLabel={periodLabel}
            settings={settings}
          />
        </TabsContent>

        <TabsContent value="punches">
          <PunchesTab
            punches={punches}
            employees={namedEmployees}
            resolveName={nameResolver.resolve}
            loading={loading}
            onChanged={loadAll}
            periodLabel={periodLabel}
            settings={settings}
          />
        </TabsContent>

        <TabsContent value="activity">
          <ActivityLogTab />
        </TabsContent>

        <TabsContent value="employees">
          <EmployeesTab
            devices={devices}
            employees={namedEmployees}
            staffOptions={staffOptions}
            loading={loading}
            onChanged={loadAll}
          />
        </TabsContent>

        <TabsContent value="payroll">
          <PayrollTab
            employees={namedEmployees}
            allRecords={records}
            onNeedRange={handleNeedRange}
            settings={settings}
            onEditSettings={() => setSettingsOpen(true)}
            onSettingsSaved={setSettings}
            onChanged={() => loadAll(true)}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Attendance;
