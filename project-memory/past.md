# PAST — History & Context

> This file records where the project came from and how it got to its current state.
> Read this to avoid repeating old mistakes and to understand WHY things are the way they are.

---

---

---

## Lesson (2026-10-16) — decimals and hidden deductions cost a week of wages

The old payroll showed "10.13" and "9.13" for a day of 10 h 08 m with an unpunched lunch quietly
removed, and paid daily-wage staff nothing for extra hours while a banner said overtime was
"already included (₹0 in total)". The owner could not check a single number, so nobody was paid.
**Show every deduction with its reason on the row, and show time as h:mm, never decimal hours.**
Also: a native `<input type="time">` silently dropped "21" in this browser — type times as text.

## Lesson (2026-09-10) — a "display mismatch" that was quietly deleting money

The report was mild: on Bill260 the balance in the bill's Payment Tracking panel did not match
the balance on the billing card. ₹5,071 outstanding on the card, the full ₹1,05,071 in the form.

The card was right. The form summed `bill.paymentRecords`, and that bill — like **295 of the
391 bills in this database** — has no such field: its ₹1,00,000 is recorded only as
`paidAmount`, from before payment tracking existed. `getPaymentRecords` was written precisely
to paper over that split, and every part of the app used it except the one form that edits
bills.

**The part that was not mild:** `PaymentModeInput` reports its totals to its parent in a mount
effect. Seeded with an empty list, it did not merely display ₹0 — it wrote ₹0 into the form's
`paidAmount`, set the balance to the full amount and the status to "unpaid". Pressing Update
Bill would have committed that, and a zeroed legacy bill looks exactly like a bill nobody ever
paid. There is no way afterwards to tell the two apart.

Two things to carry forward. **A component that both derives a value and reports it upward is
not a display — it is a writer**, and seeding it wrong is a write, not a rendering glitch. And
**when a field is optional in the data, the fallback belongs in one shared reader**; the moment
a second place reads the raw field, the two disagree, and the one that disagrees quietly is the
one that does the damage.

Also worth remembering: the fallback must live at the CALLER. Putting it inside
`PaymentModeInput` — "if the list is empty, use `currentPaidAmount`" — reads as the obvious
fix and is a trap, because an empty list is also the state one instant after the admin deletes
the last payment, and the component would resurrect it.

## Lesson (2026-09-09) — a loading flag that belongs to somebody else

Two of the three "this page is broken" symptoms on Income & Expenses were not layout at all.

**The Expenses tab was reporting "No Expense Entries · Total ₹0" while its own fetch was still
running**, directly beneath a summary card reading ₹74,005. It rendered the `loading` prop the
parent passes down — and that prop tracks the summary cards, which finish seconds earlier
because the tab additionally reads inventory, every staff member's attendance and the custom
expenses. An empty state is a claim. A component may only make it about data it has actually
finished loading itself, which means owning a fetch flag rather than borrowing one.

**And the bank statement's dates were a month and a day out, silently.** `XLSX.read(…,
{ cellDates: true })` had already converted "08/09/2026" into a Date — month-first, its
default — before the file's own carefully-documented day-first parser could look at it, and
then UTC getters on a local-midnight Date took one more day off in IST. Nothing failed; the
rows imported cleanly under the wrong dates, which is the worst way for a parser to be wrong.
Two rules came out of it: never let a spreadsheet library guess a date format the app has
already decided (`raw: true`, parse the text yourself), and never read a Date with UTC getters
unless it was BUILT in UTC — hence `toKeyUTC` for Excel serials and `toKeyLocal` for parsed
text, named so the next person cannot mix them by accident.

The related habit: **a stored display name is a snapshot, not a fact.** `attendanceRecords`
and `devicePunches` each freeze `employeeName` at write time, and a punch arrives carrying
only a PIN — so a new employee's first days, and everything written before a rename, keep
showing a number. Resolving the name from the ID at render time fixed months of past records
with nothing to migrate.

## 1. What this project is

**Swetha's Couture — Business Management System**
A web app for a tailoring / couture (boutique stitching) business. It manages the
full operational lifecycle of a custom-tailoring shop:

- Customers and their order history
- Custom stitching **Orders** (made-for person, category, measurements, design images, staff assignment, materials)
- **Billing / Invoicing** (the most mature, client-approved feature)
- **Inventory** of fabrics/materials
- **Staff** management, attendance, salary, and per-staff billing/cost rates
- **Income & Expenses** + **ROI / profitability analytics**
- **Appointments** and **Alterations**
- Reports

- **Built by:** Dream Team Services (the dev team — current operator email: thedreamteamconsultancy@gmail.com)
- **Client:** Swetha's Couture
- **Started:** ~mid 2024 (project ~1 year old as of June 2026)
- **Status when this memory was created:** Billing works well and the client is happy with it.
  The client has now asked to **complete the rest of the project**.

## 2. How it was built (origin story)

- The `package.json` name is `vite_react_shadcn_ts` and the original README is the
  generic Lovable/AI-scaffold template. This strongly indicates the project was
  **bootstrapped by an AI app builder (Lovable-style)** and then iterated on heavily by hand.
- Development was **highly iterative and bug-fix driven**, especially around Billing.
  There are **90+ markdown "fix log" files** in the repo root (e.g.
  `BILLING_DROPDOWN_SELECTION_BUG_FINAL_FIX.md`, `BILL_ID_INCREMENT_FIX_COMPLETE.md`,
  `WHATSAPP_COUNTRY_CODE_FIX.md`). Each documents one fix iteration. They are historical
  notes, **not** current architecture docs.
- Multiple "FINAL", "COMPLETE", "FINAL_FIX" suffixes on the same topic show features were
  fixed repeatedly. Treat these as archaeology, not gospel.

## 3. Legacy / duplicate artifacts to be aware of (tech debt left from iteration)

These exist in `src/` and can mislead. The **live** version is usually the plainly-named one
wired into `src/App.tsx`:

- Billing pages: `Billing.tsx` (LIVE) vs `Billing_New.tsx`, `Billing_fixed.tsx`, `Billing_backup.tsx` (stale copies)
- `ROIDashboard.tsx` (LIVE) vs `ROIDashboard_backup.tsx`, `ROIDashboard_broken.tsx`, `ROIDashboard_test.tsx`
- `Appointments.tsx` (LIVE) vs `Appointments_backup.tsx`
- `InventoryTableView.tsx` vs `InventoryTableView_Fixed.tsx`
- `OrderItemCard.tsx` vs `OrderItemCard_New.tsx`
- Design canvas variants: `DesignCanvas.tsx`, `TestDesignCanvas.tsx`, `ToolDesignCanvas.tsx`
- Root-level throwaway debug scripts: `debug-pdf-serial-numbers.js`, `test-pdf-*.js`,
  `test-sequential-ids.js`, etc. (not part of the build)

> **Lesson:** Before editing a feature, confirm which file is actually imported in `App.tsx`
> / the routing, so you don't fix a dead copy.

## 4. Hard-won knowledge from past fixes (recurring themes)

- **Bill numbering:** Bills use a sequential human ID (`Bill001`, `Bill002`, …) generated by
  `generateBillId()` in `src/utils/billingUtils.ts`. It scans all bills, fills the first gap
  from 1. This was the subject of many "increment fix" logs — be careful changing it.
- **Dates are stored inconsistently** (Firestore Timestamp vs string vs `{seconds,nanoseconds}`).
  `formatBillDate()` / `formatDateForDisplay()` in `billingUtils.ts` normalize them. There is
  even a dedicated `/date-format-fixer` admin page and `fixDateFormats.ts` utility to repair data.
- **Duplicate bills** were a real data problem → `fixDuplicateBills.ts` + `/duplicate-bill-fixer` page exist.
- **Two bill data shapes coexist:** legacy `items: BillItem[]` and newer
  `products: Product[]` (Product → Description grouping). PDF/HTML generation handles BOTH.
  Don't drop the legacy path without a migration.
- **Bill schema migration:** `billMigration.ts` + `/billing-migration` page + `scripts/migrate-bills.js`.
- PDF/invoice generation is **DOM-string → html2canvas → jsPDF** (client-side), with lots of
  inline-styled HTML in `billingUtils.ts`. Serial-number visibility in the PDF was a repeated bug.
- Payment screenshots upload to **Cloudinary** (unsigned preset), not Firebase Storage. Required
  env vars or the feature silently breaks (see `CLOUDINARY_SETUP_*` logs).
- WhatsApp sharing builds `wa.me` links; **country code** handling caused repeated bugs.

## 5. Recent direction (from git history at memory creation)

Last commits were broad UI polish passes: **dark mode** fixes across the whole app (77 files),
mobile billing form layout, realtime stock, and various billing UI/UX fixes. So the most recent
energy went into **theming + mobile responsiveness**, on top of a working billing core.
