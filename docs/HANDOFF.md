# Handoff: read this first

Swetha's Couture — tailoring shop admin app + public site. React/Vite/TS/shadcn, Firebase, Vercel.
Deep project knowledge lives in `project-memory/` (present/past/future).

This file holds the working state between chats, so a new chat never needs the old one. The working rules (workflows, ultracode, effort, new chat or continue) live in `~/.claude/CLAUDE.md`, not here.

- **At the start of a chat:** read this file, then do the first open item under "Next steps", unless the user asks for something else.
- **At the end of a task:** update "State", "Next steps" and "Last updated".

Last updated: 2026-11-15 (night-shift fix pushed and LIVE (index-D97YVuAt.js))

## State

- **2026-12-04 night, client call (Nalini ₹12,000):** monthly day value = salary ÷ days in the
  month (12,000 ÷ 30 = ₹400; was ÷ working days = ₹445); Sundays/holidays paid inside the salary
  only when the person worked within 6 days before and after (`unpayIdleOffDays`, dayPay.ts).
  New per-person ticks in Edit pay: "Lunch is part of the agreed hours" (`lunchIsPaid`) and
  "Pay extra time only when I approve it" (`extraNeedsApproval`); day editor "Approve extra
  hours for this day" (`dayOverride.approveExtra`); waiting extra shows in blue. Owner must set
  Nalini: agreed 10:30 (10:00–8:30) + both ticks. Tests 79 + 66 + 33 pass.

- **2026-12-04 morning-leave night shift (f40ea12, LIVE 2026-12-04, index-BRykoiUV.js; origin now names `swethacoutures@`, push works from this PC):** client call
  3 Dec: 08:00–14:00, 15:00–06:00 next morning was paid as 8–2 only (06:00 is after the 05:00 line,
  so it opened the next day). Now `moveMorningLeaves` (punchFolding.ts, read time) moves a first
  punch before 08:00 onto the previous day when both days have odd punches; `fetchRecords` reads
  one day before the range. Day editor has "Left next morning"; RecordEditDialog: leave < arrival
  = next day. Tests: test-night 33 pass. Open: client's ₹20–30 gap between two boys with the same
  times = most likely the 15-min extra-time minimum (owner's 2026-10-16 rule); need names + date.

- **2026-11-15 night-shift fix (LIVE, 745e207):** a punch before 05:00 now closes the
  PREVIOUS work day, stored as '25:10' (`toWorkDay` in `punchFolding.ts` + same rule in
  `api/_deviceIngest.ts`). Old records saved on the wrong day are moved back when read
  (`moveNightPunches` in `fetchRecords`, reads 1 extra day; no DB writes; hand-edited days left
  alone). Shown as "01:10 (next day)"; day editor takes "1:10 am" as a leave time. Tests:
  `scripts/test-night.ts` (24). Live-data check not done (admin-key read was blocked).

- **Branch and last commit:** `main` = `origin/main` at `045243d` (payroll rebuild), pushed by the owner;
  Vercel deployed it (live `index-lmFHcHl2.js` = local build). Live Payroll, week 5–11 Oct:
  sahail ₹8,219, Srinu ₹5,165, total ₹47,813, 9 days to check — matches the hand sheet. Read-only check.
- **Done:** payroll redesign per `docs/superpowers/specs/2026-10-16-payroll-redesign.md`:
  `src/utils/attendance/dayPay.ts` engine; Payroll (Day/Week/Month/From–To, weekly/monthly filter,
  days-to-check), employee page with every day + Edit pay, day editor, holidays, bonus/deduction on
  payments, Records tab in h:mm. Owner guide: `docs/PAYROLL_GUIDE.md`.
- **Checked:** `npm run test:salary` (79 + 57 pass), `npm run build` OK, real data in owner's
  Chrome at localhost:8080 — week 5–11 Oct matches the hand sheet (sahail ₹8,219, Srinu ₹5,165);
  390 px light/dark, no horizontal scroll. Nothing was saved to the live database while testing.
- **How to run:** `npx vite --host 127.0.0.1 --port 8080` (never the config's `::` host). App uses
  LIVE Firebase; owner signs in in their own Chrome ("Browser 2"); never type the password.

## Next steps (in order)

| # | Step | Ultracode? | Effort |
|---|---|---|---|
| 0 | Check a real past-midnight day on Payroll | No | Medium |
| 1 | Owner sets per-person "lunch if not punched" (Srinu, Bhavani, Nallini, Lakshmi), festival holidays, weekly/monthly — in the app, no code | No | — |

**Message for the next chat:** none — step 1 is the owner's own work in the app.

## Waiting on the client or the user

- [NEED: real lunch per person for staff who never punch for lunch — default 1:00]
- [NEED: festival holiday dates]

## Decisions (and why)

- 2026-11-15: work day starts 05:00 (nobody starts before 5 am); after-midnight times stored as
  24:xx–28:xx so sorting and minute maths need no other change. Why: owner reported a 1 am
  punch-out counted as the next day's check-in.

- 2026-10-16: short day cut by the minute; extra at day pay ÷ agreed hours, <15 min ignored;
  lunch-if-not-punched per employee (only on visits > 5 h); monthly salary covers Sundays/holidays
  and working one pays an extra day; holiday full day after 6 h. Why: owner's answers.
- 2026-10-16: every value overridable per day (`dayOverride`), logged, raw punches untouched.
- 2026-10-16: guessed days (odd punches) are flagged only when the guess leaves someone short —
  15 flags a week was too many to act on; 9 real ones remain for 5–11 Oct.
- 2026-10-16: defaults — daily-wage staff settled weekly, salaried monthly (owner: "just implement").

## Gotchas

- `settings/attendance` in production still says 8 h; each employee's own 9/10 h wins, so it
  only matters for someone with no agreed hours set.
- Native `<input type="time">` dropped "21" in the owner's Chrome — times are text, parsed by `parseClock`.
- Three Chrome browsers are connected. On 2026-10-16 only "Browser 1" was signed in as Swetha (owner
  confirmed it's theirs); 2 and 3 showed the sign-in page. Never press Sign In or type the password.
- This PC's git login (dreamteamservicespvt) can't push to `swethacoutures/swethacoutures` (403);
  the owner pushes, or adds that account as a collaborator.
- Pre-existing `tsc` errors in `ROIDashboard_backup.tsx` and `Dashboard.tsx:274`, and a lint error in
  `PunchesTab.tsx:279`, are not from this work.
