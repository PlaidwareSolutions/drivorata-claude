# DFW Driving School (Dallas) requirements: gaps to close

Status: draft for build, written 2026-11-28 from the discovery meeting with a
Dallas-area driving school, **DFW Driving School** (3 locations), and a read of the code at commit `40ceeda`.

This is the work list for making Drivorata meet that school's needs. Each item
says what the code does today (with file references), what it must do, how we
know it's done, and what it depends on. Build in phase order: **Phase 0 must
ship before any second tenant gets logins.**

Storefront work for DFW is in `docs/DFW-STOREFRONT-REQUIREMENTS.md` in DFW's
own storefront repo, **drivorata-tenant-dfw-driving-school** (`DFW-0` to
`DFW-9`). **drivorata-tenant-claude** stays All Ages (Houston) only; the two
backend changes that reach it (FIX-5, FIX-6) are in its
`docs/UPCOMING-BACKEND-CHANGES.md`.

## Client: DFW Driving School

- Website: https://dfwdrivingschool.com/ (Texas-certified; their site references DPS road tests).
- Current locations on their site (checked 2026-11-28):
  - **Plano**: 2050 W. Spring Creek Pkwy, Suite 204, Plano TX 75023, (972) 845-7979.
  - **Frisco East**: 11625 Custer Road, Suite 125, Frisco TX 75035, (972) 200-5600.
  - A **third location** is being added (named in the meeting, not yet on the site).
- Programs on their site: Teen Drivers Ed (full course), Teen behind-the-wheel only, Adult 6-hour permit class, Adult driving lessons, Adult in-car enrollment, DPS road test (Plano and Frisco), online classes, fast-track behind-the-wheel.
- Today they use their own site pages for enrollment, "Drive Time Account Setup", pay online, and support requests (schedule a road test, schedule drive time, request a callback), plus a separate third-party scheduler.
- Branding: black and yellow (from the meeting). The logo is an image; get the brand files from the client.

## How to use this doc

- One PR per item (or per small group of items in the same phase). Put the ID
  (for example `SEC-1`) in the PR title.
- Line numbers are as of `40ceeda`; search by route path if they've moved.
- Repo rules from `CLAUDE.md` apply to every item:
  - `npm run check` stays at 0 errors.
  - Any change to `shared/schema.ts` needs `npm run db:generate`, with the SQL
    committed under `migrations/`.
  - Keep `/api/public/*` backward compatible (`docs/headless-api.md`). New
    fields and endpoints are fine; renames and removals are not.
  - A provider payment becomes COMPLETED only through
    `server/payments/complete-payment.ts`.
  - Use `getClientIp(req)` and `getRequestBaseUrl(req)`; never read
    `x-forwarded-for`.
- Add tests under `server/__tests__/` for every item. Today nothing covers
  scheduling, bookings or availability.
- Items marked **[Needs client input]** have open questions (listed at the
  end). Build the configurable mechanism with sensible defaults, so the
  client's answers become settings rather than code changes.

## Summary

| Phase | IDs | Theme |
|---|---|---|
| 0 | SEC-1 to SEC-4 | Security holes that block onboarding a second school |
| 1 | FIX-1 to FIX-6, TEST-1 | Things shown in the demo that don't work as described |
| 2 | SCH-1 to SCH-3, STU-1 | P0: driving lesson scheduling and the one-screen student view |
| 3 | SCH-4, STU-2, STU-3, FEE-1, DOC-1 | P1: self-scheduling, journeys, road test eligibility, fees, PDF forms |
| 4 | SHOP-1, SCH-5, WEB-1 | P2: buying more, smarter scheduling, DFW Driving School storefront |
| 5 | STATE-1 | Future: states other than Texas |

---

## Phase 0: security (blocks onboarding)

### SEC-1: Role-based access on tenant APIs

**Priority:** P0, blocking

**Today:** about 25 `/api/tenants/:tenantId/*` routes check only that the
caller is *some* member of the school (`if (!member) return 403`). Students
and parents are members (`ensureStudentRole` / `ensureParentRole` in
`server/payments/activation-service.ts:285-321`), so any student can call
these routes. Examples:

- `GET /enrollments` (`server/routes.ts:4029`): every student's name, email,
  phone, date of birth, parent contact and amount paid.
- `GET /enrollments/:id` (`:4046`), `GET /enrollments/:id/payments` (`:6951`),
  `GET /enrollments/:id/credits` (`:7238`).
- `GET /members` (`:946`): every staff and student account.
- `GET /bookings` (`:2182`), `GET /sessions/:id/bookings` (`:2168`),
  `GET /sessions/:sessionId/detail` (`:2419`).
- `GET /students/:userId/detail` (`:2354`) lets instructors in, but it
  returns payments.

Also, `storage.getTenantMember` (`server/storage.ts:734`) returns the
*first* row when a user has several roles in one school, so role checks
depend on row order.

**Required:**

1. Add one helper (for example `server/auth/tenant-access.ts`):
   `requireTenantRole(req, res, tenantId, allowedRoles)`. It loads **all**
   of the user's roles (`getTenantMemberRoles`) and passes if any role is
   allowed. Platform members keep their current override.
2. Define role groups in one place: `ADMIN = tenant_admin, office_manager`,
   `STAFF = ADMIN + instructor`, `SELF = student, parent`.
3. Go through every `/api/tenants/:tenantId/*` route and apply the strictest
   group that still serves its caller:
   - School-wide lists (enrollments, members, bookings, payments, credits,
     media, tickets list) → `ADMIN`.
   - Session and booking reads that instructors need → `STAFF`, and an
     instructor sees only sessions where `instructorId` is them, plus those
     sessions' bookings.
   - Student self-service routes (`/student/*`) → `SELF`, always filtered to
     the caller's own enrollments (by `userId`, or by the parent's linked
     student).
4. Instructors never get money fields. Strip `payments`, `amountPaid`,
   `priceSnapshotCents` and package price from anything returned to an
   instructor, including `GET /students/:userId/detail`.

**Acceptance:**

- A test seeds one school with an admin, an office manager, an instructor and
  two students. It checks every route in the table above: the student gets
  403 on school-wide lists, gets only their own rows on `/student/*`, and the
  instructor gets no money fields.
- A user with both `instructor` and `tenant_admin` roles gets admin access
  whatever the row order.
- Admin pages in `client/src` still work (check enrollments, payments,
  calendar, members).

**Depends on:** nothing. Do it first; SEC-2 to SEC-4 reuse the helper.

### SEC-2: Booking create and cancel check ownership

**Priority:** P0, blocking

**Today:** `POST /api/tenants/:tenantId/bookings` (`server/routes.ts:2199`) and
`POST /bookings/:id/cancel` (`:2280`) never call `getTenantMember`. Any
logged-in user, from any school, can book a session against any enrollment ID,
spending that student's credits, or cancel anyone's booking.

**Required:**

- Create: the caller must be `ADMIN`, or `SELF` where the enrollment's
  `userId` is the caller (or the caller is that student's parent). The
  enrollment and the session must both belong to `:tenantId`.
- Cancel: the same rule, applied to the booking's enrollment.
- The credit debit and `bookedCount` change happen in one DB transaction,
  with the session row locked (`for("update")`), so two people can't take the
  last seat.

**Acceptance:** tests show that another school's user, another student, and a
user with no membership all get 403 on create and cancel. Two bookings racing
for a capacity-1 session produce exactly one booking.

**Depends on:** SEC-1 helper.

### SEC-3: Tenant scoping on enrollment-keyed lookups

**Priority:** P0, blocking

**Today:** `storage.getPaymentsByEnrollment` (`server/storage.ts:2983`) and
`storage.getCreditsByEnrollment` (`:3037`) filter only by `enrollmentId`. The
routes at `server/routes.ts:6951` and `:7238` pass the ID straight through, so
a member of school A can read school B's payments and credit ledger by
guessing IDs.

**Required:** both storage methods take `tenantId` and filter on it. Every
caller passes it. Audit `server/storage.ts` for any other lookup that takes
an ID without `tenantId` and is reachable from a tenant route.

**Acceptance:** a test shows school A's admin gets an empty result (or 404)
for school B's enrollment payments and credits.

**Depends on:** none.

### SEC-4: Enforce staff location scope

**Priority:** P0 (DFW Driving School has 3 locations and will scope staff to
locations)

**Today:** `tenant_members.location_scope` (`shared/schema.ts:218`) is saved
from the Members page (`server/routes.ts:933-1130`), but no route reads it. An
office manager limited to one location sees and edits all of them.

**Required:**

- Add `allowedLocationIds(member)` to the SEC-1 helper: `"ALL"` → no filter,
  otherwise the list.
- Apply it to enrollments, payments, sessions, offerings, vehicles,
  availability, bookings, dashboard counts and the student profile. Rows with
  a `locationId` outside scope are hidden on reads and rejected on writes.
- `tenant_admin` is always `ALL`.

**Acceptance:** tests show an office manager scoped to location 1 can't list,
open or change location 2's enrollments, sessions or vehicles. The admin
dashboard counts match the scope.

**Depends on:** SEC-1.

---

## Phase 1: make what was demoed true

### FIX-1: Availability and slot maths use the location's time zone

**Priority:** P0 (lesson booking from availability is broken in production)

**Today:** availability blocks are stored as wall-clock `HH:MM` with
`dayOfWeek` (`shared/schema.ts:858`). The server compares them with
`Date.getDay()` and `setHours()` in the **server's** time zone, which is UTC
on Railway (no `TZ` in the `Dockerfile`):

- slot windows: `server/routes.ts:2016-2066`
- BTW booking check: `server/storage.ts:3494-3505`
- reschedule check: `server/storage.ts:3590-3601`

A 3:00–5:00 PM Central availability block is treated as 3:00–5:00 PM UTC.
Valid afternoon lessons are rejected, and evening blocks can land on the
wrong day.

**Required:**

- Interpret each block in its location's `timezone` (`locations.timezone`,
  default `America/Chicago`). Fall back to the school's first location, or
  `America/Chicago`.
- Put this in one shared function (for example
  `server/lib/availability.ts: isWithinAvailability(...)` and
  `expandAvailabilityWindows(...)`), used by all three places above. Use a
  real time-zone library (date-fns-tz or Luxon; add it to the build allowlist
  if needed) and handle DST.
- Session times shown to staff and in emails render in the location's time
  zone, not the server's (`toLocaleString()` at `server/routes.ts:1986,1997`).

**Acceptance:** unit tests, with the process at `TZ=UTC`, show that a Monday
15:00–17:00 Central block accepts a 15:00–16:00 CT lesson, rejects
17:30–18:30 CT, and still works on the two DST change weekends.

**Depends on:** none.

### FIX-2: Instructors can manage their own availability

**Priority:** P0

**Today:** the sidebar shows instructors the availability page
(`client/src/components/app-sidebar.tsx:144`), but
`POST/PATCH/DELETE /api/tenants/:tenantId/availability` (`server/routes.ts:1640-1684`)
allow only admin and office manager, so an instructor's save fails with 403.

**Required:**

- An instructor can create, edit and delete blocks where `instructorId` is
  themselves, at locations they teach at. Admins can manage anyone's.
- On `client/src/pages/admin/availability.tsx`, an instructor sees only their
  own blocks, with the instructor picker fixed to themselves.
- Add date-specific time off (a new table, for example
  `instructor_time_off(instructorId, startAt, endAt, reason)`). Slot finding
  and booking checks treat time off as busy.
- A school setting decides whether instructor changes go live at once or
  need admin approval. Default: live at once.

**Acceptance:** tests show an instructor can add their own block, can't touch
another instructor's, and that time off blocks booking.

**Depends on:** SEC-1, FIX-1.

### FIX-3: Student profile shows real hours

**Priority:** P0

**Today:** `client/src/pages/admin/student-detail.tsx:414-415` reads
`enrollment.creditClassroom` and `enrollment.creditDrive`, which aren't
columns on `enrollments`, so "remaining" always shows 0. Observation and
practice hours appear only inside the BTW scheduler panel
(`client/src/components/admin/btw-scheduler.tsx`).

**Required:** `GET /students/:userId/detail` returns, per enrollment:

- the credit balance by type (`getCreditBalance`)
- the output of `getOutstandingComponents` (`server/storage.ts:3397`): per
  component, the required, booked, attended and remaining hours

The page shows a row per component (Classroom, Driving practice,
Observation, Road test) with those four numbers.

**Acceptance:** with an enrollment that has 7h practice and 7h observation,
after 2h practice attended and 1h observation booked, the page shows
practice 7 / 0 booked / 2 attended / 5 remaining, and observation 7 / 1 / 0 / 6.

**Depends on:** SEC-1 (the endpoint's money-field rules).

### FIX-4: Bookings use the session's length

**Priority:** P1

**Today:** `POST /bookings` (`server/routes.ts:2241-2255`) always books and
debits 1 credit, whatever the session length. The admin booking route
(`:4275`) needs the same check. It also never sets `componentType`, so
practice and observation hours can't be told apart.

**Required:** debit `ceil(duration hours)`, or the session's
`componentType` hours, and refuse if the balance is too low. Set
`bookings.componentType` from the session. Cancellation refunds the same
amount (it already uses `creditAmount`).

**Acceptance:** booking a 2-hour session debits 2; cancelling inside the
window restores 2.

**Depends on:** SEC-2.

### FIX-5: Promotions can discount at checkout

**Priority:** P1 (the client was told this works)

**Today:** `promotions` (`shared/schema.ts:1689`) holds display fields only
(headline, badge, dates, location, linked package). Checkout price comes from
`storage.getEffectivePackagePrice` (`server/storage.ts:1017`, used at
`server/routes.ts:5487`) and never looks at promotions.

**Required:**

- Add to `promotions`: `discountType` (`NONE | PERCENT | FIXED`, default
  `NONE`), `discountValue`, optional `code`, `appliesTo` (package IDs, or all),
  and `maxRedemptions`.
- At add-to-cart and checkout, apply the best active promotion that matches
  the package, location and date (and code, if the buyer entered one). Store
  `promotionId` and `discountCents` on the enrollment and payment, and show
  the discount on the receipt, the emails and the admin payment view.
- `NONE` keeps today's banner-only behaviour.
- Public API: new optional fields only (`discountCents`, `promotionId`), plus
  an optional `promoCode` on cart and checkout.
- Refunds work from the discounted amount actually paid.

**Acceptance:** a 10% promotion on Teen package at location 2 charges 90% at
location 2 and full price at location 1. It stops after `validUntil`. An
existing storefront request with no code still works unchanged.

**Depends on:** none.

### FIX-6: Optional office approval after payment

**Priority:** P1

**Today:** a paid card enrollment moves straight to `confirmed` and gets
credits (`server/payments/activation-service.ts:220-255`). Manual approval
exists only for cash (`confirmEnrollmentManually`, `:165`). The client wants
the office to approve each new student before they continue.

**Required:** a school setting, `requireEnrollmentApproval` (default off, so
All Ages is unchanged). When it's on, a paid enrollment goes to a new
`awaiting_approval` state. Credits are granted but booking is blocked until an
admin approves it from the Enrollments page. Approving sends the "you're
approved, here's your next step" email. Payment completion still goes only
through `complete-payment.ts`.

**Acceptance:** with the setting on, a paid student can't book until
approved, and the enrollment shows in the admin "needs attention" list. With
it off, behaviour is unchanged (existing tests pass).

**Depends on:** none.

### TEST-1: Tests for the scheduling stack

**Priority:** P0

**Today:** `server/__tests__/` has no tests for sessions, bookings,
availability, BTW scheduling or reschedule.

**Required:** integration tests for `createBtwSessionAtomic`,
`cancelAndRescheduleSession`, `checkSessionConflict` (instructor and vehicle),
the slot endpoint, booking create and cancel (with the cancellation window
and credit restore), and attendance. Write them alongside FIX-1, FIX-4 and
SEC-2, so later phases build on a tested base.

---

## Phase 2: P0 scheduling and student view

### SCH-1: Drag-and-drop driving lesson calendar

**Priority:** P0 (the client's main pain point: "50 to 100 clicks" today)

**Today:** the Calendar tab of `client/src/pages/admin/schedule.tsx` (about
line 1729) shows day, week and month views. You create sessions through a
dialog, and lessons for one student from the student page
(`btw-scheduler.tsx`). Nothing is draggable. `@dnd-kit/*` is already a
dependency.

**Required:**

- A "Driving" view: a day or week grid with one column per instructor at the
  selected location, in 15-minute rows, showing each instructor's
  availability (FIX-2) shaded, plus their booked lessons.
- A side panel of "students needing driving lessons": confirmed enrollments
  at that location with remaining practice or observation hours (from
  `getOutstandingComponents`), searchable by name.
- Drag a student onto an open slot to create a lesson. Default length comes
  from the package (1h adult; 2h teen pair, see SCH-3). Instructor and
  location come from the column, and the vehicle is auto-picked (SCH-2) but
  can be changed. One confirm click; no dialog unless something conflicts.
- Drag an existing lesson to move it (this calls the existing
  `cancel-and-reschedule` logic and sends the change email). Drag its edge to
  change its length.
- Conflicts (instructor busy, vehicle busy, outside availability, not enough
  hours) show inline on hover, and the drop is refused with the reason.
- Everything uses the location's time zone (FIX-1).

**Acceptance:** the office can book a 1h adult lesson in at most 3
interactions (find student, drag, confirm), and move it to another instructor
or time by dragging. An end-to-end test covers create, move and the conflict
refusal.

**Depends on:** FIX-1, FIX-2, FIX-3, SEC-4; SCH-2 for auto vehicle.

### SCH-2: Resource matching (instructor + vehicle + student)

**Priority:** P0

**Today:** `GET /instructors/:id/slots` (`server/routes.ts:2016`) returns one
instructor's windows and busy times. The admin picks an instructor first and
then checks. Vehicles have no availability, just a status
(`shared/schema.ts:827`).

**Required:**

- `GET /api/tenants/:tenantId/scheduling/suggestions?enrollmentId&locationId&from&to&durationMin&componentType`
  returns open slots, each with a free instructor who can teach that type at
  that location (`instructorTypeByLocation`) and a free, active vehicle at
  that location, sorted by soonest.
- Vehicle availability: vehicles in `MAINTENANCE`/`INACTIVE` are excluded.
  Add date-range vehicle blocks (for example `vehicle_blocks(vehicleId,
  startAt, endAt, reason)`) for servicing.
- Respect the student's own constraints if given (preferred days and times on
  the enrollment; optional).
- `checkSessionConflict` must check the vehicle even when no instructor is
  set (today the check at `server/routes.ts:1714` runs only when
  `instructorId` is present), and must check every week of a recurring
  create, not only the first.

**Acceptance:** with 3 instructors and 2 cars, the endpoint never offers a
slot where the instructor or car is busy, blocked or outside availability.
Tests cover recurring-create conflicts.

**Depends on:** FIX-1, FIX-2.

### SCH-3: Paired teen sessions (one drives, one observes, then swap)

**Priority:** P0 **[Needs client input: Q1, Q2]**

**Today:** a BTW session is created for one enrollment with capacity 1
(`createBtwSessionAtomic`, `server/storage.ts:3507-3523`). There's no way to
put two teens with the same instructor and car and record that each drove
one hour and observed one hour.

**Required:**

- A session type, for example `BTW_PAIR`, of 2h by default (configurable),
  with capacity 2, one instructor and one vehicle.
- Each of the 2 bookings records its split: by default 1h `BTW_PRACTICE` and
  1h `BTW_OBSERVATION`, debiting the matching hours from that student
  (FIX-4). Store the split on the booking (for example `practiceMinutes`,
  `observationMinutes`).
- In SCH-1, drop a second teen onto a pair session that has one student; the
  calendar shows both names. Attendance is marked per student; if one is a
  no-show the other's practice still counts, and observation for the
  no-show isn't credited.
- If one student cancels, the session stays with one student, and the office
  can fill the seat or turn it into a solo lesson.
- Only teen packages with both practice and observation components can join
  a pair session.

**Acceptance:** two teens booked in one pair session each get 1h practice and
1h observation debited, then credited as attended. Cancelling one leaves the
other booked. The profile (FIX-3) shows both kinds of hours correctly.

**Depends on:** FIX-3, FIX-4, SCH-1.

### STU-1: One-screen student profile with search

**Priority:** P0

**Today:** `/admin/students/:userId` (`client/src/pages/admin/student-detail.tsx`)
is reached only by a link on an enrollment row
(`client/src/pages/admin/enrollments.tsx:1621`), and only if the enrollment
has a `userId`. Name search exists only as a filter on the Enrollments list
(`server/storage.ts:2709`).

**Required:**

- A global search box in the admin header. Type a name, email, phone or
  parent name and get matching students, then open the profile in one click.
  Results respect location scope (SEC-4).
- Profiles work for students without a login. Key the profile by enrollment
  email, or create the user record at enrollment, so every student has one.
- One page, top to bottom: contact and parent; permit and licence; each
  enrollment (package, location, enrolled date, approval state); hours per
  component (FIX-3); upcoming and past lessons with instructor and vehicle;
  attendance and no-shows; payments and balance owed (admin only); the
  journey and road test eligibility summary (STU-2, STU-3); notes and an
  email log (`enrollment-email-activity.tsx` already exists).

**Acceptance:** from any admin page, typing part of a student's name brings
up the profile in 2 interactions. A guest-checkout student has a working
profile.

**Depends on:** SEC-1, SEC-4, FIX-3.

---

## Phase 3: P1

### SCH-4: Students book from slots the school publishes

**Priority:** P1 **[Needs client input: Q3]**

**Today:** `GET /student/available-sessions` (`server/routes.ts:2494`) lists
every future `SCHEDULED` session with space at the school, whatever the
student bought. The school can't choose which slots students see, and the
storefront has no student login.

**Required:**

- Publishing: admins turn availability into "bookable slots" for a date
  range, location, instructor(s) and lesson type, choosing all or part of
  the free time (for example "publish next 2 weeks, mornings only", or
  publish slot by slot). Unpublished free time stays office-only.
- The student sees only published slots that match what they're entitled to:
  lesson types with remaining hours, at their enrollment's location, and not
  blocked by gates (classroom first, approval, eligibility).
- Booking a slot creates the session and booking in one transaction, using
  SCH-2's vehicle pick. Teen students can book a seat in a pair session
  (SCH-3).
- School limits (settings): how far ahead students can book, minimum notice,
  maximum future bookings per student.
- Self-reschedule and cancel within the rules, with FEE-1 fees applied.
- Expose this both in the admin SPA student portal (`/admin/my-bookings`)
  and through new `/api/public/*` endpoints, so a storefront can offer it.
  This needs a student-authenticated public flow (magic link or login token);
  design it as an addition to `docs/headless-api.md`.

**Acceptance:** a student with 5h practice remaining sees only published
practice slots at their location, books one, and sees 4h remaining.
Unpublished free time never appears. They can't book past the booking-ahead
limit.

**Depends on:** SEC-2, FIX-1, FIX-4, SCH-2; SCH-3 for teen pairs.

### STU-2: Personal teen and adult journeys

**Priority:** P1 **[Needs client input: Q4]**

**Today:** the storefront has fixed marketing pages (`teen.tsx`, `adult.tsx`,
`how-it-works.tsx` in drivorata-tenant-claude). Packages have an `audience`
field. No signed-in view tells a student where they are.

**Required:**

- A journey definition per audience, as ordered steps, each with a rule that
  says when it's complete. Teen default: Enroll and pay → Office approval
  (FIX-6) → Classroom hours → Learner permit → Driving and observation hours
  → Road test eligible (STU-3) → Road test → Done. Adult default: Enroll and
  pay → Adult course → Driving hours (if bought) → Road test.
- Steps are computed from existing data (enrollment status, attendance, hours,
  permit fields on the member, payments), not ticked by hand. Admins can
  override a step with a note.
- The student and parent see "Step N of M: done / now / next", with the one
  action to take next (for example "Book your next driving lesson").
- The same summary sits at the top of the admin profile (STU-1).
- Put the step definitions in data or config so a school can reword them,
  and STATE-1 can vary them by state.
- Send an email when a step completes (optional per school).

**Acceptance:** a teen who has paid and done classroom but has no permit on
file shows "Step 4 of 8: upload your learner permit". An adult with only a
road test package shows a 2-step journey.

**Depends on:** FIX-3, FIX-6; STU-3 for the eligibility step.

### STU-3: Road test eligibility

**Priority:** P1 **[Needs client input: Q5]**

**Today:** the only rule is that in-class must finish before BTW or road test
booking (`inClassGate`, `server/storage.ts:3453-3458`). There's no eligibility
date and no idea of money owed, because every payment is full up front.

**Required:**

- `GET /api/tenants/:tenantId/enrollments/:id/road-test-eligibility`
  returning `{ eligible, eligibleFrom, completed[], outstanding[], amountOwedCents }`.
- Rules, stored as school settings with Texas defaults to confirm with the
  client: required classroom, practice and observation hours attended;
  permit held for N days (needs a `permitIssuedAt` date on the member); a
  minimum age for this audience; and no money owed.
- Money owed: unpaid fees (FEE-1) plus any unpaid balance if part payments
  arrive later.
- Booking a `ROAD_TEST` session is refused when not eligible, with the
  reasons; admins can override with a note.
- Shown on the profile (STU-1) and as a journey step (STU-2).

**Acceptance:** a student with all hours done, a permit issued 150 days ago
(rule is 180) and a $50 no-show fee unpaid shows "not eligible; eligible from
<date>; owes $50", and road test booking is refused until both are fixed.

**Depends on:** FIX-3, FEE-1.

### FEE-1: No-show and rescheduling fees

**Priority:** P1 **[Needs client input: Q6]**

**Today:** bookings can be marked `NO_SHOW` (`server/routes.ts:2334-2350`). A
cancellation inside `tenants.cancellationWindowHours` (default 24) forfeits
the credit (`:2280-2331`). No money is charged and there's no fee record.

**Required:**

- School settings: no-show fee, late-cancel/reschedule fee (and its window),
  whether the lesson's hours are also forfeited, and whether fees block
  booking until paid.
- A `student_charges` table (enrollment, booking, type, amount, status
  `OWED|PAID|WAIVED`, waiver note). It's created automatically on no-show and
  late reschedule or cancel; admins can waive or add charges by hand.
- Students pay owed charges through the existing checkout. A charge is marked
  PAID only through `complete-payment.ts`. Cash is accepted at the office.
- Charges show on the profile (STU-1), feed `amountOwedCents` (STU-3), and
  appear in the Payments page.
- Emails: "you were marked absent; a $X fee applies".

**Acceptance:** marking a booking NO_SHOW with a $40 fee creates an OWED
charge, emails the student, and (if set) blocks new bookings. Paying it by
card marks it PAID, and waiving it clears the block.

**Depends on:** SEC-2; FIX-6 not required.

### DOC-1: Fill the school's PDF forms automatically

**Priority:** P1 **[Needs client input: Q7]**

**Today:** `server/enrollment-pdf.ts` and `server/toolkit-pdf.ts` draw our own
PDFs with pdfkit. Nothing fills an existing PDF form.

**Required:**

- Admins upload a PDF form (to R2, as `/objects/uploads/<uuid>`) and map each
  of its fields to student data (name, DOB, address, permit number, parent,
  instructor, hours completed, dates, school info). Support AcroForm fields,
  plus fixed x/y text placement for flat PDFs. Use `pdf-lib` (add it to the
  build allowlist).
- From the profile (STU-1), "Print forms" picks one or more templates and
  produces one filled PDF, ready to print and sign.
- Record who generated which form and when. Optionally store the signed scan
  back on the student (upload).
- Forms can be tied to a package or journey step, for example "show the
  permit application form at step 4".

**Acceptance:** with a real form from the client, the mapped fields fill
correctly for a sample student and print on letter paper without overflow.

**Depends on:** STU-1.

---

## Phase 4: P2

### SHOP-1: Buy more from the student account

**Priority:** P2

**Today:** upsells work at checkout (`packages.availableAsUpsell`,
`package_upsell_dependencies`, `shared/schema.ts:385`, tested in
`simple-packages-and-upsells.test.ts`). A signed-in student can't buy
anything after the first order.

**Required:** the student portal (and a public endpoint for the storefront)
lists add-ons the student is eligible for (for example extra driving hours,
road test), using the same dependency rules. Purchase uses the existing cart
and checkout, linked to the student's existing enrollment, so the hours add
to their balance (a new `PACKAGE_GRANT` on that enrollment), not a new
student record. Suggest "you have 0 driving hours left; add 2 hours" on the
journey (STU-2).

**Acceptance:** a student with 0 practice hours buys a 2-hour add-on from
their account, and after payment their balance shows 2 hours on the same
enrollment.

**Depends on:** SEC-1, SCH-4 (student auth for the public flow).

### SCH-5: Vehicle purpose and smarter scheduling

**Priority:** P2 **[Needs client input: Q8]**

**Today:** vehicles have only a location and a status (`shared/schema.ts:827`).

**Required:**

- Vehicle `purposes`: `LESSON`, `PAIR`, `ROAD_TEST` (more than one allowed).
  SCH-2 only picks vehicles that fit the session type.
- Optional buffer time between sessions per vehicle (cleaning, travel).
- The suggestion ranking prefers: the student's previous instructor, fewer
  gaps in the instructor's day, and filling pair seats before opening new
  pair sessions.

**Acceptance:** a road test can only be given a road-test vehicle, and
buffers are respected.

**Depends on:** SCH-2, SCH-3.

### WEB-1: DFW Driving School storefront, or their own site through the API

**Priority:** P2 (separate repo)

**Today:** `drivorata-tenant-claude` is built for All Ages only (school
name, copy, the Texas text, and fixed location content). The headless API
(`/api/public/*`, `docs/headless-api.md`) is what any storefront uses.

**Required (decide with the client which path):**

- **Path A, new storefront:** DFW's own repo,
  `drivorata-tenant-dfw-driving-school`, started from a copy of the All Ages
  storefront, in its own Railway project. Black and yellow theme, 3
  locations, location → package → enroll flow, and the teen and adult
  journey pages (STU-2). Detailed in that repo's
  `docs/DFW-STOREFRONT-REQUIREMENTS.md` (`DFW-0`).
- **Path B, their existing site:** give their web developer an API key, the
  headless guide, and the student-auth flow from SCH-4.

**Acceptance:** a student can pick any of the 3 locations, see that
location's packages and prices, and enroll.

**Depends on:** FIX-5 (promo codes), SCH-4 (self-scheduling), STU-2.

---

## Phase 5: future

### STATE-1: Support states other than Texas

**Priority:** Future

**Today:** `locations.state` defaults to `TX`. TDLR wording is hard-coded in
the admin UI (`btw-scheduler.tsx:19,182`,
`wizards/private-lesson-wizard.tsx:393,400`), the PDFs (`toolkit-pdf.ts`),
the reference guides, and about 118 places in the storefront. Rules such as
the classroom-first gate are code, not settings.

**Required:** a state profile (requirements per audience, journey steps,
road-test rules, form templates, regulator name and wording) selected by each
location's state. Texas becomes the first profile. Move the UI text into it.

**Acceptance:** adding a second state profile changes the journey, the
eligibility rules and the wording for that state's locations, with no code
change.

**Depends on:** STU-2, STU-3, DOC-1.

---

## Open questions for DFW Driving School

| # | Question | Blocks |
|---|---|---|
| Q1 | Teen pair session: always 2h (1h drive + 1h observe each)? Does the split vary? Can a pair be adult + teen? | SCH-3 |
| Q2 | If one teen in a pair doesn't show up, does the other still drive the full hour, and does the no-show get any observation credit? | SCH-3, FEE-1 |
| Q3 | How do you decide which slots to publish (how far ahead, which instructors)? How far ahead may students book, and what's the minimum notice? | SCH-4 |
| Q4 | What exact steps should teen and adult students see, in what order and wording? Which documents (permit, ID) do you collect at which step? | STU-2, DOC-1 |
| Q5 | Road test eligibility rules: hours required by type, permit holding period, minimum age, and whether any money owed blocks the test? Do you run road tests in-house? | STU-3 |
| Q6 | No-show fee amount, reschedule/late-cancel fee and window, whether hours are also lost, and whether fees must be paid before the next booking? | FEE-1 |
| Q7 | Send the PDF forms you fill today, and which ones go with which package or step. | DOC-1 |
| Q8 | How many vehicles at each location, and which can be used for lessons, pair sessions and road tests? Do instructors keep one car? | SCH-2, SCH-5 |
| Q9 | Should the office approve every new student after payment, or only some packages? | FIX-6 |
| Q10 | Do promotions need codes, or apply automatically? Percent or fixed amount? Do they stack? | FIX-5 |
| Q11 | New storefront (Path A) or keep your current site and connect it (Path B)? If B, who is your web developer? | WEB-1 |
| Q12 | Which other tools are you replacing (scheduler name, CRM, payments)? Is there data to import? | Phase 2 planning |
