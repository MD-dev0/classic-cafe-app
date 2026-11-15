# PROGRESS — Classic Café V1

Branch: `v1-staff-ops`
Started: 2026-11-15
Rule: a slice is ticked only when its automated test passes **and** the owner has
done the manual phone check. Update this file and commit at the end of every slice.

## The five slices

- [ ] **Slice 1 — Access, accounts and server-side roles**
  Per-person accounts with `waiter` / `kitchen` / `manager` / `owner` roles, and
  server checks on every protected route. Owner is read-only.

- [ ] **Slice 2 — Staff order entry and receipt**
  Staff can create table or takeaway orders. Each order is stamped with the staff
  member's username and name. A receipt shows order number, items, total, staff
  name, and place.

- [ ] **Slice 3 — Customer ordering off, kitchen flow, item availability**
  Customers can browse but cannot send orders. Staff move orders
  New → Preparing → Ready → Completed. Dishes are available / low / finished.

- [ ] **Slice 4 — Void/edit with reason, and audit log**
  Manager can void or edit with a required reason; the order row is never deleted.
  Every void/edit writes an append-only audit entry with the actor's name.

- [ ] **Slice 5 — Owner summary, expenses, nightly backup**
  Owner reads orders today, sales today, top dishes today/this week. Manager
  records daily expenses and sees “sales minus recorded expenses”. Nightly backup
  is followed by an automatic restore check.

## Slice 1 progress

- [x] 1A — roles, server-side route permissions, append-only audit foundation
- [ ] 1B — accounts in the database
- [ ] 1C — passwords, resets and unlock
- [ ] 1D — tests and cleanup

## Before go-live

The owner checklist before the café uses this app. Every line must be true.

- [ ] Remove the imported showcase/demo staff accounts from `STAFF`.
- [ ] Create real per-person accounts with `scripts/add-staff.js`.
- [ ] Confirm `service.customerOrdering` is `false`.
- [ ] Confirm the restore test has passed.

## Notes

- Slice 1 approved by the owner on 2026-11-15; 1A is committed and 1B has not
  started.
- 1A found two pre-existing gaps in `data/config.example.json`: it lacks the
  `copy.staff` keys `profile`, `language`, `testSound` and `signOutConfirm`
  (a fresh install shows the key names), and the login hint still names the old
  demo account. Fix both in 1B when the example file is trimmed.
- Open decisions are listed in `docs/V1_PLAN.md` §3 and must be confirmed before
  Slice 1.
- Do not mark a slice complete because code compiles. The test and the phone check
  are both required.
