# Admin UX overhaul: requirements

Status: agreed direction, written 2026-11-29 from a review of `main` at
`be1a96f` and a read-only walk of the live DFW school. The analysis, the
mockups and Nawaz's decisions are in the Claude Docs
"Drivorata admin UX overhaul: analysis and requirements" and the canvas
"Drivorata office redesign mockup".

The admin app grew in the order features were built. The sidebar is a flat list
of 17 items, scheduling is spread over six places, there is no Students page,
and the same idea has several names. This doc is the work list to reorganize it
around how a school works, for office staff, instructors, students and parents.

## How to use this doc

- One PR per item (or a small group in the same wave), against `main`, ID in
  the title (for example `MOD-1`). No stacked PRs.
- Repo rules from `CLAUDE.md` apply: `npm run check` at 0 errors, every schema
  change has a committed migration, `/api/public/*` stays backward compatible
  (new fields and endpoints only), a payment becomes COMPLETED only through
  `server/payments/complete-payment.ts`.
- Model changes go in **beside** the current columns, are back-filled, and
  screens move over one at a time. No big-bang migration.
- All Ages and DFW get the new screens at the same time (no per-school switch).

## Decisions (Nawaz, 2026-11-29)

| Topic | Decision |
| --- | --- |
| Office menu | Seven items: Today, Schedule, Students, Programs, Money, Website, Settings |
| Words | **Program** (was Package), **Class group** (was offering or cohort), **Lesson** (a driving session), **Class** (a classroom session) |
| Instructors | A phone-first instructor app inside drivorata.com |
| Rollout | All Ages sees the new menu at the same time as DFW |
| Order | Two model fixes first (MOD-1, MOD-3), then the menu and Today (Wave 2), then the rest of the model |
| Parents | Parent is a role of its own, with a family view across children |

Open: students and parents on the storefront account only (FAM-1)? Does a
teen's booking need the parent's OK (FAM-3)? Decided 2026-11-30: no, parents are notified only.

## Summary

| Wave | IDs | Theme |
| --- | --- | --- |
| 1 | MOD-1, MOD-3 | The two model fixes the new screens depend on |
| 2 | NAV-1 to NAV-3, TODAY-1, SETUP-1, STU-4, STU-5, SCH-6, SET-1 | Office menu and hubs |
| 3 | MOD-2, MOD-4, MOD-5, INS-1, INS-2, FAM-1 to FAM-3 | Remaining model work, instructor app, parent and student accounts |
| 4 | PRG-1, MNY-1, HLP-1, CLN-1 | Catalog, money hub, help, clean-up |

---

## Wave 1: model fixes

### MOD-1: One Student record per person per school

**Today:** student identity is copied onto every enrollment (`firstName`,
`lastName`, `email`, `phone`, `dateOfBirth`, `permitIssuedAt`, parent fields in
`shared/schema.ts` `enrollments`). `tenant_members` holds a second copy for
students with a login (permit, licence). Guest checkouts have
`enrollments.userId = null`. The profile page `/admin/students/:userId` only
works for students with a login.

**Required:**

- New table `students` (tenant-scoped): id, tenantId, userId (nullable),
  firstName, lastName, email, phone, dateOfBirth, permitNumber,
  permitIssuedAt, licenceNumber, notes, createdAt, updatedAt. Unique on
  (tenantId, lower(email)) where email is not null.
- `enrollments.studentId` (nullable at first, FK). Set on every new enrollment:
  find the student by (tenant, email) or create one, at checkout, in admin
  enrollment, and in the cash/walk-in flow.
- Back-fill script/migration: one student per (tenant, lower(email)) from
  existing enrollments, linking `userId` where a tenant member with that email
  exists; set `enrollments.studentId`.
- Profile route `/admin/students/:studentId` keyed by student id; keep
  `/admin/students/:userId` working by redirecting to the student for that user.
- Header search and the "students needing lessons" list return students.
- Enrollment copies of the contact fields stay (they are the snapshot at
  purchase) but screens read the student record.
- Public API unchanged; `studentId` may be added to responses.

**Acceptance:** every enrollment on a migrated database has a `studentId`. A
guest-checkout student opens in the profile with no special case. Two
enrollments with the same email at one school show as one student. Tests cover
checkout, admin enrollment and the back-fill.

### MOD-3: Split enrollment stage from payment state

**Today:** `enrollment_status` has 10 values mixing progress and payment
(pending, pending_payment, confirmed, active, in_progress, awaiting_approval,
completed, cancelled, expired, refunded). The live Enrollments page shows a
Refunded enrollment under the Confirmed tab.

**Required:**

- New columns: `enrollments.stage` = `applied | approved | in_progress |
  completed | cancelled` and `enrollments.paymentState` = `unpaid |
  partly_paid | paid | refunded | expired`.
- Mapping from the old status (back-fill and kept in sync on every write until
  the old field is retired):

| Old status | stage | paymentState |
| --- | --- | --- |
| pending, pending_payment | applied | unpaid |
| awaiting_approval | applied | paid |
| confirmed, active | approved | paid |
| in_progress | in_progress | paid |
| completed | completed | paid |
| cancelled | cancelled | unchanged (paid or unpaid) |
| refunded | cancelled | refunded |
| expired | cancelled | expired |

- One helper owns writes (for example `setEnrollmentStatus` in
  `server/storage.ts`) so the old and new fields can't drift; grep and route all
  direct `status:` writes through it.
- Enrollments page tabs filter on the two fields: Waiting for approval,
  Active, Completed, Cancelled, plus a payment filter (Unpaid, Paid, Refunded).
- Public API keeps returning `status` as today; new fields may be added.

**Acceptance:** no refunded or expired enrollment appears as active anywhere.
The old and new fields agree for every row after the back-fill and after each
write path (tests per transition: checkout, approval, cash confirm, refund,
expiry, cancel, completion).

---

## Wave 2: office menu and hubs

### NAV-1: Seven-item office menu

Replace the 17-item sidebar (`client/src/components/app-sidebar.tsx`) with
Today, Schedule, Students, Programs, Money, Website (only when the school has a
storefront), Settings, plus Help. Every current page gets a home:

| Today's page | New home |
| --- | --- |
| Dashboard | Today |
| Calendar, Driving lessons, Open slots, Instructors (availability) | Schedule tabs: Lessons, Classes, Availability |
| Enrollments, Forms, student profile | Students |
| Packages, Online Courses, Promotions | Programs |
| Payments, package Financials | Money |
| Announcements, Testimonials, FAQs, theme, domain | Website |
| Locations, Members, Vehicles, settings cards | Settings |

Old URLs redirect. Messages and Tickets move under the bell and Help.
Instructors, students and parents never see this menu (see Wave 3).

**Acceptance:** every old page is reachable within 2 clicks; old bookmarks work.

### NAV-2: One vocabulary

Program, Class group, Class, Lesson, Availability, Hours. Applies to labels,
page titles, toasts, emails to staff and new routes. Storefront-facing text and
the public API keep their current words.

**Acceptance:** no "offering", "session" or "credits" in admin UI text.

### NAV-3: One location filter, everywhere it applies

The header filter (`client/src/components/admin-header-controls.tsx`) applies
to Today, Schedule, Students, Programs (pricing) and Money, and is remembered
per user. Remove page-level location pickers that duplicate it (Driving lessons
has its own today).

### TODAY-1: Today work queue

Replaces the dashboard's totals and 12 Quick Action tiles. Shows, oldest first,
each with one main action:

- Paid enrollments waiting for approval: **Approve and schedule** (opens
  Schedule > Lessons with the student selected)
- Cash to confirm, unconfirmed card payments
- No-shows without a fee decision: **Charge fee** / **Waive**
- Students eligible for a road test: **Book road test**
- Students with hours left and nothing booked: **Book lesson**
- Today's lessons and classes in time order

**Acceptance:** a new paid enrollment can be approved and given its first
lesson from Today in 3 interactions.

### SETUP-1: First-run checklist and empty states

On Today, while anything is missing: locations, instructors with hours,
vehicles, programs, class groups, payment provider. Each line links to the
screen that fixes it. Every empty scheduling screen says what is missing and
links to it (the live Driving lessons page for DFW is an empty grey grid today).

### STU-4: Students list

New page with filters: location, program, journey step, balance owed, road test
ready, no lesson booked, guest or signed in. Built on MOD-1.

### STU-5: Profile summary strip and tabs

Top of `/admin/students/:id`: next lesson, hours left by type, journey step,
balance, road test status, and Book lesson / Take payment / Email family. Below:
tabs Lessons, Payments, Forms, Notes, Emails (today one long scroll).

### SCH-6: Schedule hub

Tabs: **Lessons** (default; the drag-and-drop driving calendar, with suggested
times for the selected student), **Classes** (class groups and their classes),
**Availability** (instructor weekly hours, time off, car blocks; "students can
book" replaces the separate Open slots page). The current Calendar page's card
list becomes a list view inside Classes.

### SET-1: Settings regrouped

School, Locations, Team, Vehicles, Scheduling rules (pair lessons, booking
limits), Journey and road test, Fees and policies, Payment providers, Emails.
Developer notes (for example the `/api/public/me` hint under General) move to
the API keys area.

---

## Wave 3: model, instructors, families

### MOD-2: Guardian linked to students

`guardians` (tenant, userId nullable, name, email, phone) and
`student_guardians` (studentId, guardianId, relationship). Back-fill from the
enrollment parent fields. The existing `parent` role signs in as a guardian.

### MOD-4: Hours from the ledger only

`credit_ledger` is the single source; remove reads of
`enrollments.*HoursCompleted` in screens. Show hours left per type
(classroom, practice, observation).

### MOD-5: Staff record with a set of roles

Team lists people, each with roles and locations, instead of one row per role.
Students and guardians are not listed under Team.

### INS-1: Instructor app (phone-first, inside drivorata.com)

Home is **My day** (today and the next 7 days, attendance buttons, hours left,
lesson note), plus **My availability** (weekly hours, time off; changes go to
the office for approval) and **My students**.

### INS-2: No-show offers the fee

Marking a no-show offers the fee from the fee rules (or sends the decision to
the office). The result shows on Today and the student's balance.

### FAM-1: Families use the storefront account [Open]

Students and parents use the school's storefront account only; `/admin` becomes
staff-only, with drivorata.com's student pages as a fallback for schools without
a storefront. Needs new public API routes (journey, bookings, balance, guardian).

### FAM-2: Parent account with a family switcher

Family (each child's step, next lesson, instructor note, a "needs you" list),
Pay (one balance across children), Help. Needs MOD-2.

### FAM-3: Parent's OK for teen bookings [Open]

Optional school setting: a teen's booking waits for the parent's OK, or the
parent is only notified.

---

## Wave 4: polish

- **PRG-1:** one Programs catalog with online course as a program type; one
  create flow including class groups.
- **MNY-1:** Money hub: payments, balances owed, refunds, revenue by location
  and program.
- **HLP-1:** replace the two reference guides with in-page tips and a short help
  page.
- **CLN-1:** remove unrouted `client/src/pages/admin/domain.tsx` and
  `theme.tsx` and redirects no longer used.
