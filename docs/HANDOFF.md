# Handoff: read this first

Swetha's Couture — tailoring shop admin app + public site. React/Vite/TS/shadcn, Firebase, Vercel.
Deep project knowledge lives in `project-memory/` (present/past/future).

This file holds the working state between chats, so a new chat never needs the old one. The working rules (workflows, ultracode, effort, new chat or continue) live in `~/.claude/CLAUDE.md`, not here.

- **At the start of a chat:** read this file, then do the first open item under "Next steps", unless the user asks for something else.
- **At the end of a task:** update "State", "Next steps" and "Last updated".

Last updated: 2026-10-16 (payroll rebuilt, tested on real data at localhost, committed; NOT deployed)

## State

- **Branch and last commit:** `main`, local commits only (payroll rebuild + docs). Nothing pushed.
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
| 1 | Owner says "deploy": push `main` so Vercel deploys; then open Payroll on the live site and confirm last week's totals | No | Medium |
| 2 | Owner sets per-person "lunch if not punched" (Srinu, Bhavani, Nallini, Lakshmi), festival holidays, weekly/monthly — in the app, no code | No | — |

**Message for the next chat:** `Read docs/HANDOFF.md and do Next step 1 (deploy the payroll rebuild).`

## Waiting on the client or the user

- [NEED: OK to deploy (push to GitHub → Vercel)]
- [NEED: real lunch per person for staff who never punch for lunch — default 1:00]
- [NEED: festival holiday dates]

## Decisions (and why)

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
- Two Chrome browsers are connected (owner's laptop = "Browser 2", a friend's = "Browser 1").
- Pre-existing `tsc` errors in `ROIDashboard_backup.tsx` and `Dashboard.tsx:274`, and a lint error in
  `PunchesTab.tsx:279`, are not from this work.
