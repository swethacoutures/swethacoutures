# Attendance — from the fingerprint machine to payroll

Everything the shop needs to run attendance, in the order you would actually do it.
Written for the owner, not for a developer.

---

## 1. How it works, in one picture

```
  Employee presses finger
            │
            ▼
  ZKTeco K40 Pro  ──plain HTTP──▶  punch.swethacoutures.com   (Cloudflare Worker)
   (the terminal)                            │
                                             │ HTTPS
                                             ▼
                                    swethacoutures.com/iclock/cdata
                                       (our ingest endpoint)
                                             │
                                             ▼
                                        Firestore
                                    devicePunches (raw presses)
                                             │
                                             ▼
                                    attendanceRecords (one row per person per day)
                                             │
                                             ▼
                                    Attendance → Payroll → salary
```

**The device pushes to us.** We never dial into it. It contacts the server every ~30 seconds
whether or not anybody has punched, which is why the Attendance page can tell you the
terminal is alive even on a quiet afternoon.

### What each layer means

| Layer | What it holds | Where you see it |
|---|---|---|
| **Punch** | One press of one finger, exactly as the device reported it | Attendance → **Punches** |
| **Record** | One person, one day: first punch in, last punch out, hours | Attendance → **Records** |
| **Employee** | The person, their pay basis and rate | Attendance → **Employees** |
| **Payroll** | A month of records turned into money | Attendance → **Payroll** |

A punch is never edited. If a day is wrong you correct the **record**, and that correction
wins over the device from then on.

---

## 2. The clock problem — why it kept coming back, and the fix

### What was happening

The K40's own clock drifts, and it loses the time completely whenever it is unplugged long
enough to flatten its internal coin cell. Setting it on the keypad appears to work and then
"becomes normal" again later, because nothing was keeping it right.

Your device was showing **16-08-26 Sunday, 21:09** — the wrong date *and* the wrong time.
Every punch it recorded was being stamped with that wrong clock, which means the hours in
Payroll would have been wrong too.

### The fix (already done, nothing for you to do)

**The server now sets the device's clock.** Our ingest endpoint pushes the correct Indian
time to the terminal on its command poll, and repeats it every 6 hours. The device can no
longer drift, and it re-learns the time by itself within a minute of any power cut.

You will also find a **Sync clock** button on **Attendance → the device bar at the top**, for
when you are standing in front of the machine and do not want to wait. Press it and the
device corrects itself on its next check-in, usually inside 30 seconds.

> Why the server and not the keypad: a punch is worth exactly as much as the clock that
> stamped it. The server knows the real time; the terminal does not.

### 🔴 The clock: why it kept going back, and the fix

**Symptom:** you set the time on the terminal, it is right for about half a minute, then it
returns to its own time — always exactly **30 minutes behind**.

**Cause.** The terminal re-synchronises its clock from the web server on every request, and
it makes one every ~20 seconds. It takes the server's UTC time and adds its own timezone
offset — but it can only hold **whole hours**. India is UTC+5:**30**, so the device uses +5
and lands 30 minutes short, over and over. This model has no Time Zone menu, so there is
nothing on the keypad that can correct it.

This was measured on the shop's own device, not guessed:

- The server's absolute time command decoded to exactly the right wall clock ✅
- The device answered `Return=0` — accepted ✅
- Its own operation log kept stamping events exactly 30 minutes behind ❌

**The fix (in the server, already done).** The `Date` header the device reads is shifted
forward by the half-hour the device cannot represent. The device then adds its +5:00 and
arrives at the correct Indian time. It is computed from the configured offset, so it is
exactly 0 for any whole-hour timezone and only ever applies to the terminal's own endpoints.

**After deploying**, set the time once on the keypad if it is still wrong:
**M/OK → System → Date Time → Set Time**. From then on the device holds the right time by
itself. Daylight Saving Time stays **OFF** — India has none.

### The app tells you when the clock is wrong

Attendance shows it on the device bar, measured from the punches themselves:

- **"Device clock is 30 minutes behind — a correction has been sent"** — give it a minute.
- **"…the device did not take it — set the time on the terminal itself"** — go to the keypad.
- **Nothing shown** — the clock is right.

⚠️ **Every punch is stamped with the device's clock.** A terminal 30 minutes slow makes every
day's hours 30 minutes wrong, so fix this before trusting a month of payroll.

### If the device cannot reach the server at all

Check the network, because a device that cannot talk to us cannot be corrected by us:

1. **M/OK → COMM. → Ethernet**
2. Confirm **Gateway** and **DNS** are *not* `0.0.0.0`:
   - IP Address: `192.168.1.xxx`
   - Subnet Mask: `255.255.255.0`
   - **Gateway: `192.168.1.1`**
   - **DNS: `8.8.8.8`**

⚠️ **This is the most common cause of "the device is not working".** A terminal with a static
IP but no gateway can still be pinged from a PC on the same network, so it *looks* healthy —
but it cannot reach the internet at all. This exact setting cost two days of debugging.

3. Then **M/OK → COMM. → Cloud Server Setting**:
   - Server Address: `punch.swethacoutures.com`
   - Server Port: `80`
   - Enable Domain Name: **ON**

---

## 3. First-time setup, step by step

Do this once. If the device is already sending punches, skip to section 4.

### Step 1 — Put the employee on the device

On the terminal:

1. **M/OK** → **User Mgt.** → **New User**
2. **User ID** — this is the number that matters. Write it down. Give each person a simple
   number: `1`, `2`, `3`…
3. **Name** — type it if the keypad allows; it is optional, we can pull it in later.
4. **Fingerprint** → place the finger 3 times as prompted.
5. **ESC** to save.

Repeat for every employee. **Keep a written list of ID → person.** That number is the only
thing the device sends us.

### Step 2 — Approve the device in the app (once, ever)

Open **Attendance**. If the terminal has contacted us, a bar appears at the top saying a
device is awaiting approval. Press **Approve**.

Anything the device sent while it was waiting is backfilled at that moment — nothing is lost.

> Why approval exists: the ingest endpoint is public. Without this step, anyone who found
> the address could invent attendance for your shop. Punches from an unapproved device are
> stored but kept out of payroll until you vouch for it.

### Step 3 — They appear by themselves

The first time someone punches, they appear on **Attendance → Employees** with their device
number as their name (e.g. an employee called `1`).

You never create them by hand there. If you already typed their S.No on the Employees page,
they arrive already connected and already on the right pay.

### Step 4 — Give them real names

Two ways:

- **Attendance → Employees → "Get names from device"** — pulls the names you typed into the
  terminal. A name you have edited in the app is never overwritten.
- Or click the employee and type the name yourself.

### Step 5 — Set how each person is paid

> **Since 16 Oct 2026 payroll works differently.** Hours are shown as h:mm, extra time is paid,
> Sundays/holidays have their own pay, and every day can be edited. Read
> **[PAYROLL_GUIDE.md](./PAYROLL_GUIDE.md)** for how to pay staff. Where this section disagrees, that
> guide is right.


**Employees → Add Employee (or Edit).** This is the *only* place pay is decided.

| Pay basis | Meaning |
|---|---|
| **Monthly salary** | A fixed monthly figure, paid by the hour underneath (see §5) |
| **Daily wage** | A flat amount for each day they check in |
| **Rate per hour** | Rate × the hours actually worked |

Also on that same form:

- **Standard hours per day** — a full working day for this person. It is the divisor behind
  their hourly rate: monthly salary ÷ (working days × these hours).
- **Fingerprint device number (S.No)** — the User ID you gave them on the machine in Step 1.
  **This is what connects the two sides.** Type it and their punches count towards this
  record automatically. You can set it before they have ever punched.

Until a pay basis is set, the person shows **"Needs setup"** in Payroll and contributes ₹0.
That is deliberate — better than silently paying nothing.

> **Attendance → Employees has nothing to fill in.** It is a read-out of who the device has
> seen and which employee record they belong to. The only control there is an optional
> "connect this device number to an employee", for the rare case where the number was not
> typed on the Employees page. Everything else is decided once, on Employees.

### Step 6 — Set the shop's working rules

**Attendance → Payroll → Working rules.** One set of rules for the whole shop:

- Office start / end time
- Standard hours per day (the divisor behind the hourly rate)
- Unpaid break minutes
- Weekly off days (Sunday by default)
- How close together two presses count as one (default 5 minutes)
- The shortest absence that counts as a break (default 20 minutes)

The dialog shows a live worked example on ₹10,000 before you save, so you can see exactly
what your change does to somebody's pay.

---

## 4. The daily routine

**There isn't one.** Employees punch; everything else happens by itself.

What you might do:

- **Admin Dashboard → Attendance Today** — who is in, who has gone home, who has not turned
  up, and what today's wages come to.
- **Attendance → Records** — correct a day if somebody forgot to punch out. A corrected day
  is marked and the device can never overwrite it again.
- **Attendance → Punches** — the raw feed, if you ever need to see exactly what the machine
  sent.

---

## 5. How the hours become money

> **Since 16 Oct 2026 payroll works differently.** Hours are shown as h:mm, extra time is paid,
> Sundays/holidays have their own pay, and every day can be edited. Read
> **[PAYROLL_GUIDE.md](./PAYROLL_GUIDE.md)** for how to pay staff. Where this section disagrees, that
> guide is right.


Monthly salary is **paid by the hour**:

```
hourly rate = monthly salary ÷ (working days in the month × standard hours per day)
pay         = hourly rate × hours actually worked
```

So:

- Arriving late and staying on still earns a full day.
- Leaving early docks only the hours missed.
- Hours beyond a full month are **overtime, paid at the same rate** — there is no cap.

### Lunch comes from the punches, not a guess

- **4+ punches in a day** (out for lunch, back in) — the real gap is excluded, exactly.
- **2 punches only** (nobody punched out for lunch) — the configured break is deducted.
- Repeated presses within the "same press" window are treated as one. People press twice
  when they are not sure it read, and without this the day gets shredded into fragments.

### Paying

**Attendance → Payroll** → pick the month → **Mark paid** per person. Got it wrong? **Undo**
puts it back, and leaves a note showing what was undone. Nothing is ever silently rewritten.

Export the whole month to Excel with **Export Excel**.

---

## 5a. Two things that will definitely happen

### Somebody presses their finger several times by mistake

**Nothing goes wrong.** Presses close together are treated as one.

Anything within **5 minutes** of the press before it is ignored (you can change the window in
Payroll → Working rules). So four jabs at the sensor on the way in is one arrival, and a
double press on the way out does not extend the day.

This is not theoretical — one real evening on your device had **16 presses between 17:47 and
19:27**. Before this rule that day was read as eight tiny shifts worth about 20 minutes; now
it reads as the evening it actually was.

### Somebody arrives and then leaves again after 5–10 minutes

**They are paid for the time they were actually here, and not for the time they were away.**

| What happened | What they are paid |
|---|---|
| In 09:00, out 09:08, back 14:00, out 18:00 | **4.13 h** — the 4h52m away is not paid |
| In 09:00, out 09:08, and that is the whole day | **8 minutes** (never negative) |
| In 09:00, stepped out 12:00–12:03, out 18:00 | **8 h** — a 3-minute step is not a break |
| In 09:00 and never punched out | **0 h** until an admin corrects the day |

The line between "stepped out" and "went away" is **20 minutes**, also configurable in
Working rules. Below it, the time stays paid; at or above it, it comes off.

The last row matters: a forgotten punch-out is never guessed at. The day shows as incomplete
and pays nothing until someone fixes it on **Records** — and a day fixed by hand can never be
overwritten by the device again.

---

## 5b. Nothing is locked — the admin can fix anything

Every number the machine produces can be corrected by hand, and every correction is recorded
with who did it and when (**Attendance → Activity**).

| To fix | Where | What happens |
|---|---|---|
| Wrong check-in / check-out | Records → ✏️ on the row | Your times replace the machine's, permanently — the device can never overwrite a day you have corrected |
| Somebody missing entirely | Records → **Add** | Pick the person, the date, and the times |
| A day that should not exist | Records → 🗑 on the row | Removed |
| A whole month of junk | Records → **Delete all** | Scoped to what is on screen or the whole period, and it asks you to type DELETE |
| A stray duplicate press | Punches → 🗑 | Removes just that press |
| **The hours are simply wrong** | Records → ✏️ → **Set the paid hours myself** | You type the paid hours for that day and they beat every rule |
| Paid the wrong person / amount | Payroll → **Undo** | Reverses it, and says so on the row |
| Wrong pay rate | Employees → Edit | Applies everywhere, including past months not yet paid |

**The edit dialog now shows two numbers**: *time on the premises* and *paid hours* (after the
break). Those are not the same figure, and the second one is what becomes money — so you can
see the effect of a correction before you save it.

The **"Set the paid hours myself"** switch is the final word. Use it for a day the rules get
wrong: a full day you agreed to pay despite what the machine recorded, or a half day off.
The row then shows a "Paid 8 hrs" badge so nobody wonders later why that day is different.

---

## 6. When something looks wrong

| What you see | What it means | What to do |
|---|---|---|
| **"Fingerprint device has stopped reporting"** | No contact for 15+ minutes | Check power and network cable, then the Ethernet settings in §2 |
| Device time is wrong | Clock drifted or was reset by a power cut | Press **Sync clock**; it also fixes itself within 6 hours |
| Employee shows as a **number** | Nobody has named them yet | Employees → Get names from device, or type it |
| **"Needs setup"** in Payroll | No pay basis set | Employees → click them → choose basis and amount |
| Hours look far too low | Someone forgot to punch out | Records → edit the day; your correction wins permanently |
| Everyone shows **Absent** today | It is a weekly off day, or the device is offline | Check the device bar at the top of Attendance |
| A punch is a duplicate | Somebody pressed twice | Punches → delete it. The day is *not* recalculated automatically — fix the day on Records, where the change is visible and logged |

Every hand edit, deletion and payment is recorded in **Attendance → Activity** with who did
it, when, and what changed.

---

## 7. Where things live

| Thing | Where |
|---|---|
| Device settings | The terminal: **M/OK → COMM.** |
| Approve / block a device, **Sync clock** | Attendance, top bar |
| Raw punches | Attendance → Punches |
| Day records, corrections | Attendance → Records |
| People and pay | Attendance → Employees |
| Salary, Mark paid, Excel | Attendance → Payroll |
| Shop rules | Attendance → Payroll → Working rules |
| Audit trail | Attendance → Activity |
| Today at a glance | Admin Dashboard |

Technical detail for whoever maintains the code: `docs/BIOMETRIC_DEVICE.md` and
`project-memory/present.md`.
