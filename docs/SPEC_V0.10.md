# SPEC v0.10 — Fees & Bursar

**Theme:** a school can define what it charges, record what it collects, let parents choose how to pay, and know who owes what.
**Rule:** one theme. Payments are recorded by the school's staff, helped by a payment notice from the parent. Automatic payments (Paystack) are not planned; they could be added later on the same ledger. Anything not named in §2 is out.
**Status:** APPROVED 2026-12-05 (draft 5). Q6, Q8, Q9 and refund authority are resolved; Q1, Q2, Q3, Q5, Q7, Q10 and Q11 stand on their recommended answers unless changed before the plan.
**Inputs to verify before the plan (Step 0, read-only):** how a class arm relates to a class level in `schema.prisma`; whether a student already has a day/boarding field; whether a school already has a logo field; how the role enum and JWT role claim are defined; `lock-keys.ts` and `runLockedTransaction`; the report-card print component (reused for receipts); `schoolToday()` in `packages/shared/src/school-time.ts`.

## 1. Why this, why now
Fees was the first thing a real proprietor asked for. Today a school with ScholaMetric still tracks money on paper or in a separate spreadsheet. The value is simple: one place that answers "what does this child owe, when is it due, what has been paid, and where is the receipt".

## 2. Scope

**In**
- A fixed `BURSAR` staff role (a minimal, hard-coded role; the general Roles & Permissions foundation comes later and will absorb it). The Bursar is the school's money clerk: they generate charges, record payments made at the school or by transfer, print receipts and see who owes what.
- **Fee schedule**: per term, per class level and per **student type (day or boarding)**, set by the Admin or Proprietor, made of named line items (tuition, boarding, PTA levy, books, uniform ...). All items are compulsory. There are no optional or one-off items in this version (the proprietor confirmed: no lunch, no exam fees, no registration fee).
- **Charges**: generating a term's charges onto students' accounts from the schedule, per class arm or per single student (late joiners).
- **Student ledger**: an append-only list of entries (charge, adjustment, payment, reversal). The balance is computed from it, never stored.
- **Adjustments**: discount, scholarship or waiver, as a negative entry with a mandatory reason.
- **Payments**: manual recording (cash, bank transfer, POS, other) with amount, date, reference, and a sequential per-school **receipt number**. Part payments allowed.
- **Transfer narration helper**: on each child's Fees page the parent sees a ready-to-copy line to put in the bank transfer's description, containing the parent's name, "School fees" and the child's full name, class and admission number. This lets the Bursar match every transfer to the right child at a glance.
- **Payment notices**: after transferring, a parent can tell the school ("I have paid"): the child, the amount, the transfer date and the bank reference. A notice is only a claim. It does not change any balance. The Bursar compares it with the school's bank statement and either **confirms** it (which creates the real payment and receipt, with the amount the bank actually shows) or **rejects** it with a reason. The parent sees the notice's status (pending, confirmed, rejected). The Bursar can also record a payment with no notice (cash at the desk, or a transfer the parent never reported). This is how "the accountant applies the transfer and the site updates" works.
- **Payment plans**: the school offers a fixed list of plans (for example "Full payment", "Two instalments", "Three instalments"), each splitting a term's fees into parts with due dates. A parent chooses one of the offered plans for their child for a term; the Admin approves or rejects the choice. Parents cannot create or change plans. A plan only decides *when* parts fall due; it never changes *how much* is owed.
- **Refunds of overpayments**: when a student's account is in credit (the family has paid more than is owed, for example after a payment too large or a child leaving), the Admin or Proprietor can record a refund of up to the credit amount. The app records it, prints a simple refund voucher and updates the balance; the school pays the money out itself.
- **Reversals**: a payment or a refund is never edited or deleted; a mistake is corrected by a reversing entry with a reason.
- **Arrears**: they carry forward naturally because the ledger is per student, not per term.
- **School payment details**: the Admin or Proprietor publishes the school's bank account (bank name, account name, account number) with free-text instructions. Every parent sees it on their Fees page; staff see it too. The app does not move money in this version.
- **Fee status and progress bar**: management and the Bursar see how much of the school's fees is collected (overall, per class, per student). A parent sees, for each child, a progress bar showing the percentage of the current term's fees paid, with the amount paid, the amount owing, the next due date and any earlier arrears.
- **Reports**: debtors list per class and per term; collection summary per term and per day.
- **Professional receipt** (client-side print, same approach as report cards): school logo and name, address, receipt number, date, student name, class and admission number, term, itemised fees, amount in figures and in words, payment method and reference, balance after this payment, the Bursar's name, a signature line and an optional school stamp image.

**Out (stays out)**
Paystack or any automatic payment or virtual account (not planned); SMS/email reminders (arrive with Messaging); late-payment penalties (the proprietor charges none); withholding results or report cards over unpaid fees (the proprietor does not want it); refunds of anything other than an overpayment (a refund returns only money paid beyond what is owed), and sending the money itself (the app records a refund; the school pays it out by bank transfer or cash); salary and staff payments (own later version, see §10); multi-currency; tax; accounting-software export; per-school configurable fee policies; optional or one-off fee items.

## 3. Money rules (non-negotiable)
- Currency is Naira. **All amounts are stored as integer kobo**; there are no floats anywhere in the code path (DB, API, shared types, UI state). Percentages are stored as integer basis points (10000 = 100%).
- Inputs are validated as positive integers in kobo; the UI accepts naira (whole or with two decimals) and converts once, at the edge.
- Sums are done in the database or in integers. Display formatting (`₦1,250,000.00`) happens only at render.
- Every date is school-local (`schoolToday()`, Africa/Lagos), never the host or browser clock.

## 4. Data model (all tables carry `school_id`; cross-tenant access returns 404)
- `students` gains a `residency` value (DAY or BOARDING) if Step 0 finds none; existing students default to DAY. **Only the Admin or Proprietor sets it; parents never choose it.** A school setting says whether the school has boarders at all; when it is off, nothing about boarding appears in the app and every student is DAY. The student's fees then follow their residency automatically: a boarder is charged from the boarding schedule, a day student from the day schedule. If residency changes after charges were generated, the issued charges stay as they are and the Admin corrects the difference with a charge or an adjustment (reason required).
- `fee_schedules`: school, term, class level, residency, unique on (school, term, class level, residency).
- `fee_schedule_items`: schedule, name, `amount_kobo`, position.
- `ledger_entries`: school, student, optional term, `type` (CHARGE, ADJUSTMENT, PAYMENT, REFUND, REVERSAL), `amount_kobo` (always positive; the type fixes the sign), `description`, optional `schedule_item_id`, `method` and `reference` (payments and refunds), `receipt_number` (payments only) and `refund_number` (refunds only), `reverses_entry_id` (reversals only, unique, so a payment or a refund can be reversed once), `reason` (adjustments and reversals, required), `entry_date` (school-local date), `recorded_by_user_id`, `created_at`. **No update or delete path exists** in the API or the service layer.
- `receipt_counters`: school, `last_number` and `last_refund_number`. One row per school, incremented under a lock (receipts and refund vouchers are numbered separately, each without gaps).
- `school_payment_details`: school, label, bank name, account name, account number, free-text instructions, `is_active`, updated-by and updated-at. A school may have more than one; parents see all active ones. Every change keeps the previous values in an audit trail, because a wrong account number shown to parents is a real fraud risk.
- `payment_plans`: school, name, `is_default`, `is_active`. `payment_plan_parts`: plan, position, `share_basis_points`, due rule (a number of days after the term start). The parts of a plan must add up to exactly 10000. Part amounts are computed in integer kobo and the last part takes the rounding remainder, so the parts always add up to the term's total.
- `student_plan_selections`: school, student, term, plan, status (REQUESTED, APPROVED, REJECTED), requested-by, decided-by, decided-at, optional note. One approved selection per student and term. A student with no approved selection follows the school's default plan.
- `payment_notices`: school, student, the parent user who sent it, `amount_kobo` (as claimed), transfer date, bank reference, status (PENDING, CONFIRMED, REJECTED), decided-by, decided-at, reason (required when rejected), and `ledger_entry_id` (set when confirmed, unique, so a notice can become a payment only once). The confirmed payment carries the amount the Bursar enters from the bank statement, which may differ from the claim; both numbers stay on record.
- Receipt assets: a school logo and an optional stamp image, stored through the existing storage layer (Step 0 checks what the school record already has).
- Balance (a positive number is owed, a negative number is a credit) = sum(CHARGE) − sum(ADJUSTMENT) − sum(PAYMENT) + sum(REFUND) + sum(REVERSAL of a payment) − sum(REVERSAL of a refund). Term-level amounts are computed on read by applying payments to the oldest charges first (FIFO), so "this term owes X, arrears from earlier terms Y" is always derivable and never stored.

## 5. Rules
- **Progress bar rule**: "term fees paid %" = the part of this term's charges that payments cover (oldest charges first, so earlier arrears are cleared before this term's), divided by this term's charges, capped at 100%. Arrears from earlier terms are shown on a separate line, never hidden inside the percentage. A student with no charges generated yet shows "No fees set for this term", not 0%.
- **Plan status rule**: for a student on a plan, each part has a due date. The status is computed on read: ON TRACK (paid so far covers everything due to date), DUE (a part is due today or within the next 7 days and not yet covered), OVERDUE (a due date has passed and the amount paid so far is less than the amount due to date). Status is information only; it never blocks anything.
- **Plan selection rule**: a parent can request a plan only from the school's active list, only for a term whose charges exist, and only for their own children. The Admin or Proprietor approves or rejects, and a rejected request can be re-requested. Changing an approved plan mid-term needs a new request and approval, and never rewrites past due dates already passed.
- **Payment details changes are audited** (who, when, old and new values) and are visible to the Proprietor.
- **Generate charges**: for a class arm or one student, creates one CHARGE entry per item of the schedule that matches that student's class level and residency for the chosen term. Generating twice for the same student, term and item is refused (409), so a double click cannot double-charge. A student with no matching schedule is reported back in the response, not silently skipped.
- **A schedule edited after charges exist never changes issued charges.** A correction is a new charge or an adjustment.
- **Payment**: amount must be positive; it may exceed the current balance (an overpayment shows as a credit balance, it is not an error). Receipt numbers are sequential per school with no gaps for successful payments.
- **Reversal**: references one PAYMENT or one REFUND, requires a reason, can only happen once per entry, restores the balance, and keeps both rows visible on the ledger and the receipt history. A payment cannot be reversed if doing so would leave a refund covering money that is no longer there (the refund must be reversed first).
- **Student leaving**: no automatic proration. The balance stays on the ledger. If the school decides not to charge the unused part of the term, the Admin or Proprietor writes it off with an adjustment (reason required). If that leaves the family in credit, the Admin or Proprietor can refund the credit (the proprietor's rule: refunds are for overpayments only).
- **Refund rule**: only the Admin or Proprietor can record one; the amount must be positive and no larger than the account's credit at that moment (checked under the student's lock, so a refund and a payment arriving together cannot overdraw it); it needs a reason, a method and a reference; it gets its own sequential refund-voucher number; it can be reversed once, with a reason, like a payment. A refund never creates or settles any other charge.
- **Late payment**: no penalty or late fee exists in the system. "Overdue" (from a payment plan) is information only.
- **Payment notice rules**: a parent can send a notice only for their own child; a notice never changes a balance by itself; a notice can be confirmed or rejected exactly once; confirming it creates one PAYMENT entry and one receipt in the same locked transaction; two staff confirming at the same time cannot create two payments.
- **Who can do what**

| Action | Teacher | Bursar | Admin | Proprietor | Parent | Student |
|---|---|---|---|---|---|---|
| Set fee schedules and payment plans | no | no | yes | yes | no | no |
| Mark a student as day or boarding | no | no | yes | yes | no | no |
| Generate charges | no | yes | yes | yes | no | no |
| Record payment, print receipt | no | yes | yes | yes | no | no |
| Adjustment (discount/waiver) | no | no | yes | yes | no | no |
| Reverse a payment or a refund | no | no | yes | yes | no | no |
| Refund an overpayment (credit balance only) | no | no | yes | yes | no | no |
| Publish school payment details | no | no | yes | yes | no | no |
| See school payment details | no | yes | yes | yes | yes | no |
| Request a payment plan (own child) | no | no | no | no | yes | no |
| Approve or reject a plan request | no | no | yes | yes | no | no |
| Send a payment notice ("I have paid", own child) | no | no | no | no | yes | no |
| Confirm or reject a payment notice | no | yes | yes | yes | no | no |
| See overall fee status, reports | no | yes | yes | yes | no | no |
| View own child's balance, plan status, receipts | no | no | no | no | yes | no |

  Teachers never see fee data (the proprietor confirmed). Students do not see fees in this version (see §9, Q2).
- **Concurrency**: every ledger write takes a per-student advisory lock; receipt numbering additionally takes a per-school lock. The acquisition order is fixed (student, then school receipt counter), is added to `lock-keys.ts`, and runs through `runLockedTransaction` so lock timeouts map to the existing retryable 409/503.
- **Audit**: every entry records who created it and when; reversals and adjustments also record their reason; plan decisions record who decided.

## 6. API (module `fees`, sketch; exact shapes in the plan)
- `GET/POST/PATCH /fees/schedules`, items nested. `GET/POST/PATCH /fees/plans`, parts nested.
- `POST /fees/charges/generate` (class arm or student, term).
- `GET /fees/students/:id/ledger` (entries, balance, term breakdown, plan status).
- `POST /fees/students/:id/payments`, `POST /fees/students/:id/adjustments`, `POST /fees/students/:id/refunds`, `POST /fees/entries/:id/reversal` (a payment or a refund).
- `GET /fees/reports/debtors?term&classArm`, `GET /fees/reports/collections?term|date`, `GET /fees/overview`.
- `GET/POST/PATCH /fees/payment-details` (read for staff and parents of the school; write for Admin and Proprietor).
- `GET /me/children/:id/fees` (parent, read-only, reuses `assertChildBelongsToCaller`): balance, term breakdown, progress percentage, plan status, next due date, receipts. `POST /me/children/:id/fees/plan-requests` for the parent's plan choice.
- `GET /fees/plan-requests` and `PATCH /fees/plan-requests/:id` (Admin and Proprietor decide).
- `POST /me/children/:id/fees/payment-notices` and `GET` of the parent's own notices; `GET /fees/payment-notices?status` and `POST /fees/payment-notices/:id/confirm` or `/reject` (Bursar, Admin, Proprietor).
- Class lists and report pages must handle 100+ students.

## 7. Build steps (plan, approve, build, PROVE, commit, push, diff review)
0. **Read-only check** of the inputs listed at the top; findings feed the plan.
1. **Data model + schedules + BURSAR role.** Migration, shared types (kobo, basis points), role added without breaking existing role checks, residency on students, schedule CRUD, seeded `bursar@sunrise.test` and a seeded day and boarding schedule for the walk.
2. **Charges + ledger read.** Generation (idempotent, reports unmatched students), balance and FIFO term breakdown as pure functions with unit tests, adjustments.
3. **Payments + receipts + refunds + reversals + payment notices.** Locking, sequential receipt numbers, reversal rules, audit fields, and the notice flow (send, confirm into a payment, reject).
4. **Payment plans.** Plan definitions, parent selection, Admin approval, computed plan status as a pure tested function.
5. **Reports + overview.** Debtors, collections, collected-percentage, aggregated in SQL.
6. **Staff frontend.** A "Fees" hub (schedules and plans, generate charges, record payment with student search, ledger page, plan approvals, payment details, debtors, collections), reachable by role, 100+ students handled.
7. **Parent frontend + professional receipt.** Progress bar, balance, payment details, plan choice, receipt list and the print layout.
8. **Fresh-stack acceptance walk** (`WALK_V0.10.md`) with a Bursar hat, an Admin hat and a Parent hat, then tag **v0.10.0**.

Order rationale: money logic and its proofs (steps 1 to 5) land before any screen depends on them. The frontend is two explicit steps because the spec has forgotten the frontend before.

## 8. Proof (what "done" means)
- **Tenant isolation**: e2e that school A's staff cannot read, write or generate anything for school B (404).
- **Role matrix**: e2e for every cell in §5, including a parent seeing only their own children and a teacher getting 403 everywhere.
- **Money correctness**: property-style unit tests that balance equals the sum of entries for random sequences; FIFO breakdown; plan parts always add up to the term total; a test that fails if any amount path produces a non-integer.
- **Concurrency**: parallel payments for one student produce unique, gap-free receipt numbers and the correct balance; parallel generate-charges for the same student and term creates each charge once.
- **Append-only**: no route or service method updates or deletes a ledger entry (checked by a test that scans the module's public surface).
- **Reversal**: a payment reverses once; a second attempt returns 409; the balance returns to its pre-payment value. A payment that a refund depends on cannot be reversed until the refund is.
- **Refunds**: a refund larger than the credit is rejected; a refund on an account that is not in credit is rejected; only Admin and Proprietor can create one; a refund and a payment arriving at the same moment cannot overdraw the credit; refund vouchers are numbered without gaps; the balance formula holds for random sequences that include refunds and their reversals.
- **Payment notices**: a notice changes no balance until confirmed; a parent cannot send one for another family's child; a notice is confirmed or rejected only once; two simultaneous confirmations create exactly one payment and one receipt; the confirmed amount (from the bank statement) is what counts, not the claimed one.
- **Plans**: a parent cannot pick a plan outside the school's active list or for another family's child; only Admin or Proprietor can approve; status is correct for ON TRACK, DUE and OVERDUE at the boundary dates.
- **Payment details**: a parent sees the active details of their own school only; only Admin and Proprietor can change them; every change is audited.
- **Progress bar**: unit tests for 0%, partial, exactly 100%, overpayment (capped at 100%), arrears present, and "no charges yet".
- **Receipt**: the printed layout shows every field in §2, with the amount in words matching the figure for a range of amounts including kobo.
- **Walk**: Bursar records a part payment, prints a receipt, reverses a mistaken one; a parent picks a plan, the Admin approves, the status updates after a payment; the debtors list is correct.
- Typecheck, lint, web and api suites green; CI green on every commit including the existing non-UTC timezone runs.

## 9. Questions

**Answered by the proprietor (2026-12-04):** no lunch, exam or registration fees; day and boarding fees differ (the Admin or Proprietor marks each child as day or boarding; parents do not choose); parents choose from a school-defined list of payment plans and the admin approves; class teachers must not see fee data; the school does not withhold results over unpaid fees; receipts must look professional; refunds only for an overpayment (the school pays the money out itself; the app records it); no late penalties; the school accountant records transfers by hand (helped by the parent writing their name, the reason and the child on the transfer), so Paystack is probably not needed.

**Still open (recommended answers in brackets):**
- **Q1, ledger or one invoice per term?** [Ledger; it is the foundation Paystack payments will also land on.]
- **Q2, can students see their own fees?** [No, parents only.]
- **Q3, can a Bursar reverse a payment or give a discount?** [No: Admin and Proprietor only.]
- **Q5, overpayments.** [Allowed, shown as a credit balance, applied to the next term's charges by the same ledger maths, or refunded by the Admin or Proprietor on request (the proprietor confirmed refunds are for overpayments).]
- **Q6, who sets fees and plans?** [Resolved 2026-12-05: the Admin and the Proprietor both set fees and plans, mark students day or boarding, publish payment details and approve plan choices. Refunds are Admin and Proprietor only (confirmed).]
- **Q7, "send" the account details?** [Parents see them in the app (and a dashboard card); nothing is pushed to their phones until Messaging.]
- **Q8, plan wording.** I read "they select the terms we offer, they don't make terms, admin approves" as: the school defines the plan list, parents choose from it, and the Admin approves each choice. [Resolved 2026-12-05: confirmed; the Admin or Proprietor creates the list.]
- **Q9, a child leaves mid-term.** [Resolved as far as the app goes: no automatic proration; the Admin writes off any unused part with a reason; if that leaves the family in credit, the credit can be refunded. The school's own policy on charging the full term or only the part used stays a human decision.]
- **Q11, proof of payment.** [Payment notices in this version are text only (child, amount, date, bank reference). Attaching a screenshot of the transfer is easy to add later through the existing file storage if the Bursar asks for it.]
- **Q10, salary and staff accounts.** [Queue it as its own version after Fees; see §10.]

## 10. What comes after
- **Online fees (Paystack): not planned.** The proprietor prefers manual recording by the school accountant, with payment notices from parents. If a school ever wants automatic payments, a confirmed Paystack transfer would be added to the same ledger as a PAYMENT, and nothing built here would need to change.
- **Payroll (queued, own version).** The proprietor wants teachers' and staff bank accounts linked so salaries can be paid. That is a separate, sensitive theme (staff bank details, pay runs, payslips, deductions) and gets its own spec after online fees.
- v0.9.1 backlog remains: `HomeworkFormDialog` duplicate-key warning (deferred to the UI polish version), local-only e2e hangs, the unexplained 401/404 shape, the idle-in-transaction lock holder, and a Node 20 actions deprecation warning in CI. Messaging follows, then the UI polish version.
