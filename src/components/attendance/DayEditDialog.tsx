/**
 * Correcting one person's day — anything about it.
 *
 * Every field starts empty, meaning "use what the machine recorded". Whatever the admin
 * fills in wins, and the result panel recalculates as they type, so the pay is seen before
 * it is saved rather than discovered on the payslip.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { asNextDay, asNightLeave, isNextDayTime, showClock } from '@/utils/attendance/punchFolding';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { saveDayOverride } from '@/utils/attendance/attendanceStore';
import {
  computeDay,
  formatHM,
  formatRupees,
  parseDateKey,
  parseClock,
  parseHM,
} from '@/utils/attendance/dayPay';
import type {
  AttendanceEmployee,
  AttendanceRecord,
  AttendanceSettings,
  DayKind,
  DayOverride,
} from '@/utils/attendance/types';

interface DayEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: AttendanceEmployee | null;
  date: string | null;
  record?: AttendanceRecord;
  settings: AttendanceSettings;
  onSaved: () => void;
}

interface Draft {
  kind: DayKind | 'auto';
  checkIn: string;
  checkOut: string;
  /** Left the next morning (night shift): the leave time is on the next calendar day. */
  nextDay: boolean;
  lunch: string;
  worked: string;
  payFullDay: boolean;
  noExtra: boolean;
  approveExtra: boolean;
  amount: string;
  note: string;
}

const EMPTY: Draft = {
  kind: 'auto',
  checkIn: '',
  checkOut: '',
  nextDay: false,
  lunch: '',
  worked: '',
  payFullDay: false,
  noExtra: false,
  approveExtra: false,
  amount: '',
  note: '',
};

function draftFrom(override?: DayOverride): Draft {
  if (!override) return { ...EMPTY };
  return {
    kind: override.kind || 'auto',
    checkIn: override.checkIn || '',
    // A stored '30:00' (next morning) is shown as 06:00 with "Left next morning" ticked.
    checkOut: override.checkOut ? showClock(override.checkOut).slice(0, 5) : '',
    nextDay: isNextDayTime(override.checkOut),
    lunch: typeof override.lunchMinutes === 'number' ? formatHM(override.lunchMinutes) : '',
    worked: typeof override.workedMinutes === 'number' ? formatHM(override.workedMinutes) : '',
    payFullDay: !!override.payFullDay,
    noExtra: !!override.noExtra,
    approveExtra: !!override.approveExtra,
    amount: typeof override.amount === 'number' ? String(override.amount) : '',
    note: override.note || '',
  };
}

/** Turns the form into an override; `error` names the first field that cannot be read. */
function overrideFrom(draft: Draft): { override: DayOverride; error?: string } {
  const override: DayOverride = {};
  if (draft.kind !== 'auto') override.kind = draft.kind;
  if (draft.checkIn.trim()) {
    const time = parseClock(draft.checkIn);
    if (!time) return { override, error: 'Arrived must be a time like 10:30 or 10:30 am.' };
    override.checkIn = time;
  }
  if (draft.checkOut.trim()) {
    const raw = draft.checkOut.trim();
    if (draft.nextDay) {
      // Next morning: a bare "6" or "6:00" means 6 am, not 6 pm.
      const time = /[ap]/i.test(raw) ? parseClock(raw) : parseClock(`${raw} am`) || parseClock(raw);
      if (!time || time >= '12:00') return { override, error: 'Next-morning leave must be a morning time like 6:00 am.' };
      override.checkOut = asNextDay(time);
    } else {
      const time = parseClock(raw);
      if (!time) return { override, error: 'Left must be a time like 21:10, 9:10 pm or 1:10 am.' };
      // Before 5 am is after midnight: the night shift ends on the next calendar day.
      override.checkOut = asNightLeave(time);
    }
  }
  if (draft.lunch.trim()) {
    const minutes = parseHM(draft.lunch);
    if (Number.isNaN(minutes)) return { override, error: 'Lunch must look like 1:00 or 0:45.' };
    override.lunchMinutes = minutes;
  }
  if (draft.worked.trim()) {
    const minutes = parseHM(draft.worked);
    if (Number.isNaN(minutes)) return { override, error: 'Worked must look like 9:00 or 8:30.' };
    override.workedMinutes = minutes;
  }
  if (draft.payFullDay) override.payFullDay = true;
  if (draft.noExtra) override.noExtra = true;
  if (draft.approveExtra) override.approveExtra = true;
  if (draft.amount.trim()) {
    const amount = Number(draft.amount);
    if (!Number.isFinite(amount) || amount < 0) return { override, error: 'Amount must be a number.' };
    override.amount = amount;
  }
  if (draft.note.trim()) override.note = draft.note.trim();
  return { override };
}

/** First punch of the day, for checking a typed leave time against. */
function machineIn(record?: AttendanceRecord): string | undefined {
  const punches = [...(record?.punches || [])].filter(Boolean).sort();
  return punches[0] || record?.checkIn || undefined;
}

const DayEditDialog: React.FC<DayEditDialogProps> = ({
  open,
  onOpenChange,
  employee,
  date,
  record,
  settings,
  onSaved,
}) => {
  const { userData } = useAuth();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setDraft(draftFrom(record?.dayOverride));
  }, [open, record]);

  const machine = useMemo(() => {
    if (!employee || !date) return null;
    return computeDay(employee, record ? { ...record, dayOverride: undefined } : undefined, date, settings);
  }, [employee, date, record, settings]);

  const parsed = overrideFrom(draft);
  const { override } = parsed;
  // The same arrival the engine will use: the typed one, else what the machine reading says.
  const inTime = override.checkIn || machine?.checkIn || machineIn(record);
  const timeError =
    override.checkOut && inTime && override.checkOut <= inTime
      ? `Left (${override.checkOut}) is before Arrived (${inTime}). Did you mean ${parseClock(`${override.checkOut}pm`) || 'pm'}? If they worked through the night, tick "Left next morning".`
      : undefined;
  const error = parsed.error || timeError;
  const preview = useMemo(() => {
    if (!employee || !date) return null;
    const base: AttendanceRecord = record || {
      id: `${employee.empCode}_${date}`,
      empCode: employee.empCode,
      employeeName: employee.name,
      date,
      hoursWorked: 0,
      status: 'incomplete',
      source: 'manual',
      punches: [],
    };
    return computeDay(employee, { ...base, dayOverride: override }, date, settings);
    // `override` is rebuilt every render; the draft is what actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee, date, record, settings, draft]);

  if (!employee || !date) return null;

  const hasExisting = !!record?.dayOverride;
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const title = parseDateKey(date).toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const save = async (clear = false) => {
    if (!clear && error) {
      toast({ title: 'Check the form', description: error, variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const empty = Object.keys(override).length === 0;
      await saveDayOverride({
        empCode: employee.empCode,
        employeeName: employee.name,
        date,
        override: clear || empty ? null : override,
        by: userData?.name || userData?.email || 'admin',
      });
      toast({ title: clear || empty ? 'Day reset to the machine times' : 'Day saved' });
      onSaved();
      onOpenChange(false);
    } catch (saveError) {
      toast({
        title: 'Could not save',
        description: saveError instanceof Error ? saveError.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const machineTimes = record?.punches?.length ? record.punches.join(', ') : 'nothing';

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {employee.name} · {title}
          </DialogTitle>
          <DialogDescription>
            Machine recorded: <span className="font-mono">{machineTimes}</span>. Leave a box empty
            to use what the machine recorded.
          </DialogDescription>
        </DialogHeader>

        {preview && (
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-gray-50 p-3 text-sm sm:grid-cols-6 dark:bg-gray-900/60">
            {[
              ['In shop', formatHM(preview.inShopMinutes)],
              ['Lunch', formatHM(preview.lunchMinutes)],
              ['Worked', formatHM(preview.workedMinutes)],
              [preview.calendar === 'work' ? 'Agreed' : 'Full day at', formatHM(preview.agreedMinutes)],
              [
                preview.extraMinutes > 0 ? 'Extra' : preview.shortMinutes > 0 ? 'Short' : 'Extra',
                preview.extraMinutes > 0
                  ? `+${formatHM(preview.extraMinutes)}`
                  : preview.shortMinutes > 0
                    ? `−${formatHM(preview.shortMinutes)}`
                    : '—',
              ],
              ['Pay', formatRupees(preview.total)],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-xs text-gray-500">{label}</p>
                <p className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{value}</p>
              </div>
            ))}
            {machine && Math.round(machine.total) !== Math.round(preview.total) && (
              <p className="col-span-3 text-xs text-gray-500 sm:col-span-6">
                By the machine alone this day pays {formatRupees(machine.total)}.
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 py-1 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label>This day is</Label>
            <Select value={draft.kind} onValueChange={(value) => set({ kind: value as Draft['kind'] })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">
                  As the calendar says ({machine?.calendar === 'work' ? 'working day' : machine?.holidayName || 'Sunday / holiday'})
                </SelectItem>
                <SelectItem value="work">A normal working day</SelectItem>
                <SelectItem value="holiday">A holiday (full day after {formatHM(settings.holidayFullDayMinutes || 360)})</SelectItem>
                <SelectItem value="leave">Leave — not paid</SelectItem>
                <SelectItem value="absent">Absent — not paid</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dayIn">Arrived</Label>
            <Input id="dayIn" inputMode="text" autoComplete="off" placeholder={machine?.checkIn || 'e.g. 10:30 am'} value={draft.checkIn} onChange={(e) => set({ checkIn: e.target.value })} />
            <p className="text-xs text-gray-500">
              Machine: {showClock(machine?.checkIn) || '—'}
              {override.checkIn && override.checkIn !== draft.checkIn ? ` · reads as ${showClock(override.checkIn)}` : ''}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dayOut">Left</Label>
            <Input id="dayOut" inputMode="text" autoComplete="off" placeholder={machine?.checkOut || 'e.g. 9:10 pm'} value={draft.checkOut} onChange={(e) => set({ checkOut: e.target.value })} />
            <p className="text-xs text-gray-500">
              Machine: {showClock(machine?.checkOut) || (machine?.openCheckIn ? 'no check-out' : '—')}
              {override.checkOut && override.checkOut !== draft.checkOut ? ` · reads as ${showClock(override.checkOut)}` : ''}
            </p>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={draft.nextDay} onCheckedChange={(checked) => set({ nextDay: checked === true })} />
              <span>Left next morning (worked through the night)</span>
            </label>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dayLunch">Lunch (h:mm)</Label>
            <Input id="dayLunch" inputMode="numeric" placeholder={machine ? formatHM(machine.lunchMinutes) : '1:00'} value={draft.lunch} onChange={(e) => set({ lunch: e.target.value })} />
            <p className="text-xs text-gray-500">Type 0:00 for no lunch.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dayWorked">Worked (h:mm)</Label>
            <Input id="dayWorked" inputMode="numeric" placeholder={machine ? formatHM(machine.workedMinutes) : '9:00'} value={draft.worked} onChange={(e) => set({ worked: e.target.value })} />
            <p className="text-xs text-gray-500">Overrides in shop minus lunch.</p>
          </div>

          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <Checkbox checked={draft.payFullDay} onCheckedChange={(checked) => set({ payFullDay: checked === true })} className="mt-0.5" />
            <span>
              <span className="font-medium">Pay the full day</span>
              <span className="block text-xs text-gray-500">However short it was. Extra hours are still added.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <Checkbox checked={draft.noExtra} onCheckedChange={(checked) => set({ noExtra: checked === true })} className="mt-0.5" />
            <span>
              <span className="font-medium">Don't pay extra hours for this day</span>
              <span className="block text-xs text-gray-500">The extra time still shows; it just earns ₹0.</span>
            </span>
          </label>
          {employee.extraNeedsApproval && (
            <label className="flex items-start gap-2 text-sm sm:col-span-2">
              <Checkbox checked={draft.approveExtra} onCheckedChange={(checked) => set({ approveExtra: checked === true })} className="mt-0.5" />
              <span>
                <span className="font-medium">Approve extra hours for this day</span>
                <span className="block text-xs text-gray-500">Extra time for this person pays only when you tick this.</span>
              </span>
            </label>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="dayAmount">Fixed amount for the day (₹)</Label>
            <Input id="dayAmount" type="number" inputMode="decimal" min="0" placeholder="calculated" value={draft.amount} onChange={(e) => set({ amount: e.target.value })} />
            <p className="text-xs text-gray-500">Beats every rule above.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dayNote">Note</Label>
            <Textarea id="dayNote" rows={2} placeholder="e.g. forgot to punch out, left at 9 pm" value={draft.note} onChange={(e) => set({ note: e.target.value })} />
          </div>
        </div>

        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <div>
            {hasExisting && (
              <Button variant="ghost" className="text-red-600 hover:text-red-700" disabled={saving} onClick={() => save(true)}>
                Remove my corrections
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button disabled={saving || !!error} onClick={() => save(false)}>
              {saving ? 'Saving…' : 'Save day'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default DayEditDialog;
