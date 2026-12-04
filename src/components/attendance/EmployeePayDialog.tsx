/**
 * One employee, every day of a period, laid out so the pay can be checked by eye:
 * arrived, left, time in the shop, lunch (and where it came from), worked, agreed, extra or
 * short, and the rupees. Any day can be opened and corrected; the pay settings themselves
 * are edited here too.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { showClock } from '@/utils/attendance/punchFolding';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { IndianRupee, Pencil, Settings2, AlertTriangle } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { savePaySettings } from '@/utils/attendance/attendanceStore';
import {
  computePeriod,
  defaultPayCycle,
  formatHM,
  formatRupees,
  parseDateKey,
  parseHM,
  ratesFor,
  type DayPay,
} from '@/utils/attendance/dayPay';
import type {
  AttendanceEmployee,
  AttendanceRecord,
  AttendanceSettings,
  SalaryMode,
} from '@/utils/attendance/types';
import PeriodPicker, { type Period } from './PeriodPicker';
import DayEditDialog from './DayEditDialog';

interface EmployeePayDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: AttendanceEmployee | null;
  records: AttendanceRecord[];
  settings: AttendanceSettings;
  period: Period;
  onNeedRange: (start: string, end: string) => void;
  onChanged: () => void;
  onPay: (employee: AttendanceEmployee, period: Period) => void;
}

const dayLabel = (date: string) =>
  parseDateKey(date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** The lunch cell: the figure, and in small print where it came from. */
function LunchCell({ day, paid = false }: { day: DayPay; paid?: boolean }) {
  if (day.status !== 'worked' || day.lunchSource === 'none') return <span className="text-gray-400">—</span>;
  return (
    <span className="whitespace-nowrap">
      {paid ? '' : '−'}{formatHM(day.lunchMinutes)}{paid ? ' paid' : ''}
      <span className="block text-[0.7rem] text-gray-500">
        {day.lunchSource === 'punched'
          ? `${day.lunchFrom}→${day.lunchTo}`
          : day.lunchSource === 'admin'
            ? 'set by you'
            : 'not punched'}
      </span>
    </span>
  );
}

/** Extra in amber, short in red, with the rupees they made or cost. */
function ExtraCell({ day }: { day: DayPay }) {
  if (day.status !== 'worked' || day.calendar !== 'work') return <span className="text-gray-400">—</span>;
  if (day.extraMinutes > 0) {
    return <span className="font-medium text-amber-700 dark:text-amber-400">+{formatHM(day.extraMinutes)}</span>;
  }
  if (day.extraAwaitingApproval) {
    return (
      <span className="font-medium text-sky-700 dark:text-sky-400" title="Open the day and tick Approve extra to pay it">
        +{formatHM(day.rawExtraMinutes)} <span className="block text-[0.7rem]">waiting for approval</span>
      </span>
    );
  }
  if (day.rawExtraMinutes > 0) {
    return (
      <span className="text-gray-500" title="Under the minimum, or set not to pay">
        +{formatHM(day.rawExtraMinutes)} <span className="text-[0.7rem]">(not paid)</span>
      </span>
    );
  }
  if (day.shortMinutes > 0) {
    return <span className="font-medium text-red-600 dark:text-red-400">−{formatHM(day.shortMinutes)} short</span>;
  }
  return <span className="text-gray-400">—</span>;
}

function statusText(day: DayPay): string | null {
  if (day.status === 'off') return day.inSalary ? `${day.holidayName || 'Sunday'} · in salary` : day.holidayName || 'Sunday — off';
  if (day.status === 'absent') return 'Absent';
  if (day.status === 'leave') return 'Leave';
  if (day.status === 'future') return 'Not yet';
  if (day.status === 'no-checkout') return day.flags.length ? 'No check-out' : 'At work now';
  return null;
}

const PayForm: React.FC<{
  employee: AttendanceEmployee;
  settings: AttendanceSettings;
  onDone: (saved: boolean) => void;
}> = ({ employee, settings, onDone }) => {
  const rates = ratesFor(employee, new Date().toISOString().slice(0, 10), settings);
  const [mode, setMode] = useState<SalaryMode>(employee.salaryMode || 'daily');
  const [amount, setAmount] = useState(String(employee.salaryAmount || ''));
  const [agreed, setAgreed] = useState(formatHM(rates.agreedMinutes));
  const [lunch, setLunch] = useState(formatHM(rates.lunchIfNotPunched));
  const [extraRate, setExtraRate] = useState(employee.extraRatePerHour ? String(employee.extraRatePerHour) : '');
  const [cycle, setCycle] = useState(defaultPayCycle(employee));
  const [lunchIsPaid, setLunchIsPaid] = useState(!!employee.lunchIsPaid);
  const [extraNeedsApproval, setExtraNeedsApproval] = useState(!!employee.extraNeedsApproval);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const agreedMinutes = parseHM(agreed);
    const lunchMinutes = parseHM(lunch);
    const rate = Number(amount);
    if (!Number.isFinite(rate) || rate <= 0) return toast({ title: 'Enter the pay amount', variant: 'destructive' });
    if (Number.isNaN(agreedMinutes) || agreedMinutes <= 0) return toast({ title: 'Agreed hours must look like 9:00', variant: 'destructive' });
    if (Number.isNaN(lunchMinutes)) return toast({ title: 'Lunch must look like 1:00 or 0:00', variant: 'destructive' });
    const extra = extraRate.trim() ? Number(extraRate) : null;
    if (extra !== null && (!Number.isFinite(extra) || extra < 0)) return toast({ title: 'Extra rate must be a number', variant: 'destructive' });

    setSaving(true);
    try {
      await savePaySettings(employee, {
        salaryMode: mode,
        salaryAmount: rate,
        standardHoursPerDay: Math.round((agreedMinutes / 60) * 100) / 100,
        payCycle: cycle,
        lunchIfNotPunchedMinutes: lunchMinutes,
        extraRatePerHour: extra,
        lunchIsPaid,
        extraNeedsApproval,
      });
      toast({ title: 'Pay settings saved', description: 'Everything below has been recalculated.' });
      onDone(true);
    } catch (error) {
      toast({ title: 'Could not save', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const dayValue = mode === 'daily' ? Number(amount) || 0 : mode === 'hourly' ? ((Number(amount) || 0) * Math.max(0, parseHM(agreed))) / 60 : 0;
  const agreedMin = parseHM(agreed);
  const sameRate = dayValue && agreedMin > 0 ? (dayValue / agreedMin) * 60 : 0;

  return (
    <div className="grid grid-cols-2 gap-3 rounded-lg border border-gray-200 p-3 sm:grid-cols-3 dark:border-gray-800">
      <div className="space-y-1">
        <Label>Paid by</Label>
        <Select value={mode} onValueChange={(value) => setMode(value as SalaryMode)}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="daily">The day (daily wage)</SelectItem>
            <SelectItem value="monthly">The month (salary)</SelectItem>
            <SelectItem value="hourly">The hour</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="payAmount">{mode === 'daily' ? '₹ per day' : mode === 'hourly' ? '₹ per hour' : '₹ per month'}</Label>
        <Input id="payAmount" type="number" inputMode="decimal" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="payAgreed">Agreed hours a day</Label>
        <Input id="payAgreed" value={agreed} onChange={(e) => setAgreed(e.target.value)} placeholder="9:00" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="payLunch">Lunch if not punched</Label>
        <Input id="payLunch" value={lunch} onChange={(e) => setLunch(e.target.value)} placeholder="1:00" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="payExtra">Extra ₹ per hour</Label>
        <Input
          id="payExtra"
          type="number"
          inputMode="decimal"
          min="0"
          value={extraRate}
          onChange={(e) => setExtraRate(e.target.value)}
          placeholder={sameRate ? `same rate (₹${Math.round(sameRate)})` : 'same rate'}
        />
      </div>
      <div className="space-y-1">
        <Label>Settled</Label>
        <Select value={cycle} onValueChange={(value) => setCycle(value as 'weekly' | 'monthly')}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="weekly">Every week</SelectItem>
            <SelectItem value="monthly">Every month</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <label className="col-span-2 flex cursor-pointer items-start gap-2 text-sm sm:col-span-3">
        <Checkbox checked={lunchIsPaid} onCheckedChange={(checked) => setLunchIsPaid(checked === true)} className="mt-0.5" />
        <span>
          Lunch is part of the agreed hours
          <span className="block text-xs text-gray-500">e.g. 10:00–8:30 with lunch = 10:30 agreed; lunch is not taken off.</span>
        </span>
      </label>
      <label className="col-span-2 flex cursor-pointer items-start gap-2 text-sm sm:col-span-3">
        <Checkbox checked={extraNeedsApproval} onCheckedChange={(checked) => setExtraNeedsApproval(checked === true)} className="mt-0.5" />
        <span>
          Pay extra time only when I approve it
          <span className="block text-xs text-gray-500">Extra time shows as "waiting"; tick "Approve extra" on that day to pay it.</span>
        </span>
      </label>
      <div className="col-span-2 flex justify-end gap-2 sm:col-span-3">
        <Button variant="outline" disabled={saving} onClick={() => onDone(false)}>Cancel</Button>
        <Button disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save pay settings'}</Button>
      </div>
    </div>
  );
};

const EmployeePayDialog: React.FC<EmployeePayDialogProps> = ({
  open,
  onOpenChange,
  employee,
  records,
  settings,
  period: initialPeriod,
  onNeedRange,
  onChanged,
  onPay,
}) => {
  const [period, setPeriod] = useState<Period>(initialPeriod);
  const [editingPay, setEditingPay] = useState(false);
  const [editingDate, setEditingDate] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPeriod(initialPeriod);
      setEditingPay(false);
    }
  }, [open, initialPeriod]);

  useEffect(() => {
    if (open) onNeedRange(period.start, period.end);
  }, [open, period.start, period.end, onNeedRange]);

  const result = useMemo(
    () => (employee ? computePeriod(employee, records, period.start, period.end, settings) : null),
    [employee, records, period.start, period.end, settings]
  );

  if (!employee || !result) return null;
  const { totals, rates } = result;
  const recordFor = (date: string) =>
    records.find((record) => record.empCode === employee.empCode && record.date === date);

  const payLine =
    employee.salaryMode === 'monthly'
      ? `Salary ${formatRupees(employee.salaryAmount)}/month`
      : employee.salaryMode === 'daily'
        ? `${formatRupees(employee.salaryAmount)}/day`
        : employee.salaryMode === 'hourly'
          ? `${formatRupees(employee.salaryAmount)}/hour`
          : 'Pay not set';

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-baseline gap-2">
              {employee.name}
              <span className="text-sm font-normal text-gray-500">#{employee.empCode}</span>
            </DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Badge variant="outline">{payLine}</Badge>
                <Badge variant="outline">Agreed {formatHM(rates.agreedMinutes)} a day</Badge>
                <Badge variant="outline">Extra {formatRupees(rates.extraPerMinute * 60)}/hour</Badge>
                <Badge variant="outline">
                  {employee.lunchIsPaid ? 'Lunch inside agreed hours' : `Lunch if not punched ${formatHM(rates.lunchIfNotPunched)}`}
                </Badge>
                {employee.extraNeedsApproval && <Badge variant="outline">Extra only when approved</Badge>}
                <Badge variant="outline">Settled {defaultPayCycle(employee) === 'weekly' ? 'weekly' : 'monthly'}</Badge>
                {!editingPay && (
                  <Button size="sm" variant="ghost" onClick={() => setEditingPay(true)}>
                    <Settings2 className="mr-1 h-3.5 w-3.5" />
                    Edit pay
                  </Button>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>

          {editingPay && (
            <PayForm
              employee={employee}
              settings={settings}
              onDone={(saved) => {
                setEditingPay(false);
                if (saved) onChanged();
              }}
            />
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <PeriodPicker value={period} onChange={setPeriod} />
            <Button onClick={() => onPay(employee, period)} disabled={result.needsSetup}>
              <IndianRupee className="mr-1 h-4 w-4" />
              Pay {formatRupees(totals.total)}
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-lg bg-gray-50 p-3 text-sm sm:grid-cols-4 lg:grid-cols-7 dark:bg-gray-900/60">
            {[
              ['Days worked', `${totals.daysWorked}${totals.holidaysWorked ? ` + ${totals.holidaysWorked} holiday` : ''}`],
              ['Worked', formatHM(totals.workedMinutes)],
              ['Extra', totals.extraMinutes ? `+${formatHM(totals.extraMinutes)}` : '—'],
              ['Short', totals.shortMinutes ? `−${formatHM(totals.shortMinutes)}` : '—'],
              ['Day pay', formatRupees(totals.basePay)],
              ['Extra + holiday', formatRupees(totals.extraPay + totals.holidayPay)],
              ['Total', formatRupees(totals.total)],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-xs text-gray-500">{label}</p>
                <p className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{value}</p>
              </div>
            ))}
          </div>

          {/* Wide screens: one row per day. */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-left text-xs text-gray-500 dark:border-gray-800">
                  <th className="py-2 pr-2 font-medium">Date</th>
                  <th className="px-2 font-medium">In</th>
                  <th className="px-2 font-medium">Out</th>
                  <th className="px-2 text-right font-medium">In shop</th>
                  <th className="px-2 text-right font-medium">Lunch</th>
                  <th className="px-2 text-right font-medium">Worked</th>
                  <th className="px-2 text-right font-medium">Agreed</th>
                  <th className="px-2 text-right font-medium">Extra / short</th>
                  <th className="px-2 text-right font-medium">Pay</th>
                  <th className="pl-2"><span className="sr-only">Edit</span></th>
                </tr>
              </thead>
              <tbody>
                {result.days.map((day) => {
                  const muted = day.status === 'off' || day.status === 'future';
                  const status = statusText(day);
                  return (
                    <tr
                      key={day.date}
                      className={`border-b border-gray-100 align-top dark:border-gray-800/60 ${
                        day.flags.length ? 'bg-amber-50/70 dark:bg-amber-950/20' : muted ? 'text-gray-400' : ''
                      }`}
                    >
                      <td className="py-2 pr-2 whitespace-nowrap">
                        <span className="font-medium text-gray-900 dark:text-gray-100">{dayLabel(day.date)}</span>
                        {day.calendar !== 'work' && day.status === 'worked' && (
                          <Badge variant="outline" className="ml-1 border-sky-300 text-[0.65rem] text-sky-700 dark:text-sky-300">
                            {day.holidayName || 'Sunday'}
                          </Badge>
                        )}
                        {day.edited && <Badge variant="outline" className="ml-1 text-[0.65rem]">edited</Badge>}
                        {day.note && <span className="block text-[0.7rem] text-gray-500">{day.note}</span>}
                        {day.hint && day.flags.length === 0 && (
                          <span className="block text-[0.7rem] text-gray-500" title={day.hint}>
                            punches guessed — tap ✎ to check
                          </span>
                        )}
                      </td>
                      {status && day.status !== 'no-checkout' ? (
                        <td colSpan={7} className="px-2 py-2 text-gray-500">{status}</td>
                      ) : (
                        <>
                          <td className="px-2 py-2 font-mono">{showClock(day.checkIn) || '—'}</td>
                          <td className="px-2 py-2 font-mono">
                            {showClock(day.checkOut) || (
                              <span className="font-sans text-amber-700 dark:text-amber-400">{status}</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums">{day.inShopMinutes ? formatHM(day.inShopMinutes) : '—'}</td>
                          <td className="px-2 py-2 text-right tabular-nums"><LunchCell day={day} paid={!!employee.lunchIsPaid} /></td>
                          <td className="px-2 py-2 text-right font-semibold tabular-nums">{day.status === 'worked' ? formatHM(day.workedMinutes) : '—'}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-gray-500">
                            {formatHM(day.agreedMinutes)}
                            {day.calendar !== 'work' && <span className="block text-[0.7rem]">= full day</span>}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums"><ExtraCell day={day} /></td>
                        </>
                      )}
                      <td className="px-2 py-2 text-right font-semibold tabular-nums text-gray-900 dark:text-gray-100">
                        {day.total ? formatRupees(day.total) : '—'}
                        {day.extraPay > 0 && (
                          <span className="block text-[0.7rem] font-normal text-gray-500">
                            {formatRupees(day.basePay)} + {formatRupees(day.extraPay)}
                          </span>
                        )}
                      </td>
                      <td className="pl-2 py-1 text-right">
                        {day.status !== 'future' && (
                          <Button
                            size="sm"
                            variant={day.flags.length ? 'default' : 'ghost'}
                            onClick={() => setEditingDate(day.date)}
                            aria-label={`Edit ${dayLabel(day.date)}`}
                          >
                            {day.flags.length ? 'Fix' : <Pencil className="h-4 w-4" />}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Phones: one card per day. */}
          <div className="flex flex-col gap-2 md:hidden">
            {result.days.map((day) => {
              const status = statusText(day);
              return (
                <button
                  key={day.date}
                  type="button"
                  disabled={day.status === 'future'}
                  onClick={() => setEditingDate(day.date)}
                  className={`rounded-lg border p-3 text-left text-sm ${
                    day.flags.length
                      ? 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30'
                      : 'border-gray-200 dark:border-gray-800'
                  } ${day.status === 'off' || day.status === 'future' ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-semibold text-gray-900 dark:text-gray-100">
                      {dayLabel(day.date)}
                      {day.edited && <span className="ml-1 text-xs font-normal text-gray-500">· edited</span>}
                    </span>
                    <span className="font-semibold tabular-nums">{day.total ? formatRupees(day.total) : '—'}</span>
                  </div>
                  {status && day.status !== 'no-checkout' ? (
                    <p className="text-gray-500">{status}</p>
                  ) : (
                    <>
                      <p className="font-mono text-gray-700 dark:text-gray-300">
                        {showClock(day.checkIn) || '—'} → {showClock(day.checkOut) || '?'}
                        <span className="font-sans text-gray-500"> · in shop {formatHM(day.inShopMinutes)}</span>
                      </p>
                      <p className="flex flex-wrap gap-x-3 text-xs text-gray-600 dark:text-gray-400">
                        <span>Lunch <LunchCell day={day} paid={!!employee.lunchIsPaid} /></span>
                        <span>Worked <b>{formatHM(day.workedMinutes)}</b> of {formatHM(day.agreedMinutes)}</span>
                        <ExtraCell day={day} />
                      </p>
                    </>
                  )}
                  {day.flags.map((flag) => (
                    <p key={flag} className="mt-1 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {flag}
                    </p>
                  ))}
                </button>
              );
            })}
          </div>

          {result.days.some((day) => day.flags.length) && (
            <div className="hidden flex-col gap-1 md:flex">
              {result.days
                .filter((day) => day.flags.length)
                .map((day) => (
                  <p key={day.date} className="flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <b>{dayLabel(day.date)}:</b> {day.flags.join(' ')}
                  </p>
                ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <DayEditDialog
        open={editingDate !== null}
        onOpenChange={(next) => !next && setEditingDate(null)}
        employee={employee}
        date={editingDate}
        record={editingDate ? recordFor(editingDate) : undefined}
        settings={settings}
        onSaved={onChanged}
      />
    </>
  );
};

export default EmployeePayDialog;
