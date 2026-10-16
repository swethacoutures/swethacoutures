/**
 * Choosing the days a payroll covers: one day, a Monday–Sunday week, a calendar month, or
 * any From–To range. The arrows step by the same unit, so "last week" is one tap.
 */
import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { addDays, dateKeyOf, parseDateKey } from '@/utils/attendance/dayPay';

export type PeriodMode = 'day' | 'week' | 'month' | 'custom';

export interface Period {
  mode: PeriodMode;
  start: string;
  end: string;
}

const MODES: { value: PeriodMode; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'custom', label: 'From – To' },
];

/** The period of a given kind that contains `anchor`. Weeks run Monday to Sunday. */
export function periodFor(mode: PeriodMode, anchor: string): Period {
  const date = parseDateKey(anchor);
  if (mode === 'day') return { mode, start: anchor, end: anchor };
  if (mode === 'week') {
    const back = (date.getDay() + 6) % 7; // Monday = 0
    const start = addDays(anchor, -back);
    return { mode, start, end: addDays(start, 6) };
  }
  if (mode === 'month') {
    return {
      mode,
      start: dateKeyOf(new Date(date.getFullYear(), date.getMonth(), 1)),
      end: dateKeyOf(new Date(date.getFullYear(), date.getMonth() + 1, 0)),
    };
  }
  return { mode, start: anchor, end: anchor };
}

export function shiftPeriod(period: Period, delta: number): Period {
  if (period.mode === 'day') return periodFor('day', addDays(period.start, delta));
  if (period.mode === 'week') return periodFor('week', addDays(period.start, 7 * delta));
  if (period.mode === 'month') {
    const date = parseDateKey(period.start);
    return periodFor('month', dateKeyOf(new Date(date.getFullYear(), date.getMonth() + delta, 1)));
  }
  const length =
    Math.round((parseDateKey(period.end).getTime() - parseDateKey(period.start).getTime()) / 86400000) + 1;
  return {
    mode: 'custom',
    start: addDays(period.start, length * delta),
    end: addDays(period.end, length * delta),
  };
}

const fmt = (key: string, options: Intl.DateTimeFormatOptions) =>
  parseDateKey(key).toLocaleDateString('en-IN', options);

/** 'Mon 5 Oct – Sun 11 Oct 2026', 'October 2026', 'Thu 15 Oct 2026'. */
export function periodLabel(period: Period): string {
  if (period.mode === 'month') return fmt(period.start, { month: 'long', year: 'numeric' });
  if (period.start === period.end) {
    return fmt(period.start, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }
  return `${fmt(period.start, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(
    period.end,
    { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }
  )}`;
}

interface PeriodPickerProps {
  value: Period;
  onChange: (period: Period) => void;
}

const PeriodPicker: React.FC<PeriodPickerProps> = ({ value, onChange }) => {
  const anchor = value.mode === 'custom' ? value.end : value.start;

  return (
    <div className="flex flex-col gap-2">
      <div
        role="radiogroup"
        aria-label="Period"
        className="inline-flex w-full rounded-lg border border-gray-200 bg-gray-50 p-1 sm:w-auto dark:border-gray-800 dark:bg-gray-900"
      >
        {MODES.map((mode) => (
          <button
            key={mode.value}
            type="button"
            role="radio"
            aria-checked={value.mode === mode.value}
            onClick={() =>
              onChange(
                mode.value === 'custom'
                  ? { mode: 'custom', start: value.start, end: value.end }
                  : periodFor(mode.value, anchor)
              )
            }
            className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:flex-none ${
              value.mode === mode.value
                ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-800 dark:text-gray-100'
                : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'
            }`}
          >
            {mode.label}
          </button>
        ))}
      </div>

      <div className={`flex items-center gap-2 ${value.mode === 'custom' ? 'flex-wrap' : ''}`}>
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous"
          onClick={() => onChange(shiftPeriod(value, -1))}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>

        {value.mode === 'custom' ? (
          <div className={`flex items-center gap-2 ${value.mode === 'custom' ? 'flex-wrap' : ''}`}>
            <Input
              type="date"
              aria-label="From"
              className="w-auto"
              value={value.start}
              max={value.end}
              onChange={(event) => event.target.value && onChange({ ...value, start: event.target.value })}
            />
            <span className="text-sm text-gray-500">to</span>
            <Input
              type="date"
              aria-label="To"
              className="w-auto"
              value={value.end}
              min={value.start}
              onChange={(event) => event.target.value && onChange({ ...value, end: event.target.value })}
            />
          </div>
        ) : (
          <label className="relative min-w-0 flex-1 sm:flex-none">
            <span className="block truncate rounded-md sm:min-w-[12rem] border border-gray-200 px-3 py-2 text-center text-sm font-semibold text-gray-900 dark:border-gray-800 dark:text-gray-100">
              {periodLabel(value)}
            </span>
            {/* The label is the button: tapping it opens the browser's own date/month picker. */}
            <input
              type={value.mode === 'month' ? 'month' : 'date'}
              aria-label={value.mode === 'month' ? 'Choose month' : value.mode === 'week' ? 'Choose a day in the week' : 'Choose day'}
              className="absolute inset-0 cursor-pointer opacity-0"
              onClick={(event) => {
                // An invisible date input only opens its calendar from the icon; ask for it.
                try {
                  event.currentTarget.showPicker?.();
                } catch {
                  /* older browsers: the focused input still accepts typing */
                }
              }}
              value={value.mode === 'month' ? value.start.slice(0, 7) : value.start}
              onChange={(event) => {
                const picked = event.target.value;
                if (!picked) return;
                onChange(periodFor(value.mode, value.mode === 'month' ? `${picked}-01` : picked));
              }}
            />
          </label>
        )}

        <Button
          variant="outline"
          size="icon"
          aria-label="Next"
          onClick={() => onChange(shiftPeriod(value, 1))}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
};

export default PeriodPicker;
