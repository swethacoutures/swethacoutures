/**
 * Payroll — who earned what over a chosen day, week, month or From–To range.
 *
 * Every figure is in hours:minutes and rupees, split the way the owner thinks about it:
 * agreed hours, worked, extra (paid on top), and the day pay. Clicking a person opens every
 * day behind their number; any day, and the person's pay settings, can be changed there.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { showClock } from '@/utils/attendance/punchFolding';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Undo2,
  Download,
  Wallet,
  Settings2,
  IndianRupee,
  CalendarDays,
  AlertTriangle,
  ChevronRight,
} from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { fetchPayments } from '@/utils/attendance/attendanceStore';
import {
  earningsCovered,
  fetchSettlements,
  legacyAsSettlement,
  revertSettlement,
  settledInRange,
  type SalarySettlement,
} from '@/utils/attendance/settlementStore';
import SettlementDialog from './SettlementDialog';
import EmployeePayDialog from './EmployeePayDialog';
import DayEditDialog from './DayEditDialog';
import HolidaysDialog from './HolidaysDialog';
import PeriodPicker, { periodFor, periodLabel, type Period } from './PeriodPicker';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { formatCurrency } from '@/utils/attendance/salaryCalc';
import {
  computePeriod,
  dateKeyOf,
  defaultPayCycle,
  formatHM,
  formatRupees,
  parseDateKey,
  type PeriodPay,
} from '@/utils/attendance/dayPay';
import type {
  AttendanceEmployee,
  AttendanceRecord,
  AttendanceSettings,
} from '@/utils/attendance/types';

interface PayrollTabProps {
  employees: AttendanceEmployee[];
  /** All records available to the page; this tab filters to the selected period itself. */
  allRecords: AttendanceRecord[];
  /** Asks the page to load records covering the given range. */
  onNeedRange: (start: string, end: string) => void;
  settings: AttendanceSettings;
  onEditSettings: () => void;
  onSettingsSaved: (settings: AttendanceSettings) => void;
  /** Re-reads employees and records after a change. */
  onChanged: () => void;
}

type CycleFilter = 'all' | 'weekly' | 'monthly';

interface Row {
  employee: AttendanceEmployee;
  pay: PeriodPay;
  settled: number;
  outstanding: number;
}

/** Last week by default — the one the shop is about to settle. */
const initialPeriod = (): Period => periodFor('week', dateKeyOf(new Date(Date.now() - 7 * 86400000)));

const shortDate = (date: string) =>
  parseDateKey(date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

const PayrollTab: React.FC<PayrollTabProps> = ({
  employees,
  allRecords,
  onNeedRange,
  settings,
  onEditSettings,
  onSettingsSaved,
  onChanged,
}) => {
  const { userData } = useAuth();
  const confirm = useConfirm();
  const [period, setPeriod] = useState<Period>(initialPeriod);
  const [cycle, setCycle] = useState<CycleFilter>('all');
  const [settlements, setSettlements] = useState<SalarySettlement[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [settling, setSettling] = useState<{ employee: AttendanceEmployee; range: { start: string; end: string } } | null>(null);
  const [viewing, setViewing] = useState<AttendanceEmployee | null>(null);
  const [fixing, setFixing] = useState<{ employee: AttendanceEmployee; date: string } | null>(null);
  const [holidaysOpen, setHolidaysOpen] = useState(false);

  const { start, end } = period;

  const loadPayments = useCallback(async () => {
    try {
      const [legacy, settled] = await Promise.all([fetchPayments(), fetchSettlements()]);
      // Old one-per-month payments are read as settlements, so the table and the pay
      // dialog count them the same way.
      setSettlements([...settled, ...legacy.map(legacyAsSettlement)]);
    } catch (error) {
      toast({
        title: 'Could not load payments',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }, []);

  useEffect(() => {
    loadPayments();
  }, [loadPayments]);

  useEffect(() => {
    onNeedRange(start, end);
  }, [onNeedRange, start, end]);

  const rows = useMemo<Row[]>(
    () =>
      employees
        .filter((employee) => employee.active !== false)
        .map((employee) => {
          const pay = computePeriod(employee, allRecords, start, end, settings);
          const earnedIn = (from: string, to: string) =>
            computePeriod(employee, allRecords, from, to, settings).totals.total;
          const settled = settledInRange(settlements, employee.empCode, start, end, earnedIn);
          return {
            employee,
            pay,
            settled,
            outstanding: Math.round((pay.totals.total - settled) * 100) / 100,
          };
        }),
    [employees, allRecords, start, end, settings, settlements]
  );

  /*
   * A payment that overlaps the period is shared out by what was earned on its days, so
   * those days' records must be loaded too — otherwise the share is worked out on half a week.
   */
  useEffect(() => {
    const overlapping = settlements.filter(
      (entry) => entry.status === 'paid' && entry.periodStart <= end && entry.periodEnd >= start
    );
    if (overlapping.length === 0) return;
    const from = overlapping.reduce((min, entry) => (entry.periodStart < min ? entry.periodStart : min), start);
    const to = overlapping.reduce((max, entry) => (entry.periodEnd > max ? entry.periodEnd : max), end);
    if (from < start || to > end) onNeedRange(from, to);
  }, [settlements, start, end, onNeedRange]);

  const counts = useMemo(
    () => ({
      weekly: rows.filter((row) => defaultPayCycle(row.employee) === 'weekly').length,
      monthly: rows.filter((row) => defaultPayCycle(row.employee) === 'monthly').length,
    }),
    [rows]
  );

  const visible = useMemo(
    () => (cycle === 'all' ? rows : rows.filter((row) => defaultPayCycle(row.employee) === cycle)),
    [rows, cycle]
  );

  const totals = useMemo(() => {
    const earned = visible.reduce((sum, row) => sum + row.pay.totals.total, 0);
    const paid = visible.reduce((sum, row) => sum + row.settled, 0);
    const pending = visible.reduce((sum, row) => sum + Math.max(0, row.outstanding), 0);
    return { earned, paid, pending };
  }, [visible]);

  /** Every day in the period that needs the admin, oldest first. */
  const toFix = useMemo(
    () =>
      visible.flatMap((row) =>
        row.pay.days
          .filter((day) => day.flags.length > 0)
          .map((day) => ({ employee: row.employee, day }))
      ),
    [visible]
  );

  const recordFor = (empCode: string, date: string) =>
    allRecords.find((record) => record.empCode === empCode && record.date === date);

  const refresh = () => {
    onChanged();
    loadPayments();
  };

  const handleUndoSettlement = async (settlement: SalarySettlement) => {
    const accepted = await confirm({
      title: `Undo this ${formatCurrency(settlement.amount)} payment?`,
      description:
        `${settlement.employeeName}, ${settlement.periodStart} to ${settlement.periodEnd}.\n\n` +
        'The amount becomes payable again. The original entry stays on the record marked as ' +
        'undone, and the change is written to the activity log.',
      confirmLabel: 'Undo payment',
      destructive: true,
    });
    if (!accepted) return;

    setBusyId(settlement.id);
    try {
      await revertSettlement(settlement, userData?.name || userData?.email || 'admin');
      setSettlements((current) =>
        current.map((entry) => (entry.id === settlement.id ? { ...entry, status: 'reverted' as const } : entry))
      );
      toast({ title: 'Payment undone', description: `${settlement.employeeName} is payable again.` });
      await loadPayments();
    } catch (error) {
      toast({
        title: 'Could not undo',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  };

  const periodSettlements = useMemo(
    () =>
      settlements.filter(
        (entry) => !entry.id.startsWith('legacy_') && entry.periodStart <= end && entry.periodEnd >= start
      ),
    [settlements, start, end]
  );

  const handleExport = async () => {
    if (visible.length === 0) {
      toast({ title: 'Nothing to export', variant: 'destructive' });
      return;
    }
    const XLSX = await import('xlsx');
    const summary = XLSX.utils.json_to_sheet(
      visible.map(({ employee, pay, settled, outstanding }) => ({
        Code: employee.empCode,
        Employee: employee.name,
        'Paid by': employee.salaryMode === 'monthly' ? 'Month' : 'Day',
        Rate: employee.salaryAmount || 0,
        'Agreed a day': formatHM(pay.rates.agreedMinutes),
        'Days worked': pay.totals.daysWorked,
        'Holidays worked': pay.totals.holidaysWorked,
        Worked: formatHM(pay.totals.workedMinutes),
        Extra: formatHM(pay.totals.extraMinutes),
        Short: formatHM(pay.totals.shortMinutes),
        'Day pay': Math.round(pay.totals.basePay),
        'Extra pay': Math.round(pay.totals.extraPay),
        'Holiday pay': Math.round(pay.totals.holidayPay),
        Total: Math.round(pay.totals.total),
        Paid: Math.round(settled),
        'Still to pay': Math.round(Math.max(0, outstanding)),
      }))
    );
    const days = XLSX.utils.json_to_sheet(
      visible.flatMap(({ employee, pay }) =>
        pay.days
          .filter((day) => day.status !== 'future')
          .map((day) => ({
            Employee: employee.name,
            Date: day.date,
            Day: shortDate(day.date),
            Type: day.calendar === 'work' ? 'Working day' : day.holidayName || 'Sunday',
            Status: day.status,
            In: day.checkIn || '',
            Out: day.checkOut || '',
            'In shop': formatHM(day.inShopMinutes),
            Lunch: formatHM(day.lunchMinutes),
            'Lunch from': day.lunchSource,
            Worked: formatHM(day.workedMinutes),
            Agreed: formatHM(day.agreedMinutes),
            Extra: formatHM(day.extraMinutes),
            Short: formatHM(day.shortMinutes),
            'Day pay': Math.round(day.basePay),
            'Extra pay': Math.round(day.extraPay),
            'Holiday pay': Math.round(day.holidayPay),
            Total: Math.round(day.total),
            Edited: day.edited ? 'yes' : '',
            Note: [day.note, ...day.flags].filter(Boolean).join(' '),
          }))
      )
    );
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, summary, 'Payroll');
    XLSX.utils.book_append_sheet(book, days, 'Every day');
    XLSX.writeFile(book, `payroll-${start}-to-${end}.xlsx`);
    toast({ title: 'Payroll exported' });
  };

  const PayButton = ({ row }: { row: Row }) => {
    const settledFully = row.pay.totals.total > 0 && row.outstanding < 1;
    return (
      <div className="flex flex-col items-end gap-0.5">
        {settledFully ? (
          <Badge className="border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
            Paid
          </Badge>
        ) : (
          <Button
            size="sm"
            disabled={row.pay.needsSetup || row.pay.totals.total <= 0}
            onClick={(event) => {
              event.stopPropagation();
              setSettling({ employee: row.employee, range: { start, end } });
            }}
          >
            <IndianRupee className="mr-1 h-3.5 w-3.5" />
            Pay {formatRupees(Math.max(0, row.outstanding))}
          </Button>
        )}
        {row.settled > 0 && !settledFully && (
          <span className="text-[0.7rem] text-gray-500">Paid {formatRupees(row.settled)} so far</span>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <PeriodPicker value={period} onChange={setPeriod} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setHolidaysOpen(true)}>
            <CalendarDays className="mr-2 h-4 w-4" />
            Holidays
          </Button>
          <Button variant="outline" onClick={onEditSettings}>
            <Settings2 className="mr-2 h-4 w-4" />
            Working rules
          </Button>
          <Button variant="outline" onClick={handleExport}>
            <Download className="mr-2 h-4 w-4" />
            Excel
          </Button>
        </div>
      </div>

      <div role="radiogroup" aria-label="Who to show" className="flex flex-wrap gap-2">
        {([
          ['all', `Everyone (${rows.length})`],
          ['weekly', `Paid weekly (${counts.weekly})`],
          ['monthly', `Paid monthly (${counts.monthly})`],
        ] as [CycleFilter, string][]).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={cycle === value}
            onClick={() => setCycle(value)}
            className={`rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              cycle === value
                ? 'border-blue-600 bg-blue-600 text-white'
                : 'border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-gray-800 dark:text-gray-300 dark:hover:bg-gray-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-gray-500">Earned · {periodLabel(period)}</p>
            <p className="text-xl font-bold tabular-nums text-gray-900 dark:text-gray-100">{formatRupees(totals.earned)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-gray-500">Paid</p>
            <p className="text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{formatRupees(totals.paid)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-gray-500">Still to pay</p>
            <p className="text-xl font-bold tabular-nums text-amber-600 dark:text-amber-400">{formatRupees(totals.pending)}</p>
          </CardContent>
        </Card>
        <Card className={toFix.length ? 'border-amber-300 dark:border-amber-900' : ''}>
          <CardContent className="p-4">
            <p className="text-xs text-gray-500">Days to check</p>
            <p className={`text-xl font-bold tabular-nums ${toFix.length ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-gray-100'}`}>
              {toFix.length}
            </p>
          </CardContent>
        </Card>
      </div>

      {toFix.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4" />
            Check these days before paying
          </p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {toFix.map(({ employee, day }) => (
              <li key={`${employee.empCode}_${day.date}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-amber-900 dark:text-amber-200">
                <span className="font-semibold">{employee.name}</span>
                <span>{shortDate(day.date)}</span>
                <span className="font-mono text-xs">
                  {showClock(day.checkIn) || '—'} → {showClock(day.checkOut) || '?'}
                </span>
                <span className="text-xs opacity-90">{day.flags.join(' ')}</span>
                <Button size="sm" variant="outline" className="h-7 border-amber-400 bg-white dark:bg-transparent" onClick={() => setFixing({ employee, date: day.date })}>
                  Fix
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Wide screens: one row per person. Click anywhere on it to see every day. */}
      <Card className="hidden md:block">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-gray-800">
                  <th className="px-4 py-3 font-medium">Employee</th>
                  <th className="px-2 font-medium">Pay</th>
                  <th className="px-2 text-right font-medium">Days</th>
                  <th className="px-2 text-right font-medium">Worked</th>
                  <th className="px-2 text-right font-medium">Extra</th>
                  <th className="px-2 text-right font-medium">Day pay</th>
                  <th className="px-2 text-right font-medium">Extra pay</th>
                  <th className="px-2 text-right font-medium">Holiday</th>
                  <th className="px-2 text-right font-medium">Total</th>
                  <th className="px-4 text-right font-medium">Payment</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-12 text-center">
                      <Wallet className="mx-auto mb-3 h-8 w-8 text-gray-400" />
                      <p className="font-medium text-gray-700 dark:text-gray-300">Nobody here</p>
                    </td>
                  </tr>
                ) : (
                  visible.map((row) => {
                    const { employee, pay } = row;
                    return (
                      <tr
                        key={employee.empCode}
                        tabIndex={0}
                        onClick={() => setViewing(employee)}
                        onKeyDown={(event) => event.key === 'Enter' && setViewing(employee)}
                        className="cursor-pointer border-b border-gray-100 align-top transition-colors hover:bg-gray-50 focus-visible:bg-gray-50 focus-visible:outline-none dark:border-gray-800/60 dark:hover:bg-gray-900/60 dark:focus-visible:bg-gray-900/60"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1 font-medium text-gray-900 dark:text-gray-100">
                            {employee.name}
                            <ChevronRight className="h-3.5 w-3.5 text-gray-400" />
                          </div>
                          <div className="text-xs text-gray-500">
                            #{employee.empCode} · paid {defaultPayCycle(employee)}
                          </div>
                        </td>
                        <td className="px-2 py-3 text-xs text-gray-600 dark:text-gray-400">
                          {pay.needsSetup ? (
                            <Badge variant="outline" className="border-amber-300 text-amber-700 dark:text-amber-300">Needs setup</Badge>
                          ) : (
                            <>
                              {formatRupees(employee.salaryAmount)}/{employee.salaryMode === 'monthly' ? 'month' : employee.salaryMode === 'hourly' ? 'hour' : 'day'}
                              <span className="block">for {formatHM(pay.rates.agreedMinutes)} a day</span>
                            </>
                          )}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {pay.totals.daysWorked}
                          {pay.totals.holidaysWorked > 0 && (
                            <span className="block text-xs text-sky-700 dark:text-sky-400">+{pay.totals.holidaysWorked} holiday</span>
                          )}
                          {pay.totals.absentDays > 0 && (
                            <span className="block text-xs text-gray-500">{pay.totals.absentDays} absent</span>
                          )}
                        </td>
                        <td className="px-2 py-3 text-right font-medium tabular-nums">
                          {formatHM(pay.totals.workedMinutes)}
                          {pay.totals.shortMinutes > 0 && (
                            <span className="block text-xs font-normal text-red-600 dark:text-red-400">−{formatHM(pay.totals.shortMinutes)} short</span>
                          )}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {pay.totals.extraMinutes > 0 ? (
                            <span className="font-medium text-amber-700 dark:text-amber-400">+{formatHM(pay.totals.extraMinutes)}</span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">{formatRupees(pay.totals.basePay)}</td>
                        <td className="px-2 py-3 text-right tabular-nums">{pay.totals.extraPay ? formatRupees(pay.totals.extraPay) : '—'}</td>
                        <td className="px-2 py-3 text-right tabular-nums">{pay.totals.holidayPay ? formatRupees(pay.totals.holidayPay) : '—'}</td>
                        <td className="px-2 py-3 text-right text-base font-bold tabular-nums text-gray-900 dark:text-gray-100">
                          {formatRupees(pay.totals.total)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <PayButton row={row} />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Phones: one card per person. */}
      <div className="flex flex-col gap-3 md:hidden">
        {visible.length === 0 ? (
          <p className="py-8 text-center text-sm text-gray-500">Nobody here.</p>
        ) : (
          visible.map((row) => {
            const { employee, pay } = row;
            return (
              <Card key={employee.empCode} className="cursor-pointer" onClick={() => setViewing(employee)}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1 truncate font-semibold text-gray-900 dark:text-gray-100">
                        {employee.name}
                        <ChevronRight className="h-3.5 w-3.5 text-gray-400" />
                      </p>
                      <p className="text-xs text-gray-500">
                        #{employee.empCode} · {formatRupees(employee.salaryAmount)}/{employee.salaryMode === 'monthly' ? 'month' : employee.salaryMode === 'hourly' ? 'hour' : 'day'} for{' '}
                        {formatHM(pay.rates.agreedMinutes)}
                      </p>
                    </div>
                    <span className="shrink-0 text-lg font-bold tabular-nums text-gray-900 dark:text-gray-100">
                      {formatRupees(pay.totals.total)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <p className="text-gray-500">Days</p>
                      <p className="font-medium">
                        {pay.totals.daysWorked}
                        {pay.totals.holidaysWorked ? ` +${pay.totals.holidaysWorked} hol.` : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">Worked</p>
                      <p className="font-medium">{formatHM(pay.totals.workedMinutes)}</p>
                    </div>
                    <div>
                      <p className="text-gray-500">Extra</p>
                      <p className="font-medium text-amber-700 dark:text-amber-400">
                        {pay.totals.extraMinutes ? `+${formatHM(pay.totals.extraMinutes)}` : '—'}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-gray-600 dark:text-gray-400">
                    Day pay {formatRupees(pay.totals.basePay)}
                    {pay.totals.extraPay ? ` + extra ${formatRupees(pay.totals.extraPay)}` : ''}
                    {pay.totals.holidayPay ? ` + holiday ${formatRupees(pay.totals.holidayPay)}` : ''}
                  </p>
                  <div className="flex justify-end border-t border-gray-100 pt-3 dark:border-gray-800">
                    <PayButton row={row} />
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>

      {periodSettlements.length > 0 && (
        <Card>
          <CardContent className="p-4">
            <p className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">Payments made for these dates</p>
            <div className="flex flex-col gap-2">
              {periodSettlements.map((entry) => {
                const reverted = entry.status === 'reverted';
                return (
                  <div
                    key={entry.id}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 ${
                      reverted ? 'border-dashed border-gray-300 opacity-70 dark:border-gray-700' : 'border-gray-200 dark:border-gray-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        {entry.employeeName}
                        {reverted && <Badge variant="outline" className="ml-2 text-[0.65rem]">Undone</Badge>}
                      </p>
                      <p className="text-xs text-gray-500">
                        {shortDate(entry.periodStart)} → {shortDate(entry.periodEnd)}
                        {entry.bonus ? ` · bonus ${formatRupees(entry.bonus)}` : ''}
                        {entry.deduction ? ` · deduction ${formatRupees(entry.deduction)}` : ''}
                        {earningsCovered(entry) < entry.earned - 0.5 ? ' · part payment' : ''}
                        {entry.note ? ` · ${entry.note}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-sm font-semibold ${reverted ? 'text-gray-400 line-through' : 'text-emerald-700 dark:text-emerald-400'}`}>
                        {formatCurrency(entry.amount)}
                      </span>
                      {!reverted && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busyId === entry.id}
                          onClick={() => handleUndoSettlement(entry)}
                          aria-label={`Undo payment to ${entry.employeeName}`}
                        >
                          <Undo2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="rounded-lg bg-gray-50 p-4 text-xs leading-relaxed text-gray-600 dark:bg-gray-900/60 dark:text-gray-400">
        <p className="mb-1 font-semibold text-gray-800 dark:text-gray-200">How pay is worked out</p>
        <p>
          <b>Worked</b> = time in the shop − lunch. Lunch is the real time away when they punched
          for it, otherwise their own "lunch if not punched". A short day is cut by the minutes
          missed. Time beyond the agreed hours is <b>extra</b> and paid at the same hourly rate
          (extra under {settings.extraMinMinutes ?? 15} min is not paid). Sundays and holidays
          earn a full day after {formatHM(settings.holidayFullDayMinutes ?? 360)} of work. Monthly
          salaries already cover Sundays and holidays. Click any name to see and change every day.
        </p>
      </div>

      <SettlementDialog
        open={settling !== null}
        onOpenChange={(open) => !open && setSettling(null)}
        employee={settling?.employee || null}
        initialRange={settling?.range}
        records={allRecords}
        settlements={settlements}
        settings={settings}
        paidBy={userData?.name || userData?.email || 'admin'}
        onNeedRange={onNeedRange}
        onSaved={loadPayments}
      />

      <EmployeePayDialog
        open={viewing !== null}
        onOpenChange={(open) => !open && setViewing(null)}
        employee={viewing ? employees.find((e) => e.empCode === viewing.empCode) || viewing : null}
        records={allRecords}
        settings={settings}
        period={period}
        onNeedRange={onNeedRange}
        onChanged={refresh}
        onPay={(employee, range) => setSettling({ employee, range: { start: range.start, end: range.end } })}
      />

      <DayEditDialog
        open={fixing !== null}
        onOpenChange={(open) => !open && setFixing(null)}
        employee={fixing?.employee || null}
        date={fixing?.date || null}
        record={fixing ? recordFor(fixing.employee.empCode, fixing.date) : undefined}
        settings={settings}
        onSaved={refresh}
      />

      <HolidaysDialog open={holidaysOpen} onOpenChange={setHolidaysOpen} settings={settings} onSaved={onSettingsSaved} />
    </div>
  );
};

export default PayrollTab;
