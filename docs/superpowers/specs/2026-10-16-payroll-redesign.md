# Payroll redesign — clear hours, extra pay, holidays, weekly/monthly, full admin control

Date: 2026-10-16 · Status: **design agreed with owner, mockup awaiting "yes"** · Money logic: build at Extra-high effort.

## Why (owner's complaint, checked live on 2026-10-16)

- Hours shown as decimals ("10.13", "2.87") — nobody can read 2.87 as 2 h 52 m.
- A hidden 60-min lunch is subtracted on days with no lunch punch (Srinu 15 Oct: 11:04→21:12
  shows 10.13 then 9.13 with no explanation on screen).
- Shop rules say 8 h, 09:00–18:00; employees are set to 9/10 h and the shop runs ~10:00–21:00.
- Daily-wage staff (7 of 10) are never paid extra hours ("flat daily wage, nothing extra is
  added"). Week 5–11 Oct: sahail 13:55, Sapun 13:22, samsheer 10:36 extra — unpaid.
- Monthly staff shown as "66.59 / 216" and paid ₹3,699 mid-month — meaningless to the owner.
- Single-punch days (no check-out) count as "present" for daily pay.
- No holiday list, no "holiday counts full after 6 h", no weekly pay, no date range, no
  per-employee drill-down, almost nothing editable from Payroll.
- Result: last week's salaries were not paid.

## Owner's decisions (2026-10-16)

1. **Short day:** cut only the missing time, by the minute. Admin can mark any day "pay full day".
2. **Extra hours:** same hourly rate = day pay ÷ agreed hours (₹1000 ÷ 9 h = ₹111/h).
   Extra under 15 min ignored (threshold editable). Rate editable per employee.
3. **Lunch with no lunch punch:** per-employee setting ("lunch if not punched", e.g. 60 or 0 min).
   Always shown on the day as "− 1:00 lunch (not punched)" or "− 0:57 lunch 14:03→15:00".
4. **Monthly staff:** salary covers Sundays and declared holidays. Working one pays an extra day
   (full day if worked ≥ holiday-full-day hours, otherwise pro-rata).
5. Sunday = weekly holiday. Festivals are declared as holiday dates by the admin.
   On a holiday, **6 h (editable) = a full day's pay**; less is pro-rata.
6. Pay cycle per employee: **weekly** or **monthly**.

## Pay rules (one pure function per day — `src/utils/attendance/dayPay.ts`)

Per employee: `payType` (daily | monthly), `rate` (₹/day or ₹/month), `agreedMinutes` (e.g. 540),
`lunchIfNotPunchedMinutes`, `extraRatePerHour` (default = day pay ÷ agreed hours),
`payCycle` (weekly | monthly), `holidayFullDayMinutes` (default from shop rules, 360).

Day pay for monthly staff uses day value = monthly salary ÷ working days in that month
(Sundays/holidays excluded); a missed working day deducts one day value, a short day deducts
the missing minutes, Sundays/holidays inside the salary are paid.

For each day:
- **In shop** = first punch → last punch.
- **Lunch** = real gap when punched (2nd→3rd punch, ≥ min break) else the employee's
  "lunch if not punched". 3 punches = lunch not punched (flag).
- **Worked** = in shop − lunch.
- Working day: **day pay** = rate × min(worked, agreed)/agreed; **extra** = worked − agreed
  (if ≥ threshold) × extra rate.
- Holiday (Sunday / declared): **holiday pay** = day rate × min(1, worked / holiday full day).
  Monthly staff get this on top of salary.
- No check-out: ₹0 and a red "Fix" flag until the admin enters the out time.
- **Every value can be overridden per day by the admin** (in, out, lunch, worked, extra on/off,
  "pay full day", "mark holiday", "mark leave/absent", ₹ amount, note). Overrides are shown
  with a badge and logged to the activity log. Raw punches are never rewritten.

Period lines (editable in payroll): **bonus, deduction, advance taken**, note.
Payable = Σ day pay + Σ extra + Σ holiday pay + bonus − deduction − advance − already settled.

## Screens

### Payroll (main screen) — mockup for approval

```
Payroll   [ Day | Week | Month | From–To ]   ◀  Mon 5 Oct – Sun 11 Oct 2026  ▶
          Pay cycle: [All] [Weekly] [Monthly]                    Holidays · Rules · Excel

 Total to pay ₹41,506      Paid ₹0      Still to pay ₹41,506      ⚠ 1 day needs fixing

 Employee        Agreed     Days    Worked     Extra      Day pay   Extra pay  Total    
 sahail  #2      9:00/day   6 + 1☀  64:01     +13:55     ₹6,683    ₹1,547     ₹8,230  [Pay]
 Srinu   #9      9:00/day   5       46:39     +1:29      ₹5,000    ₹165       ₹5,165  [Pay]
                            ⚠ 6 Oct: no check-out — Fix
 Bhavani #5      10:00/day  monthly salary — shown as this week's share …
```
(☀ = worked a holiday/Sunday. Hours always h:mm. Clicking a row opens the employee.)

### Employee page (click any name)

```
Srinu #9 · Daily ₹1,000 for 9:00 · Extra ₹111/h · Lunch if not punched 1:00 · Weekly   [Edit pay]
 Date        In     Out    In shop  Lunch           Worked  Agreed  Extra/Short  Pay      
 Mon 5 Oct   11:22  21:22  10:00    −1:00 not punched 9:00   9:00    —            ₹1,000  ✎
 Tue 6 Oct   11:01  ?      —        —               —       9:00    ⚠ no out     ₹0      Fix
 Fri 9 Oct   11:03  22:06  11:03    −1:00 not punched 10:03  9:00    +1:03 ₹117   ₹1,117  ✎
 Sun 11 Oct  —      —      Holiday                                                 —
 Totals: 5 days · worked 46:39 · extra 1:29 · ₹5,165     Bonus [ ] Deduction [ ] Advance [ ]
```
✎ opens a day editor with every field above plus "pay full day / holiday / leave / ₹ override".

### Holidays
Calendar list: Sundays automatic; "Add holiday" (date + name, e.g. Diwali). Editable/removable.

### Records tab
Same h:mm columns (In shop, Lunch, Worked, Agreed, Extra/Short) so it matches Payroll.

## Data changes (additive only — no existing data rewritten)

- `attendanceEmployees` + `staff`: `payCycle`, `lunchIfNotPunchedMinutes`, `extraRatePerHour?`,
  `holidayFullDayMinutes?`, `extraMinThresholdMinutes?` (defaults applied in code).
- `attendanceRecords`: optional `override` object (inLunch, worked, payFullDay, dayType
  'holiday'|'leave'|'absent', amount, extraApproved, note, by, at).
- `settings/attendance`: fix office hours to the real shop, `holidayFullDayMinutes: 360`,
  `extraMinThresholdMinutes: 15`; new `holidays` collection `{date, name}`.
- `salarySettlements`: add `bonus`, `deduction`, `advance` fields.

## Tests (scripts/test-salary.ts, extended)
Worked examples from real data above (Srinu 9 Oct = ₹1,117; sahail week = ₹8,230; samsheer
9 Oct short 4:36 = ₹489; Sunday 4:06 of 6:00 = ₹683; no check-out = ₹0 + flag; monthly
₹12,000 with Sunday paid; overrides win).
