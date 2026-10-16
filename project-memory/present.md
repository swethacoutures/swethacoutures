# PRESENT — Current State of the System

> Snapshot of how the app is built and what exists RIGHT NOW.
> Last verified: 2026-10-16.

## 0aaaaaaa. 2026-10-16 — payroll is day-by-day, in h:mm, and every day is editable

- **🔴 `utils/attendance/dayPay.ts` is the ONLY place pay is decided.** `computeDay` turns one
  person's day into in shop / lunch / worked / agreed / extra / short / ₹ with the reason for
  each; `computePeriod` sums any range. `calculateSalary` (dashboard panel, Employees page,
  pay dialog) is now a summary of it — do not add a second definition anywhere.
- **Owner's rules:** short day cut by the minute; extra (≥ `extraMinMinutes`, 15) at day pay ÷
  agreed hours (or `extraRatePerHour`); lunch = real punched gap, else the person's
  `lunchIfNotPunchedMinutes`, only on a visit > 5 h; Sunday/`settings.holidays` worked = full
  day after `holidayFullDayMinutes` (360), pro-rata below; monthly salary ÷ working days in
  that month, holidays inside the salary, holiday work on top.
- **Admin corrections live in `attendanceRecords.dayOverride`** (times, lunch, worked, kind,
  payFullDay, noExtra, amount, note) — merged over the punches, never replacing them, and the
  device ingest's merge writes leave it alone. `saveDayOverride` creates a day if none exists.
- **A leave time before arrival is refused**, not wrapped past midnight (that paid 21 h for a
  typed "09:10"). Times are typed as text and read by `parseClock` ("9:10 pm", "2110").
- **Guessed readings** (odd punches, repeat presses) carry a quiet `hint`; they only become a
  "check this day" flag when the guess leaves the person short.
- **Settlements** take `bonus` / `deduction`; `earningsCovered = amount − bonus + deduction` is
  what counts against earnings. Per-person `payCycle` (weekly/monthly) filters Payroll.
- Payroll screen: Day/Week/Month/From–To (`PeriodPicker`), click a name → `EmployeePayDialog`
  (every day + Edit pay), `DayEditDialog`, `HolidaysDialog`. Owner guide: `docs/PAYROLL_GUIDE.md`.
- Tests: `npm run test:salary` runs both suites (79 + 57) on the shop's real punches.

## 0aaaaaa. 2026-09-10 — the bill form must not read `paymentRecords` raw

- **🔴 Most bills have no `paymentRecords` array. 295 of 391.** Their money is stored only as
  `paidAmount` (+ sometimes `totalCashReceived` / `totalOnlineReceived`). Anything that treats
  the records array as the source of truth will report those bills as unpaid.
- **`getPaymentRecords(bill)` in `billingUtils` is the only correct way to read what a bill has
  been paid**: real records when they exist, one synthesised from `paidAmount` when they do
  not. `BillPaymentDialog` and the income tab use it; `BillFormAdvanced` now does too. Reading
  `bill.paymentRecords` directly is the bug, not the shortcut.
- **`PaymentModeInput` owns the paid amount once mounted.** It derives its totals from the
  records it was given and pushes them to the parent in a mount effect, so seeding it with an
  empty list actively zeroes `paidAmount`, `balance` and `status` in the parent's form state —
  which the next Save persists. Its `currentPaidAmount` prop is intentionally unused; seeding
  is the caller's job (falling back to it would undo a deliberate deletion of the last record).
- **Saving a legacy bill upgrades it in place** — the synthesised record is written, since the
  save path includes `paymentRecords` only when non-empty. A record synthesised with no
  cash/online split is typed `cash`, which is an assumption, not a fact.

## 0aaaaa. 2026-09-09 — finance on a phone, bank-import matching, employee IDs

- **`ui/date-picker.tsx` closes the calendar when the mouse leaves it**, after a 300 ms
  grace that re-entering cancels. Gated on `(hover: hover) and (pointer: fine)` — on touch,
  a leave fires the instant a finger lifts. The trigger button counts as part of the panel.
  Every screen using `DatePicker` gets this.
- **Income & Expenses is built for a phone now.** Summary cards are 2-up; the lists have no
  nested scroller below `sm` (a 20-row "show more" instead of `h-96 overflow-y-auto`); each
  entry is a card with its amount and buttons on their own strip. `ExpensesTab` rows had no
  responsive markup at all before this.
- **🔴 Each finance tab tracks its OWN fetch (`fetching`), not the page's `loading` prop.**
  The prop belongs to the summary cards, which finish first; trusting it made the Expenses
  tab announce "No Expense Entries · Total ₹0" for about three seconds under a card saying
  ₹74,005. The skeleton now shows until the tab itself has an answer.
- **`utils/bankStatementMatch.ts` is the memory behind the bank import.** It indexes bill
  payments, income and expenses for duplicate detection (amount + date within 2 days, since a
  UPI collection settles the next working day) and learns category choices from narration
  words. The import writes the narration into `notes`, which is what makes the learning
  compound month over month. `BankStatementImport` reads all three collections once per file,
  flags and unticks matches under a default-on checkbox, and pre-fills each category with its
  reason stated beside it.
- **🔴 `parseBankStatement` must NOT use `cellDates`.** SheetJS reads a CSV's "08/09/2026"
  month-first, so an Indian statement's 8 September became 9 August, and UTC getters took a
  further day off in IST. `raw: true` keeps the text so `parseStatementDate` (day-first, as
  documented) actually runs. `toKeyUTC` is for Excel serials, `toKeyLocal` for parsed text —
  mixing them is what caused the off-by-one.
- **Employees (`/employees`) list in fingerprint-ID order, with `#<id>` on each row**, numeric
  compare, unassigned last. `attendanceStore.fetchEmployees` sorts by code too, so the
  Attendance tab agrees. Search matches the ID as well.
- **Add Employee has a `saving` state**: both buttons disabled, "Adding…", `handleSubmit`
  guarded against re-entry, and the dialog cannot be dismissed mid-write. This is what stops
  the duplicate employees a second press used to create.
- **🔴 Attendance names are resolved from the ID at render time**
  (`utils/attendance/employeeNames.ts`, wired in `Attendance.tsx`). The `employeeName` on a
  record or a punch is a snapshot from when the row was written, and a punch carries only a
  PIN — so first-days and post-rename rows show numbers. `buildNameResolver` prefers the
  linked staff name, then the attendance employee's, then the row's, then the code;
  `withResolvedNames` rewrites the array Payroll, the filters and the exports read.

## 0aaaa. 2026-08-14 (later) — exchanges on a bill

- **A bill line can now be an Exchange** — a garment taken back, credited rather than
  charged. Toggle per sub-item in `ProductDescriptionManager`, beside the store-sale one.
- **🔴 An exchange line is stored with a NEGATIVE `amount`, not a positive one plus a flag.**
  Everything that merely sums amounts — bill totals, reports, ROI — then nets out on its
  own. A positive amount plus a flag would silently overstate revenue everywhere the flag
  went unchecked, which is the failure you would never notice.
- **🔴 `calculateBillTotals` recomputes `quantity × rate`, which is always positive.** That
  discarded the credit's sign, so the line and the product total showed a credit while the
  bill summary showed the full charge. `BillItem.isExchange` now carries the intent through,
  and the sign is restored explicitly (falling back to the sign of the incoming amount, so
  bills loaded from the database keep their credits). Two other guards had to go with it:
  the `amount > 0` filter (which dropped credit lines entirely) and the `Math.max(0, …)`
  floor on subtotal/total (which would hide a shop owing the customer money).
- `formatCurrency` puts the minus **before** the symbol — `-₹2,200.00`, not `₹-2,200.00`.
  Printed bills label the line "(Exchange)".
- **"Sold from store" is icon-only now**, on the product and on every sub-item — the phrase
  was repeated on every line of every product. Wording lives in the tooltip and an
  `sr-only` label; the amber fill is the state.
- **The dashboard's pending-age pill was tearing itself apart**: shadcn's `Badge` has no
  wrap handling, so "pending 1 year 1 month" broke onto three lines inside a rounded pill.
  `formatPendingShort()` gives "1y 1m" for tight spaces, the badge is `whitespace-nowrap`,
  and the full phrase is the tooltip.
- **A debtor in Payments to Collect is a card, not a row.** It was one horizontal flex line
  — text left, amount and three buttons right — and in the half-width column this panel
  actually occupies, the buttons held their size and crushed the text side: the customer's
  name truncated to a single letter and the billed-date line wrapped one word at a time
  around the buttons. It now stacks: who → which bills → how much → a three-up strip of
  actions along the bottom, the same rhythm as the bill cards on /billing. Verified at
  1180/1400/1500/1920.
- **The Product Details header row** used a 12-column grid, so the serial badge and the
  chevron each occupied a full 1/12 (~110px at desktop) for a 32px circle and a 16px arrow —
  that was the huge gap before the product name. It is an explicit
  `[auto_auto_minmax(0,1fr)_9rem_auto_auto]` template now, and the store-sale toggle sits on
  that row rather than on one of its own.

## 0aaa. 2026-08-14 — the site is built around the real logo, and booking is live

- **The palette comes out of `public/logo.png`.** The gold ramp in `landing.css`
  (`#a87824` → `#fcf0b4`) is sampled from the file, and the espresso ground is derived from
  the dark outline the gold is drawn against. The site is **dark** for that reason: the logo
  is gold line-art on transparency, and on pale paper it goes flat and muddy.
- **🔴 The logo is drawn from THREE files, and that is not an accident.**
  `logo-lockup.png`, `logo-mark.png` and `logo-wordmark.png`, all trimmed to their own
  artwork. In the supplied lockup the dress-form is the full 692px of height while the
  script is only ~166px, so sizing the lockup to fit a 48px header renders the shop's name
  at ~19px — an illegible gold smudge, which is exactly what the client reported. The `bar`
  variant in `Logo.tsx` draws the mark and the script as two images with **independent
  heights** (script at 0.62× the mark) so the name stays readable. Do not "simplify" this
  back to one image.
- **`Logo.tsx` owns alignment everywhere.** `display:block` (an inline `<img>` sits on the
  text baseline and leaves a ~4px phantom gap — the usual cause of a logo looking a few
  pixels high in a flex row), explicit width+height from the measured ratio, and sizing by
  height so every placement matches. Favicons and the apple-touch icon are generated from
  the mark.
- **Photography is real and self-hosted.** 15 Unsplash images processed into
  `public/images/*.webp` (~2 MB total, cropped to the ratios the layout uses). Served from
  our own origin so the site cannot break when a CDN URL changes, and no third-party request
  appears on a customer's page load.
- **Hero is a four-frame cross-fading carousel** (`HeroCarousel.tsx`). Only frame 1 is
  eager; the rest are fetched one ahead. It stops on `visibilitychange`, shows a single
  still image under reduced motion, and **restarts its timer whenever the frame changes** —
  without that, tapping a control showed your chosen frame for a fraction of a second before
  the next tick replaced it.
- **`SiteLoader.tsx`** is the opening curtain: the mark drops in, the name is written in
  left-to-right behind a sweep of light, then two halves part like drawn fabric. It lifts on
  whichever comes first — the hero image loading or a 2.6s hard limit — plays **once per
  session**, and is skipped entirely under reduced motion. It releases `body.overflow` in
  the same effect that removes it, including on unmount.
- **`useScrollEffects.ts`** drives the reading-progress bar and the image parallax from one
  rAF-throttled listener writing CSS custom properties. No React state: re-rendering the
  page on every scroll frame is what makes a site feel heavy.
  ⚠️ The parallax `scale(1.12)` overscan lives in the `.parallax` CSS rule, **not** in a
  Tailwind `scale-*` utility — both set `transform`, the class wins on specificity, and the
  utility would be silently dropped, letting the image slide and expose the frame's edge.
- **🔴 Book Appointment writes a real appointment.** `POST /api/appointments` →
  `api/_appointmentIntake.ts` (import-free and self-contained, same pattern as
  `_deviceIngest.ts`) → the `appointments` collection the admin page already reads, with
  `status: 'scheduled'` and `source: 'website'`. It runs **server-side on purpose**: the
  alternative is a Firestore rule allowing unauthenticated creates, which cannot be taken
  back once found. Doc id is `web_<phone>_<day>`, so a double-tapped submit updates one
  request instead of creating twins. Honeypot field, 120-day horizon, validation on every
  field. Dev server serves the same handler via `appointmentsDevApi` in `vite.config.ts`.
  If the POST fails the customer gets the same details pre-written for WhatsApp — a broken
  function must not cost the shop a customer.
  ⚠️ `vercel.json` now carries an explicit `/api/:path*` passthrough above the SPA
  catch-all.
- **Booking dialog is built from the Radix primitives**, not the shared `<DialogContent>` —
  that wrapper renders its own close button, which sat on top of this dialog's own (the
  client saw two X buttons). Choosing "Something else" reveals a required free-text field,
  and that text is what gets stored.
- **Admin:** the bill sub-item row uses an explicit `lg:grid-cols-[…]` template so the
  "Sold from store" toggle shares the row instead of adding a second line per sub-item;
  Payments to Collect can now **Record** a payment (it loads the full bill first — passing
  the panel's stripped projection to `BillPaymentDialog` would have replaced the bill's
  whole `paymentRecords` history with one synthetic entry); Pending Bills is collapsible and
  **starts collapsed**; `AttendanceTodayPanel` fills the freed slot with present / on the
  floor / checked out / absent and the day's wages, and shows no absentees on a weekly off
  day.
- **Fixed in passing:** the Appointments search box advertised "customer, phone or purpose"
  but never searched the phone — the one search a shop makes constantly. It now matches
  digits with punctuation stripped from both sides, plus notes.
- **Verified in a browser:** zero horizontal overflow at 320/360/390/414/768/1024/1280/1440/
  1920, the booking round trip from the public form to the admin Appointments page, the
  loader clearing itself, and the carousel controls. Test data was removed afterwards.

## 0aa. 2026-08-13 — the app has a public website, and /admin is the staff door

- **`/` is now a real website**, not a redirect into the dashboard. `src/pages/Landing.tsx`
  plus `src/components/landing/` and `src/styles/landing.css`. Header, hero, atelier/about,
  services, products, process, visit/CTA, footer, and a Book Appointment dialog.
- **The copy is not invented.** `landingContent.ts` was written from the shop's own data:
  services are the sub-item descriptions on 362 real bills (Stitching 794×, lining 512×,
  fabric 434×, dye 336×, saree tassels 200×, embroidery 172×, falls, lace, alterations),
  products are the most common bill product names (blouse, dress, saree, lehenga, dupatta,
  frock), and the "from ₹" figures are the shop's own `settings/workDescriptions` rates.
  Contact details come from `settings/business`. **Keep it that way** — if the offering
  changes, edit `landingContent.ts` rather than scattering claims through the markup.
- **No photography, deliberately.** There are no images of this shop's work, and stock
  photos of someone else's garments would be a lie told in pictures. The visual language is
  drawn line-art (`ornaments.tsx`) plus paper grain and a running-stitch motif.
- **Booking goes to WhatsApp, not Firestore.** Every collection denies unauthenticated
  writes, and opening one so strangers could create records is a bad trade. The form
  composes a message and hands it to `wa.me/919959494567`.
- **Styling is scoped to `.atelier`** so the marketing site's fonts/colours never leak into
  the admin app, and the page suspends the `dark` class while mounted — a customer's
  brochure must not go dark because the owner flipped a switch in the back office.
  ⚠️ **Headings and `.eyebrow` deliberately set no colour in landing.css.** `.atelier h2`
  outranks a Tailwind `text-[…]` utility, which rendered the Services and Visit headings
  black-on-black. Colour is set per usage.
- **Reveal-on-scroll is NOT an IntersectionObserver** (`Reveal.tsx`). The observer only
  fires when an element *crosses* a threshold in a sampled frame; scroll more than a
  viewport in one flick and an element goes from below the fold to above it without ever
  being sampled, staying at `opacity: 0` forever. Reproduced on a phone — two blocks of the
  Atelier section never appeared. It is now one rAF-throttled scroll listener doing a plain
  `rect.top < innerHeight` test, which is true whether you crept or flew past. Regression
  test: jump to the bottom, assert no `.reveal` is still transparent.
- **Routing:** `/` → Landing, **`/admin` → Login** (`/login` kept as an alias), and the admin
  dashboard moved off `/admin` to `/admin/dashboard` (`/dashboard` already rendered it).
  `ProtectedRoute` and logout now send you to `/admin`.
- **🔴 The login page was a wide-open door and is now shut.** It had "Quick Login" buttons
  that typed the owner's real email and password into the form, and a "Create Admin User"
  button calling `createAdminUser()`, which minted `swetha@gmail.com` with that same string
  as the password. Anyone who loaded the page owned the business. Both are gone, and
  `createAdminUser` was deleted from `AuthContext` so it cannot be re-wired.

## 0ab. 2026-08-13 — attendance correctness

- **🔴 Repeat presses were destroying paid hours.** `paidHoursForDay` paired punches as
  in/out/in/out, so the shop's real 10 Aug record — sixteen punches between 17:47 and 19:27,
  one person pressing repeatedly — was read as eight tiny shifts worth ~0.3 h instead of a
  1h40 evening. Punches within `minPunchGapMinutes` (default 5) of the previous kept one are
  now discarded first, and time away only comes off the day when it lasted at least
  `minBreakMinutes` (default 20). Both are in `settings/attendance` and editable from
  Payroll → Working rules. Verified against live data: employee 2's August went 0.3 h → 6.25 h.
- **🔴 A hand correction did nothing to the payslip.** `saveRecordManually` merges, so the
  original `punches` array survives an edit, and `paidHoursForDay` read punches before
  check-in/check-out. The corrected times showed in the table and changed no money.
  `manuallyEdited` now wins outright.
- **Undo on Payroll** uses `setDoc(merge)` rather than `updateDoc` (which throws if the doc
  is missing — the worst moment to be strict), flips the row optimistically so a slow
  connection cannot make a successful undo look failed, asks for confirmation, and leaves an
  "Undone — was ₹x" note so the correction stays visible. Marking paid again afterwards works.
- **Delete all** on Records and Punches (`BulkDeleteDialog`): states the count and period,
  offers "only what is shown" vs "everything in <period>", and requires typing DELETE. One
  audit entry per bulk operation, not one per row — otherwise a clear-out buries every
  individual correction the log exists to preserve.
- **`firestore.rules` said `devicePunches: delete: if false`** while the Punches tab offered
  a delete button, so that button could only ever fail. Admin delete is now allowed; create
  stays denied (a punch a human can *write* is attendance out of thin air).
- **🔴 Adding an employee with an email logged the admin out.**
  `createUserWithEmailAndPassword` does not just create an account, it **signs it in**. The
  admin was silently swapped for the brand-new staff user, admin reads started failing and
  the next navigation bounced them to the staff dashboard. `createLoginForOtherUser()` in
  `lib/firebase.ts` now does it on a throwaway secondary Firebase app.
- **Linking the two employee lists now works from both ends.** The attendance-side dialog
  offers "Link to staff member" when *adding*, not only when editing (and fills the name in
  from the choice); `linkEmployeeToStaff` writes both `attendanceEmployees.linkedStaffId` and
  `staff.attendanceEmpCode`, because `matchAttendanceEmployee` checks the staff side first;
  deleting an attendance employee clears the staff pointer; and the Staff page now calls
  `syncPayToAttendance` when *creating* someone, not only when editing.
- Payroll/settings copy that still claimed pay was "capped at the full salary" was corrected —
  overtime has been paid since 2026-08-11.
- **Tests:** `npm run test:salary` is 41 checks (was 31), including the real 16-punch day.

## 0. 2026-08-07 change set (read this first)

- **Payments are records, not a number.** `paymentRecords` on a bill is the source of truth;
  `paidAmount`/`balance`/`status`/`totalCash|OnlineReceived` are denormalised copies. Always
  write them together via `buildPaymentUpdate()` in `billingUtils.ts`. The billing list's
  Paid / Partial / Unpaid menu now opens `components/BillPaymentDialog.tsx` (a compact
  Payment Tracking panel) instead of overwriting `paidAmount` — that overwrite was the bug
  where a second part-payment replaced the first.
  `getPaymentRecords()` back-fills a synthetic record for legacy bills that only have `paidAmount`.
- **Income = collected, not billed.** `financeReports.getCategoryData('income')` emits one
  entry per payment received, dated when the money arrived. `getFinancialSummary()` also
  returns `uncollected` (billed − collected in the period). The I&E page, its Accounts export
  and the dashboard's Income & Expenses card all read from this one function.
- **Sales.** `Product.isSale` / `ProductDescription.isSale` mark goods sold over the counter;
  ROI Analytics has a Sales tab + card driven by them.
- **Collections.** `customerCalculations` returns `pendingBills` / `oldestPendingDate` /
  `daysPending`. Customers page defaults to a collections view (oldest debt first);
  `CustomerWhatsAppModal` auto-selects a payment-reminder template that mints a public
  share link per pending bill.
- **Admin dashboard** was rebuilt around action: `PendingPaymentsPanel` + `PendingBillsPanel`,
  six action counters. Vanity metrics, Quick Actions and the duplicated Attendance/Analytics/
  ROI tabs were removed (each already has its own sidebar page).
- **Staff → Employees.** Route `/employees` (with `/staff` kept as an alias). The pay form is
  one basis + one amount; the legacy `paidSalary` override is cleared on save so `salaryAmount`
  is authoritative. `utils/attendance/employeeLink.ts` joins `staff` ↔ `attendanceEmployees`
  and computes payable salary from real check-in/check-out.
- **Design Studio** (`components/design/DesignStudio.tsx`) replaces `ToolDesignCanvas`
  (now dead code). Responsive fabric.js canvas. Saves both a Cloudinary PNG and fabric JSON
  (`OrderItem.designJson`) so a design can be reopened and edited.
  **Four non-obvious things keep it working — do not "simplify" them away:**
  1. It is a nested **Radix dialog layer**, not a hand-rolled overlay/portal. It opens from
     inside the order dialog; a modal Radix dialog traps focus to its own subtree, so
     anything outside that subtree loses focus instantly.
  2. Fabric appends its hidden `<textarea>` (the element that receives keystrokes during text
     editing) to `document.body`. `text:editing:entered` **re-parents it into the studio**,
     otherwise the focus trap steals focus and every typed character is swallowed.
  3. `setCoords()` after every shape mutation / `loadFromJSON` / template / clone. Fabric
     caches hit-boxes; without it a drawn shape keeps its initial 1×1 box and can never be
     clicked, selected or erased.
  4. The canvas element is held in **state via a callback ref**, not a `useRef` — Radix mounts
     portal content in a later commit, so an effect keyed on `isOpen` alone finds no `<canvas>`.
- **Backup & Restore** — `/backup` (admin). `utils/backup/` holds the schema (27 collections),
  a lossless Excel engine (`@ts:` / `@json:` / `@null` / `@empty` cell markers, `__id` per row)
  and reminder state in `syncState/backup`. Restores are id-keyed and idempotent, so importing
  into a fresh Firebase project rebuilds the business. `BackupReminderDialog` nags admins until
  the first full export exists, then once per completed month. See `docs/DATA_SAFETY.md`.
- **Config** — Firebase and Cloudinary now read from `VITE_*` env vars; `src/lib/firebase.ts`
  throws at start-up if they are missing. `.env` is gitignored; `.env.example` is the template.
- **Layout** — the main column carries `min-w-0`. Without it any wide child stretched the whole
  shell past the viewport on mobile (this was the cause of the I&E / Attendance / Settings
  horizontal-scroll bugs).

## 0a. 2026-08-08/10 change set — fingerprint device pushes to us directly (read this first)

- **The ZKTeco K40 Pro now pushes punches to our own endpoint** over the **ADMS** protocol,
  instead of us pulling them from the reseller's cloud. Reason: the `itime.minervaiot.com`
  tenant's only working credential is a portal `accessToken` that **expires** and must be
  re-pasted by hand — an attendance feed that dies every few days is not a feed.
- **One handler, three hosts.** All protocol and database logic is in **`api/_deviceIngest.ts`**,
  which is deliberately **import-free and self-contained** — that is what lets the identical code
  run in Vercel (`api/iclock/cdata.ts`), in the Vite dev server (`iclockDevApi` plugin in
  `vite.config.ts`, so the device can be tested over the office LAN before any deploy), and in
  `scripts/simulate-device.ts`. The database is injected as a `DocStore`, so the simulator needs
  no Firebase project at all.
- **`vercel.json` rewrites** `/iclock/cdata`, `/iclock/getrequest`, `/iclock/devicecmd` →
  `/api/iclock/cdata`. ⚠️ **These MUST stay above the `/(.*)` → `/` SPA catch-all** — rewrites
  match top-down, and the catch-all would otherwise serve the React app to the device.
- **`firebase-admin` was added** (`api/_firebaseAdmin.ts`, `getApps().length` guarded) because the
  device cannot authenticate, so writing its punches needs real admin credentials. This differs
  from `api/_auth.ts`, which verifies ID tokens by hand precisely to avoid a service account —
  that works for *checking a caller*, not for *writing on behalf of a device*.
- **New collections:** `devices` (doc id = serial number), `devicePunches`
  (doc id = `${sn}_${pin}_${YYYYMMDDHHmmss}`), `deviceRawLogs` (every request, logged **before**
  parsing, self-deleting via a Firestore TTL policy on `expiresAt`). The first two are in
  `backupSchema.ts`; `deviceRawLogs` is deliberately excluded — short-lived diagnostics, and
  every punch in it is already in `devicePunches`.
- **Dedup is the deterministic doc ID**, the same mechanism `attendanceRecords` already uses. The
  device replays its whole batch after any failed handshake; an already-present ID is simply not
  written again. No unique index, no transaction, no read-modify-write race.
- **Unknown serials are quarantined, not rejected.** A new device is written `status: 'pending'`,
  its punches stored but flagged `parked` and kept out of payroll, and it appears on the
  Attendance page with an **Approve** button. Approving backfills everything it held
  (`deviceStore.approveDevice` → `backfillParkedPunches`). This is why the serial number never
  had to be known before deployment.
- **It feeds the existing module.** `attendanceEmployees` / `attendanceRecords` get the same rules
  as before (check-in = earliest punch, check-out = latest; `manuallyEdited` records keep their
  admin-corrected times). Records and Payroll are unchanged.
- **Non-obvious protocol facts — do not "fix" these:**
  1. The endpoint must answer **exactly `OK`** after ATTLOG. Anything else and the device retries
     forever. `/iclock/getrequest` also returns `OK` when no commands are queued.
  2. **It answers `OK` even when our own processing threw.** Counter-intuitive but correct: the
     body is already in `deviceRawLogs` so nothing is lost, whereas a non-OK reply starts a retry
     loop that stalls every later punch behind the failed batch.
  3. One malformed row is skipped and counted — it never fails the batch, for the same reason.
  4. `Content-Length` and charset are **never trusted**; the body is read as raw bytes and decoded
     UTF-8 with a latin1 fallback.
  5. Timestamps are converted by arithmetic on the parsed parts, not `new Date(string)` — Vercel
     runs in UTC, so that would put every punch 5.5 hours out.
  6. **ATTLOG rows need their own splitter** (`splitAttlogRow`). The generic space fallback tears
     `1003 2026-08-09 10:00:00 0 1` apart at the space *inside the timestamp* and silently drops
     the punch. This was a real bug, fixed 2026-08-08, with a regression test.
- **UI:** fourth tab **Punches** on `/attendance` (raw feed, employee filter, CSV export) and
  `DeviceHealthBar` — the health signal. The device polls every ~30s even with no punches, so
  `lastSeenAt` going quiet is meaningful on its own; stale threshold is
  `VITE_DEVICE_STALE_MINUTES` (default 15). Health states: healthy / waiting-for-first-contact /
  stale / pending-approval / blocked / none.
- **BioTime is GONE (2026-08-10, client's call — "no requirement of that biotime").** Deleted:
  `api/biotime.ts`, `api/_biotimeCore.ts`, `api/_auth.ts`, `src/utils/attendance/biotimeSync.ts`,
  `SyncStatusBar.tsx`, `BiotimeConnectDialog.tsx`, the vite dev plugin, all `BIOTIME_*` env vars,
  the `syncState/biotime` + `syncState/biotimeConnection` docs, and the 2026-08-07 spec.
  `todayKey` and `foldPunchesIntoRecords` survived into **`src/utils/attendance/punchFolding.ts`**
  — they are not BioTime-specific and the device backfill needs them.
  `AttendanceRecord.source` / `AttendanceEmployee.source` are now `'manual' | 'device'`.
- **`firestore.rules` is now in the repo** — previously not version-controlled at all (was §C.1
  🔴). Device collections are admin-read / client-write-denied. ⚠️ Contains a catch-all deny; the
  public bill share link (`/view-bill/:token`) may need its own rule before deploying.
- **Tests:** `npm run test:device` — 54 checks, no framework, no Firebase, no hardware.
- **🔴 THE api/ GOTCHA — read before adding any serverless function.** `package.json` declares
  `"type": "module"`, so Node ESM requires **explicit `.js` extensions on relative imports** in
  `api/`. TypeScript does not add them. An extensionless `import './_foo'` compiles fine, deploys
  fine, and then throws `ERR_MODULE_NOT_FOUND` at module load — surfacing as a bare
  `FUNCTION_INVOCATION_FAILED` 500 with no usable message. **`api/biotime.ts` had this bug from
  the day it was written and had never once worked in production**; it was found and fixed
  2026-08-10 while debugging the device endpoint. Always write `from './_foo.js'`.
- **The other 500 was the private key.** `FIREBASE_PRIVATE_KEY` in Vercel had been pasted as the
  bare base64 body with the `-----BEGIN/-----END` armour lines left behind. OpenSSL reports only
  `DECODER routines::unsupported`. `normalisePrivateKey()` in `api/_firebaseAdmin.ts` now strips
  wrapping quotes, unescapes `\n`, and rebuilds the PEM armour, so all five common paste
  manglings work. Verified against the real key.
- **`api/ping.ts`** is a permanent diagnostic: reports Node version, whether each `FIREBASE_*` var
  is set, and whether each import and the Firestore handle actually build. It exposes no secret
  values. It is how both bugs above were found without Vercel dashboard access — start there next
  time an `api/` route 500s.
- **⚠️ Open risk:** Vercel forces HTTPS and modern TLS; the K40 Pro is a classic-series terminal
  that may only speak plain HTTP. The LAN dev-server path is proven; the live Vercel path is not
  yet confirmed against real hardware. If the device connects on LAN but goes silent against the
  domain, that is the cause and a plain-HTTP relay is needed.
- **🔴 THE ROOT CAUSE, and the lesson (2026-08-11).** The terminal spent two days unable to
  reach anything on the internet because `Menu > Comm. > Ethernet` had **Gateway `0.0.0.0`
  and DNS `0.0.0.0`** with DHCP off. A device with a static IP but no gateway can still be
  pinged from a machine on the same subnet, so it *looks* perfectly healthy — but it cannot
  route off the local network or resolve a single hostname. That is why it reached the PC at
  `192.168.1.5` and never once reached Vercel or Cloudflare. Fixed by setting Gateway
  `192.168.1.1` and DNS `8.8.8.8`. **On any future "the device cannot connect", ask for the
  Ethernet screen FIRST** — before certificates, protocols or server config. A ping reply
  proves nothing about internet access.
- **Working shape (verified 2026-08-11):** device --plain HTTP--> `punch.swethacoutures.com`
  (Cloudflare Worker `cloudflare-worker/punch-relay.js`) --HTTPS--> Vercel --> Firestore.
  The Worker is required: every Cloudflare SSL mode is "encrypt to origin *if the request
  uses HTTPS*", so Cloudflare mirrors the visitor's protocol and would forward plain HTTP to
  Vercel, which redirects. Site is on `swethacoutures.com`; root and `www` are grey-cloud
  (straight to Vercel, HTTPS enforced), only `punch` is proxied.
- `scripts/device-receiver.ts` + the Startup-folder shortcut remain as a LAN fallback. Not
  needed while the internet path works; delete the shortcut from `shell:startup` to retire it.

## 0b. 2026-08-11 — payroll rules, names from the device, audit log

- **Monthly salary is now paid BY THE HOUR.** `salary ÷ (working days × standard hours)` gives
  an hourly rate; pay follows hours actually worked. So arriving late and staying on still earns
  a full day, leaving early docks only the hours missed, and **hours beyond a full month are
  overtime paid at the same rate — there is no cap.** (The client first asked for a cap, then
  changed to paid overtime on 2026-08-11. Latest wins.)
- **Lunch comes from the punches, not an estimate.** 4+ punches in a day are paired into worked
  segments — (1st→2nd) morning, (3rd→4th) afternoon — and the gap between them is excluded
  exactly. A trailing odd punch is left unpaired rather than guessed at. Only when there are 2
  punches (nobody clocked out for lunch) is the configured fixed break deducted instead.
- **Shop rules live in one doc, `settings/attendance`:** office start/end, standard hours per
  day, break minutes, weekly off days. Office hours define the standard day only — work outside
  them still counts, which is what makes "come late, stay late" work. Edited from **Payroll →
  Working rules**, which shows a live worked example on ₹10,000 before saving.
- **⚠️ Rates are computed from the EXACT quotient, never the rounded one.** ₹10,000/208 is
  ₹48.0769…; rounding to ₹48.08 before multiplying makes half a month pay ₹5,000.32. The rounded
  figure is display-only. Covered by `npm run test:salary`.
- **Names from the device** via the ADMS command queue: `deviceCommands/{sn}` holds one document
  with a `pending` array; `/iclock/getrequest` returns `C:<id>:DATA QUERY USERINFO PIN=<pin>` and
  empties the queue in the same write, `/iclock/devicecmd` records the reply. ATTLOG carries only
  a PIN, so this is the only way to get names without LAN access. **Employees → Get names from
  device.** An admin-entered name is never overwritten. Unapproved devices are never sent commands.
- **`activityLog` collection + `src/utils/activityLog.ts`.** Every hand edit, deletion, payment,
  device approve/block and settings change is recorded with who, when, and a field-level diff.
  The actor is set once in `AuthContext`. Logging is **fire-and-forget** — a logging failure must
  never undo the user's change. Viewable on **Attendance → Activity**; `firestore.rules` allows
  admin create + read but **denies update and delete**, because a rewritable log proves nothing.
- **Tests:** `npm run test:salary` (31 checks, the owner's own worked examples) and
  `npm run test:device` (60 checks). Both run with no framework and no Firebase.

- See `docs/BIOMETRIC_DEVICE.md`.

## 0b. 2026-08-08 change set

- **Performance.** `utils/firestoreCache.ts` is a short-TTL (30s) burst cache that coalesces
  concurrent whole-collection reads; writes call `invalidateCollection`. `financeReports`,
  `ROIDashboard`, both dashboard panels, `Reports` and `customerCalculations` all read through it.
  `enrichCustomersWithStats` was an N+1 — up to four Firestore queries *per customer*, ~500 round
  trips — and is now **two** collection reads indexed in memory. Customers page: 7.5s → ~2.5s.
  The page also paints from the customer snapshot immediately and fills balances in after.
- **`useRealTimeStats`** — `activeOrders` and `pendingOrders` both counted `'received'`, so
  anything summing them double-counted. They are now disjoint (`in-progress` vs `received`).
- **`FilterPanel`** (`components/FilterPanel.tsx`) is the one search-and-filter panel for every
  list page — search always visible, filters collapsed by default with an active-count badge.
  Used by Orders, Inventory (its date filters fold in via the `dateFilters` prop), Alterations,
  Appointments and the Customers collections view.
- **Reports** used to define revenue as "orders marked delivered", reporting ₹0 and a large loss
  while Income & Expenses showed real collected income. It now reads `getFinancialSummary` /
  `getMonthlySeries`, so every finance figure in the app agrees. `getMonthlySeries` buckets a
  year in one pass — twelve `getFinancialSummary` calls left the page stuck on its skeleton.
  Also fixed: horizontal bar charts need `layout="vertical"` in recharts, and the order-status
  pie now uses an explicit legend instead of colliding slice labels.
- **Design Studio eraser** paints in the artboard colour rather than deleting objects. Fabric's
  per-object `globalCompositeOperation` (true pixel subtraction) is **not honoured** by this
  build's render path — verified empirically, do not retry it. "Split outline into parts"
  ungroups a template so pieces can be deleted individually.
- **Backup** now covers **29** collections (`designs` and `userPreferences` were missing) plus a
  `_media` sheet cataloguing every Cloudinary URL, since images live outside Firestore. The
  schema file carries the grep command for re-checking drift.
- Customer profile panel opens on **Bills**, not Orders.

---

## 1. Tech stack

| Layer | Choice |
|---|---|
| Build tool | **Vite 5** + `@vitejs/plugin-react-swc` |
| Language | **TypeScript 5.5**, React **18.3** |
| Routing | `react-router-dom` v6 |
| UI kit | **shadcn/ui** (Radix primitives) + **Tailwind CSS 3** |
| Icons | `lucide-react` |
| State/data | `@tanstack/react-query` (present), heavy direct Firestore reads, custom hooks |
| Forms | `react-hook-form` + `zod` |
| Backend | **Firebase** — Auth (email/password), **Firestore** (primary DB), Storage (configured, lightly used) |
| File/media | **Cloudinary** (unsigned upload) for payment screenshots |
| PDF/invoice | `jspdf` + `html2canvas` (client-side), `qrcode` for UPI QR, `jsbarcode`/`html5-qrcode` for barcodes |
| Charts | `recharts` |
| Excel export | `xlsx` |
| Canvas/design | `fabric` (design canvas for order design images) |
| Hosting | **Vercel** (SPA rewrite to `/` in `vercel.json`) |

Scripts: `npm run dev`, `npm run build`, `npm run lint`, plus `diagnose-bills` / `migrate-bills` Node scripts.

## 2. Auth & roles

- `src/contexts/AuthContext.tsx` — Firebase email/password auth. On login, loads a `users/{uid}`
  Firestore doc holding `{ role: 'admin' | 'staff', name, phone }`.
- Two roles: **admin** (full access) and **staff** (limited).
- `src/components/ProtectedRoute.tsx` gates routes with `adminOnly` / `staffOnly`. Non-admins
  hitting an admin route are bounced to `/staff/dashboard` and vice-versa.
- ⚠️ **Bootstrap quirk:** if a logged-in user has no `users` doc, one is auto-created; email
  `swetha@gmail.com` is hardcoded to become `admin`. There is a `createAdminUser()` that creates
  `swetha@gmail.com` with a trivial password. **This is a security weak point** (see future.md).

## 3. Routing / page map (`src/App.tsx`)

Public:
- `/` → `Landing` (the public website) · `/admin` → `Login` (`/login` is an alias) ·
  `/view-bill/:token` → `PublicBillView` (no auth — share link)

Admin (role=admin):
- `/dashboard` → `DashboardRouter` → `AdminDashboard` (also at `/admin/dashboard`)
- `/orders`, `/customers`, `/billing`, `/billing/new`, `/billing/new/:orderId`, `/billing/:billId`,
  `/billing/:billId/edit`, `/inventory`, `/staff`, `/appointments`, `/alterations`, `/reports`,
  `/settings`, `/expenses`, `/admin/expenses`, `/income-expenses`, `/roi-analytics`
- Admin data-repair tools: `/date-format-fixer`, `/billing-migration`, `/duplicate-bill-fixer`

Staff (role=staff):
- `/staff/dashboard`, `/staff/orders`, `/staff/alterations`, (`/staff/inventory` view component exists)

Sidebar nav is defined in `src/components/Layout.tsx` (`adminMenuItems` / `staffMenuItems`).

## 4. Firestore data model (collections actually referenced in code)

Core:
- **users** — auth profile + role
- **customers** — customer records (name, phone, email, address, history)
- **orders** — custom stitching orders (made-for, category, measurements/sizes, design images, assigned staff, required materials, status, dates)
- **bills** — invoices (THE mature feature). Schema = `Bill` interface in `billingUtils.ts`.
- **inventory** — materials/fabrics; plus **inventoryCategories**, **inventoryTypes**
- **staff** — staff members; with `billingRate` (charged to customer) and `costRate` (cost to business)
- **attendance** — staff attendance (feeds salary/expense calc)

Finance:
- **income**, **expenses** — manual income/expense entries
- **billing** — ⚠️ a SEPARATE/older collection still read by Income&Expenses + ROI code alongside
  `bills`. Looks like a legacy duplicate of bills. Needs clarification/consolidation.
- **categories** — income/expense categories

Catalog / helpers:
- **products**, **descriptions** — reusable product + description library for bills (`ProductDescriptionManager`)
- **workDescriptions**, **customItemTypes** — reusable work/item presets
- **roles**, **departments** — staff org structure

Operations:
- **appointments**, **alterations**, **tasks**

> The presence of both `bills` and `billing` collections (and `income`/`expenses` overlapping
> with bill-derived income) is the biggest data-model ambiguity. Confirm source-of-truth before
> building finance features.

## 5. Feature status (current best understanding)

| Feature | State |
|---|---|
| **Billing / invoicing** | ✅ Mature, client-approved. Sequential IDs, products+descriptions, GST, discount, partial payments/payment records, cash/online split, UPI QR, bank details, PDF download, print, WhatsApp share, public share link, payment screenshot upload. **Dashboard list (2026-06-26):** Career/This Month/Today quick toggle (default This Month), 10-at-a-time pagination (Load 10 more / Load all), sessionStorage-persisted filters, client-side date filtering. Product/sub-item dropdowns support keyboard arrow nav. |
| Customers | ✅ Working — list/grid, filters, auto-suggest, profile panel w/ order+bill history |
| Orders | ✅ Working — create/edit, multi-item, design images (fabric canvas), staff assignment, materials, calendar/grid/list views |
| Inventory | ✅ Working — CRUD, categories/types, stats, low-stock, order sync |
| Staff | ✅ Working — staff CRUD, roles/departments, attendance, salary, role analytics |
| Income & Expenses | ⚠️ Works but data-model overlap (`bills` vs `billing` vs `income`/`expenses`); reconcile. **(2026-06-26):** Career/This Month/Today quick toggle (default This Month, shared `QuickRangeToggle`), date-filter labels removed, category dropdown keyboard nav, fixed-height scroll on Tracking category lists. **Accounts tab** (4th tab, for CA): include/exclude income & expense categories, Total Billing, multi-sheet Excel export (`AccountsTab.tsx` + `utils/financeReports.ts`); `dateRange` is memoised so tabs don't refetch every render. **(2026-06-30) Finance figures now consistent app-wide:** all I&E/Accounts/Tracking/tab totals use client-side date filtering (`utils/financeReports.ts` `isInRange`/`getFinancialSummary`), so they match the Billing dashboard exactly (verified ₹4,08,863 across all This-Month income views). Summary "Total Expenses" now uses the inventory+custom+salary model (COGS dropped) to match the CA export. |
| ROI / Analytics | ✅ Reworked (2026-06-30). `/roi-analytics`: Career/This Month/Today toggle (default This Month) + Clear all, client-side date filtering. **Staff ROI & Inventory ROI tabs removed** (they read the obsolete `items[].type` bill format → always 0). Tabs = Overview / Services / Products. Services = bill sub-item descriptions, Products = bill product names. Each card has **Rename / Merge / Delete + Add** (catalog management) — rename/merge rewrite historical bills+orders via `utils/catalogManagement.ts` + `components/roi/CatalogManageDialog.tsx` (with affected-count preview). Billing inputs now canonicalise case-insensitively so casing-duplicates can't be created. `roiCalculations.ts` is dead code. |
| **Attendance & Payroll** | ✅ New (2026-08-07). `/attendance`, admin-only, sidebar "Attendance". Three tabs: Records (per-day check-in/out, admin-editable), Employees (pay basis + amount, auto-created on first fingerprint), Payroll (monthly days/hours → salary, Mark Paid + soft-revert Undo, Excel export). New collections `attendanceEmployees` / `attendanceRecords` / `salaryPayments` / `syncState/biotime` — **separate from `staff` and the legacy `attendance` collection**, deliberately, to avoid double-counting salary. Salary: daily = rate×days, hourly = rate×hours, monthly = salary ÷ working days (Sundays excluded) × days present, capped at full salary. BioTime Cloud punches arrive via server-side proxy `api/biotime.ts` (+ Vite dev middleware in `vite.config.ts`); credentials never enter the browser bundle (verified against `dist/`). **Live refresh:** re-syncs every 60s while the page is visible, paused when the tab is hidden; sync writes only records that actually changed, so polling does not burn Firestore quota. **Auth reality (probed 2026-08-07):** tenant is ZKBio Time Cloud on Minerva IoT (`itime.minervaiot.com`; `dreamteamservices.itime.minervaiot.com` is the *device-facing* address). nginx rejects POST to every login path from outside the browser, so **server-side username/password login is impossible** — the only working credential is the portal session `accessToken` (`Authorization: JWT <token>`), which expires. Hence the **Connect BioTime** dialog: admin pastes portal URL + accessToken, stored in `syncState/biotimeConnection`, sent to the proxy as `x-biotime-*` headers. Env vars `BIOTIME_*` still work as a fallback. See `docs/superpowers/specs/2026-08-07-biometric-attendance-payroll-design.md`. |
| Appointments | 🔶 Exists; completeness not fully verified |
| Alterations | 🔶 Exists (admin + staff views); completeness not fully verified |
| Reports | 🔶 Exists; pulls all collections + charts/export; depth not fully verified |
| Staff dashboard/portal | 🔶 Exists; needs verification of full staff workflow |
| Settings / Business settings | ✅ Business name/contact/logo drive invoice branding (`BusinessSettingsProvider`, `settingsUtils`) |

Legend: ✅ working · ⚠️ working but has known debt/ambiguity · 🔶 present, needs completeness review

## 6. Key files to know

- `src/utils/billingUtils.ts` (~1400 lines) — bill types, ID generation, totals, PDF/print HTML, UPI/QR, WhatsApp templates. **Central to the app.**
- `src/lib/firebase.ts` — Firebase init (⚠️ config/keys hardcoded & committed).
- `src/contexts/AuthContext.tsx`, `src/components/ProtectedRoute.tsx` — auth/roles.
- `src/components/Layout.tsx` — shell, sidebar nav, theme toggle.
- `src/components/BusinessSettingsProvider.tsx` + `src/utils/settingsUtils.ts` — dynamic company branding.
- `src/contexts/ThemeContext.tsx` — light/dark mode (recent focus area).
- Data-repair utils: `fixDateFormats.ts`, `fixDuplicateBills.ts`, `billMigration.ts`.

## 7. Environment / config required

- `.env` with `VITE_CLOUDINARY_CLOUD_NAME` and `VITE_CLOUDINARY_UPLOAD_PRESET`
  (else payment-screenshot upload fails). See `.env.example`.
- Firebase project: `swetha-couture` (config currently inlined in `src/lib/firebase.ts`).
