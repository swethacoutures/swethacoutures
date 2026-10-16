# Handoff: read this first

Swetha's Couture — tailoring shop admin app + public site. React/Vite/TS/shadcn, Firebase, Vercel.
Deep project knowledge lives in `project-memory/` (present/past/future).

This file holds the working state between chats, so a new chat never needs the old one. The working rules (workflows, ultracode, effort, new chat or continue) live in `~/.claude/CLAUDE.md`, not here.

- **At the start of a chat:** read this file, then do the first open item under "Next steps", unless the user asks for something else.
- **At the end of a task:** update "State", "Next steps" and "Last updated".

Last updated: 2026-10-16 (payroll redesign designed and agreed; build not started)

## State

- **Branch and last commit:** `main`, clean before this session (bae4f29). Spec + this file committed.
- **Done:** live Payroll reviewed in Chrome as the owner; problems confirmed; 4 pay decisions taken
  by the owner; spec written: `docs/superpowers/specs/2026-10-16-payroll-redesign.md`.
- **Urgent context:** last week's (5–11 Oct) salaries were NOT paid because payroll was unreadable.
  A draft week sheet with the new rules was given to the owner (daily staff total ₹41,506).
- **How to run and check it:** `npm run build`, `npm run test:salary`. App uses LIVE Firebase —
  owner signs in in their own Chrome ("Browser 2" in claude-in-chrome); never type the password.

## Next steps (in order)

| # | Step | Ultracode? | Effort |
|---|---|---|---|
| 1 | Build the payroll redesign per the spec (writing-plans → build; pure `dayPay.ts` with TDD first, then Payroll screen with Day/Week/Month/From–To, employee page, day editor, holidays, h:mm everywhere, Records tab aligned) | No | Extra high |
| 2 | Verify in owner's Chrome with real data (week 5–11 Oct must match the draft sheet), screenshots 390/1440 light+dark, then write the layperson "how to use" guide (update `docs/ATTENDANCE_GUIDE.md`) | No | High |

**Message for the next chat:** `Read docs/HANDOFF.md and do Next step 1 (payroll redesign build).`

## Waiting on the client or the user

- [NEED: who is paid weekly and who monthly — default: daily-wage staff weekly, monthly staff monthly]
- [NEED: per-employee "lunch if not punched" for Srinu, Bhavani, Nallini, Y.Lakshmi — default 60 min]
- [NEED: festival holiday dates for the year]

## Decisions (and why)

- 2026-10-16: short day cut by the minute; extra hours at day pay ÷ agreed hours, <15 min ignored;
  lunch-if-not-punched per employee; monthly salary covers Sundays/holidays and working one pays an
  extra day; holiday full day after 6 h (editable). Why: owner's answers.
- 2026-10-16: every computed value overridable per day by admin, logged, raw punches untouched.
  Why: owner wants "full freedom".

## Gotchas

- `settings/attendance` in production still says 8 h, 09:00–18:00 — wrong for this shop; fix in the build.
- Records with one punch have `status: 'incomplete'` but used to count as a paid day for daily staff.
- 3-punch days (lunch-out without lunch-in) are common — treat as "lunch not punched", flag it.
- Two Chrome browsers are connected (owner's laptop = "Browser 2", a friend's = "Browser 1"). Use Browser 2.
