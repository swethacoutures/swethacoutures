/**
 * The shop's declared holidays — festivals and closures. Sundays need no entry.
 *
 * A holiday is not deducted from a monthly salary, and anyone who works on it is paid
 * holiday pay (a full day after the "full day after" hours in Working rules).
 */
import React, { useEffect, useState } from 'react';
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
import { Plus, Trash2 } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { saveAttendanceSettings } from '@/utils/attendance/attendanceStore';
import { parseDateKey } from '@/utils/attendance/dayPay';
import type { AttendanceSettings, ShopHoliday } from '@/utils/attendance/types';

interface HolidaysDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AttendanceSettings;
  onSaved: (settings: AttendanceSettings) => void;
}

const HolidaysDialog: React.FC<HolidaysDialogProps> = ({ open, onOpenChange, settings, onSaved }) => {
  const { userData } = useAuth();
  const [holidays, setHolidays] = useState<ShopHoliday[]>([]);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setHolidays([...(settings.holidays || [])].sort((a, b) => a.date.localeCompare(b.date)));
      setDate('');
      setName('');
    }
  }, [open, settings]);

  const add = () => {
    if (!date) {
      toast({ title: 'Pick a date', variant: 'destructive' });
      return;
    }
    if (holidays.some((holiday) => holiday.date === date)) {
      toast({ title: 'That date is already a holiday', variant: 'destructive' });
      return;
    }
    setHolidays((current) =>
      [...current, { date, name: name.trim() || 'Holiday' }].sort((a, b) => a.date.localeCompare(b.date))
    );
    setDate('');
    setName('');
  };

  const save = async () => {
    setSaving(true);
    try {
      const next = { ...settings, holidays };
      await saveAttendanceSettings(next, userData?.name || userData?.email || 'admin');
      toast({ title: 'Holidays saved', description: 'Payroll has been recalculated.' });
      onSaved(next);
      onOpenChange(false);
    } catch (error) {
      toast({
        title: 'Could not save',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Holidays</DialogTitle>
          <DialogDescription>
            Sundays are holidays automatically. Add festivals and days the shop is closed. Anyone
            who works on a holiday gets a full day's pay after{' '}
            {((settings.holidayFullDayMinutes ?? 360) / 60)} hours.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="holidayDate">Date</Label>
            <Input id="holidayDate" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="holidayName">Name</Label>
            <Input
              id="holidayName"
              placeholder="e.g. Diwali"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
          </div>
          <Button type="button" variant="outline" onClick={add}>
            <Plus className="mr-1 h-4 w-4" />
            Add
          </Button>
        </div>

        <div className="flex flex-col divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
          {holidays.length === 0 ? (
            <p className="p-4 text-center text-sm text-gray-500">No festival holidays added yet.</p>
          ) : (
            holidays.map((holiday) => (
              <div key={holiday.date} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">{holiday.name}</p>
                  <p className="text-xs text-gray-500">
                    {parseDateKey(holiday.date).toLocaleDateString('en-IN', {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                      year: 'numeric',
                    })}
                  </p>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-red-600 hover:text-red-700"
                  aria-label={`Remove ${holiday.name}`}
                  onClick={() => setHolidays((current) => current.filter((entry) => entry.date !== holiday.date))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={save}>
            {saving ? 'Saving…' : 'Save holidays'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default HolidaysDialog;
