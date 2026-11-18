# Classic Café — V1.5 Payment Desk (draft)

Status: **draft only. No V1.5 code has been written.** This plan is waiting for
the owner's answers to §12 before any slice is approved.

Branch: `v1-staff-ops` (V1.5 work starts only after V1 is accepted).
Companion files: `AGENTS.md`, `PROGRESS.md`, `docs/V1_PLAN.md`.

V1.5 adds one thing: a staff member can check whether a bank payment belongs to
an order, without trusting a customer's word and without a second login system.
The Payment Desk is part of this app, not a second source of truth.

---

## 1. Principles fixed by the owner

These are not proposals. They are the rules V1.5 must satisfy.

1. The Payment Desk uses the existing staff accounts, roles and audit log. There
   are no separate PINs, no separate logins, and no second account list.
2. A payment result attaches to an order.
3. An override is manager-only, needs a reason, and records the manager's name
   and time.
4. A payment reference can belong to only one order. This is enforced by a
   database unique constraint inside one transaction, with a test where two
   checks carrying the same reference arrive at once.
5. Only the parsed fields and a hash of the SMS or receipt are stored. The full
   message is never stored.
6. The possible results are exactly: **Verified, Underpaid, Overpaid, Duplicate,
   Wrong receiver, Can't confirm**.
7. The screen is never green when the check could not run.
8. The app never claims money arrived without a bank-side source.

---

## 2. What the Payment Desk is

A small staff workflow, inside the existing staff app:

- a bank-side SMS or receipt is received or handed to the app;
- the app parses a limited set of fields and hashes the source;
- the check is matched to one order and run;
- one of the six results is recorded and shown on that order;
- a manager may override the operational decision, with a reason, and the audit
  log keeps both the original result and the override.

It does **not** move money, refund money, reconcile a bank account, or replace
the bank's own statement. It only answers: "Does this bank-side payment evidence
support this order?"

### Bank-side source

A source is bank-side only when it comes from the bank's own channel, for
example:

- a bank SMS delivered to a phone/SIM controlled by the café;
- a receipt or statement exported from the bank's own app or system.

A customer's screenshot, a photographed receipt handed over by the customer, a
verbal claim, or a message forwarded by the customer is **not** a bank-side
source. It may start a check, but by itself it can only produce
**Can't confirm**. It can never produce **Verified**.

---

## 3. How it joins the app

### 3.1 One app, one database, one audit log

The Payment Desk joins as a new staff-facing area in this application:

- same `server.js` and static staff app;
- same `data/orders.db` and the same `STAFF` table;
- same signed session cookie and server-side role checks in `src/api.js`;
- same append-only `AUDIT_LOG` and `audit()` helper;
- same backup and restore-check scripts.

It does **not** get its own database, its own user list, its own password, or its
own audit file.

### 3.2 If a separate desk program already exists

If the Payment Desk exists as a separate local program or phone listener, it
joins as an **ingestion client**, not as a second server of record:

- it reads the bank-side source and posts only the parsed fields plus the source
  hash to the app;
- the app still owns the order match, the unique reference, the result, the
  override and the audit entry;
- the client never writes the database directly.

That client needs a way to authenticate that is not a human login. The proposed
shape is a local-only endpoint plus a secret from the environment or a
gitignored file. The audit entry records it as a service actor, never as a
staff account. This is question 14 in §12.

### 3.3 Network and portability

V1.5 follows `AGENTS.md` rules 23–26:

- the app still binds to `127.0.0.1` unless `HOST` says otherwise;
- the Payment Desk is never exposed to the internet or the customer Wi-Fi;
- bank names, receiving accounts, currencies, parser settings and report labels
  come from environment variables or config, never from hard-coded values;
- no part of the design assumes one particular host or one café PC.

---

## 4. Proposed roles

These are proposals, not approved. They follow the existing V1 roles.

| Action | Waiter | Kitchen | Manager | Owner |
|---|---|---|---|---|
| See a payment result on an order | yes | no | yes | no (summary only) |
| Start or attach a payment check | yes | no | yes | no |
| Override a result | no | no | yes | no |
| Configure receiving accounts / parser settings | no | no | yes | no |
| See the payment summary | no | no | yes | yes, read-only |

Kitchen has no payment access. The owner never gets a write permission. Every
route checks the role on the server; hiding a button is not access control.

A `mustChangePassword` session still cannot use the Payment Desk until the
person sets their own password, exactly like the rest of the staff app.

---

## 5. Proposed data model

All amounts are integer minor units, like V1 expenses. Currency comes from
config. No table stores the full SMS or receipt text.

### `PAYMENT_REFERENCES`

The one-order rule lives here.

- `id`
- `reference_normalized` — unique, indexed
- `order_id` — foreign key to `ORDERS`
- `created_at`

One row means "this bank reference now belongs to this order." The unique
constraint is the enforcement, not a `SELECT` before an `INSERT`.

### `PAYMENT_CHECKS`

Every check attempt, immutable.

- `id`
- `order_id` — foreign key to `ORDERS`
- `reference_id` — foreign key to `PAYMENT_REFERENCES`, nullable when no usable
  reference was parsed
- `status` — one of the six results
- `amount_minor`, `currency`
- `receiver_ref` — the configured receiving account this payment names, if any
- `paid_at` — the bank's payment time, when parsed
- `source_kind` — for example `bank_sms` or `bank_receipt`
- `source_hash` — a hash of the exact source bytes, never the bytes themselves
- `parser_version`
- `reason_code` — a stable machine code for why Can't confirm was returned
- `checked_at`
- `checked_by` — the staff username, or a service marker for automatic ingestion
- `created_at`

### `PAYMENT_OVERRIDES`

Append-only. A correction never edits `PAYMENT_CHECKS`.

- `id`
- `check_id` — foreign key to `PAYMENT_CHECKS`
- `new_status`
- `reason`
- `manager_username`, `manager_name`
- `created_at`

The effective status shown to staff is the latest override if one exists,
otherwise the original check status. The original result is always visible.

### Storage limits

- The raw SMS or receipt is hashed and discarded. It is never written to the
  database, the audit log, a backup, or a log line.
- Parsed fields are limited to what the check needs: amount, currency,
  reference, receiving account, payment time, source kind and parser version.
- Sender name, sender phone number, account holder name, customer name and any
  free text are not stored. If the parser must read them to find the payment,
  they are discarded before the result is saved.
- The source hash should be a keyed hash (HMAC-SHA-256) using a local secret, not
  a bare hash of a short, guessable message. The exact key is question 13.

---

## 6. The six results

The status set is fixed. The meanings below are proposed wording for approval.

| Result | Meaning | Green? |
|---|---|---|
| **Verified** | A bank-side source was read, every check ran, the receiver is the café's configured account, the reference is new and owned by this order, and the amount equals the order total. | yes |
| **Underpaid** | The payment is bank-side and belongs to this order, but the amount is less than the order total. | no |
| **Overpaid** | The payment is bank-side and belongs to this order, but the amount is more than the order total. | no |
| **Duplicate** | The reference is already owned by another order. The second check is recorded against the order being checked, but it does not take ownership. | no |
| **Wrong receiver** | The payment names a receiving account that is not one of the café's configured accounts. | no |
| **Can't confirm** | Any check could not run or could not be completed: no bank-side source, parser failure, missing reference, missing amount, low confidence, bank feed unavailable, ambiguous order, database or timeout failure. | no |

### Status precedence

When more than one fact is true, the result must be the most serious established
fact, and an unrun check always blocks **Verified**. A proposed precedence,
needing approval:

1. Wrong receiver
2. Duplicate
3. Can't confirm
4. Underpaid
5. Overpaid
6. Verified

The important invariant is not the exact order: **Verified requires every check
to have run successfully against a bank-side source.**

### Never green when the check could not run

- The default state before any check is neutral: **Not checked**.
- A loading state is neutral, never green.
- A timeout, parser exception, missing config, unavailable bank source or
  database error produces **Can't confirm**, not Verified.
- If the server cannot complete the check, the response is an error or
  Can't confirm. The UI never falls back to a green state.
- A manager override is visually distinct from bank verification. It may change
  the operational decision, but it must not be presented as "the bank confirmed
  the money."

---

## 7. Matching and transaction flow

### 7.1 How a check finds its order

The order match must be explicit or deterministic, never guessed silently. The
proposed order of preference:

1. The staff member selects the order first, then attaches the bank source to it.
2. The bank transfer description contains a reference the app itself issued and
   can resolve to exactly one order.
3. If neither is true, or more than one order matches, the result is
   **Can't confirm** until a person chooses the right order.

The exact matching rule is question 4.

### 7.2 One transaction for ownership and result

The check runs in one database transaction:

1. Normalize the reference (trim, case, spaces, and any bank-specific rule).
2. Insert the reference into `PAYMENT_REFERENCES` with the order id.
3. The unique constraint either accepts the insert or raises a unique-violation.
4. On success: insert the `PAYMENT_CHECKS` row with the computed result and
   write the audit entry.
5. On unique-violation: re-read the existing reference owner, insert the
   `PAYMENT_CHECKS` row with status **Duplicate** for the order being checked,
   and write the audit entry.
6. Commit. If any step fails, roll back so no reference is orphaned without a
   result.

The check must not be implemented as "SELECT then INSERT". Two requests can both
see "not found" before either writes. The unique constraint and the transaction
are what make the rule true under concurrency.

### 7.3 Concurrent test

The slice is not done until this test exists and passes:

- two checks carrying the same reference, for two different orders, are fired at
  the same time with `Promise.all`;
- exactly one `PAYMENT_REFERENCES` row exists for that reference;
- exactly one order owns it;
- the other check is recorded as **Duplicate** and does not overwrite the owner;
- both checks are stored, neither request returns 500, and both audit entries
  exist;
- a direct duplicate insert at the database level fails with the unique
  constraint;
- a forced failure after the reference insert rolls the whole transaction back.

A sequential repeat of the same reference is also **Duplicate**.

---

## 8. Overrides

An override is a manager's correction of the operational decision. It is not a
rewrite of history.

- Only a signed-in manager may override. Waiter, kitchen and owner are refused
  on the server.
- A reason is required. Proposed length: 3–200 characters, matching the V1
  void/edit rule.
- The manager's username and display name come from the session, never from the
  request body.
- The time is recorded on the server.
- The original `PAYMENT_CHECKS` row never changes.
- The override is appended to `PAYMENT_OVERRIDES` and a `payment.override` audit
  entry stores the before value, the after value, the reason, and the manager.
- The UI shows both: the original result and the override, with the manager's
  name, time and reason.

Proposed UI rule: an override is never styled as plain bank **Verified**. If a
manager accepts a payment that the check could not confirm, the badge says
something like **Accepted by manager override** and carries the manager's name
and reason. It is deliberately not the same green as a bank-verified payment.
Question 8 asks the owner to confirm this.

---

## 9. Audit log

The existing append-only `AUDIT_LOG` covers V1.5. No second audit table.

Required events:

- `payment.result` — every check attempt, with order id, result, amount,
  reference, source kind and service or staff actor. No raw SMS, no customer
  personal data, no secret.
- `payment.override` — manager, original result, new status, reason and time.
- `payment.reference_conflict` — optional, for a duplicate that is worth
  surfacing separately.
- Any later correction or reassignment (if approved) is another audited event,
  never an edit.

Login success and failure are already audited by V1 and stay unchanged. There
are no Payment Desk PINs or logins to audit.

---

## 10. Staff screen

Proposed surface:

- a payment badge on the order card and on the receipt/history row;
- a small **Payment** panel on the order: source kind, check time, amount,
  reference, result and any override;
- a **Check payment** action for waiter and manager;
- a manager-only **Override** action with a required reason;
- a read-only payment line in the owner summary, separate from V1 sales.

Wording rules:

- **Verified** may say "Bank payment verified" only when the source is
  bank-side and the check ran.
- **Can't confirm** must say that the check could not run or could not be
  completed. It must never say "paid", "received" or "money arrived".
- The app never displays "Payment received" from customer-supplied evidence.
- The payment summary is separate from **Sales**. V1 sales remain the total of
  completed, non-voided orders. A verified-payments figure answers a different
  question and must be labelled as such. Question 12 asks how the owner wants
  this shown.

---

## 11. Proposed V1.5 slices and tests

### V1.5A — schema, reference registry, transaction test

No parser and no UI yet.

Tests:

- the unique constraint exists and rejects a duplicate reference at the database
  level;
- the two-at-once test in §7.3 passes;
- a rolled-back check leaves no reference row;
- a result always attaches to an existing order;
- no raw source text is stored.

### V1.5B — bank-side parser and source handling

Tests:

- amount, currency, reference, receiver and payment time parse from known,
  redacted fixtures;
- exact amount, less and more produce Verified, Underpaid and Overpaid;
- a receiver that is not configured produces Wrong receiver;
- a missing field, low confidence, parser exception or unavailable source
  produces Can't confirm, never Verified;
- a customer-supplied receipt produces Can't confirm;
- the raw fixture text is absent from the database, audit log and captured
  server output; only the hash and parsed fields remain;
- sender name, phone number and customer name are not stored.

### V1.5C — roles and staff screen

Tests:

- anonymous gets 401;
- kitchen gets 403 everywhere in the Payment Desk;
- waiter and manager can check and view, according to the approved matrix;
- owner gets read-only summary only, and every write route refuses the owner;
- a `mustChangePassword` session is refused until the password is changed;
- the UI never renders a green state for Can't confirm, loading or an error.

### V1.5D — overrides and summary

Tests:

- waiter, kitchen and owner cannot override; manager can;
- a missing or blank reason is refused;
- the override stores the manager's username, name and server time;
- the original result is unchanged;
- the audit entry stores before, after, reason and actor;
- an override is displayed as an override, not as plain bank verification;
- the owner summary shows the payment figure separately from sales.

### V1.5E — hardening and acceptance

- `npm.cmd test` passes;
- the live e2e suite passes against port 3125;
- the manual phone check is done on the staff Wi-Fi;
- backup and restore-check include the new tables;
- no real bank data is used on any free or foreign server;
- the owner signs off the open questions and the exact result wording.

---

## 12. Open questions for the owner

1. **Which bank or banks**, and can you provide two or three **redacted** SMS or
   receipt samples? The parser, reference format and receiver check depend on
   the real format. Please remove account numbers, names, phone numbers and
   balances before sharing.
2. **Which receiving account or accounts** should count as "the café's
   account"? Is there one account, or several by bank/currency?
3. What is the **trusted bank-side source** in practice: a bank SMS on a
   dedicated café phone, a bank app export, a statement file, or something else?
   Who keeps it running and charged?
4. How should a payment **find its order**: staff choose the order first, the
   transfer description contains an order number, or the desk proposes a match?
   What should happen when the match is ambiguous?
5. Is a payment reference **globally unique** in your bank(s), or can the same
   reference appear at another bank or account? Should the unique constraint
   include the receiving account, or is the reference alone the rule?
6. Do you confirm the proposed **roles**: waiter and manager can check/view,
   kitchen has no access, manager overrides and configures, owner reads the
   summary only?
7. Should an order be allowed to reach **Completed** before payment is verified?
   Does a payment result block completion, warn only, or not affect the kitchen
   flow at all?
8. Can a manager **override all the way to Verified**, or only to another
   non-green state? If yes, should the screen always mark it as a manager
   override rather than bank-verified?
9. What **statuses may an override set**, and is a 3–200 character reason right?
   Should the manager also be able to correct a misparsed amount or reference,
   and if so, is that a new check or an override?
10. If an order is **Underpaid**, may a second payment be attached to the same
    order to cover the balance? If yes, how is the order shown as fully covered,
    and does each reference keep its own result?
11. If an order is **Overpaid**, what should V1.5 do: flag only, record a credit,
    or support a refund note? Refunds and money movement are currently out of
    scope.
12. What should the **owner summary** show: a verified-payments total, a count
    of unverified orders, both, or nothing yet? It must stay separate from
    **Sales** and must never be labelled profit.
13. What **hash key** should protect the SMS/receipt hash? Use the existing
    `data/.session-secret`, a separate gitignored payment secret, or an
    environment variable?
14. Where will the **Payment Desk process** run: the café PC, a dedicated
    phone, or a separate local service? If separate, how should it authenticate
    to the app without creating a human login or PIN?
15. What happens when an order is **voided after a payment is verified**? Should
    the payment stay attached and visible in history, and who handles the
    refund outside the app?
16. What **retention** do you want for parsed payment records and hashes: keep
    them with the order forever, or remove them after a fixed period? They are
    included in the nightly backup either way unless you say otherwise.
17. What is the bank's **time source** and timezone for the payment, and should
    reports use the bank's payment time or the server's check time?
18. Are bank messages in one language or several? If Amharic, Afaan Oromo or
    Somali messages are possible, the parser fixtures need all of them.
19. Do bank fees or rounding ever make the received amount differ from the
    order total? If yes, what tolerance is allowed before a result becomes
    Underpaid or Overpaid?
20. Should a **customer-provided receipt** ever be accepted as evidence, or is
    it always **Can't confirm** until a bank-side source is seen? This draft
    recommends the strict answer.
