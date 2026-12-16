# Phase 0 — Test plan

**Status:** proposal for approval.

The brief's own warning is the organising principle of this document:

> A clean automated design check does not prove that the logic is right. The tests
> below do.

So the thirteen required tests are not a checklist appended to the work — they are the
acceptance criteria, each one owned by a phase, each one automated, each one named in
the code so a failure says which rule broke.

---

## 1. Layers, and what each is for

| Layer | Tool | What it proves | Speed |
|---|---|---|---|
| Unit | Vitest | Money arithmetic, VAT resolution, snapshot rules, undo inversion, the receipt state machine as a pure function | ms |
| Hub integration | Vitest + a real SQLite file | Idempotency, order numbering, role enforcement, crash recovery, backup/restore | <1s each |
| Fiscal | Vitest + `SimulatorAdapter` | Every fault in `02-fiscal-receipt-states.md` §7 | <1s each |
| Device | Two hub instances + SSE clients | Reconnection, replay, exactly-once delivery | seconds |
| Browser | Playwright | A full sale at tablet and phone sizes, in Romanian and English; keyboard; focus | seconds |
| Accessibility | axe-core in Playwright | WCAG 2.2 AA, contrast, names, roles | seconds |
| Static | ESLint + a custom rule | No float money; no external URLs on selling screens; no literal user-facing strings | ms |

Playwright is not currently installed and will be added in Phase 2, when the first
screen exists. It is a real dependency with a real purpose — required test 14 cannot be
met without a browser — and it is the only heavy one I intend to add.

---

## 2. The thirteen required tests

Each gets a test named exactly as below so that a CI failure is self-explaining.

### 1. Change a product's price while it is in an open order — the order total does not change

**Layer:** hub integration. **Phase:** 2.
Add a product at 14,00 lei to an open order. As owner, change the menu price to 16,00.
Assert the order total is unchanged, and that `order_line.unit_price_bani` and
`line_total_bani` are untouched. Then pay, and assert the payment and the fiscal
receipt both carry the old price.

> **Note for the owner:** I traced the prototype and this already passes there —
> `snapM()` snapshots the price onto the line at add time. The test is a regression
> guard on behaviour the prototype got right, not a fix. Same for tests 2 and 4.

### 2. Remove a product from the menu while it is in an open order — the line stays

**Layer:** hub integration. **Phase:** 2.
Soft-delete the product (`removed_at`). Assert the line is still present, still priced,
still payable, and still prints. Assert the same product can no longer be *added*.

### 3. Remove an item, add another, then undo the removal — both items are present

**Layer:** hub integration. **Phase:** 2.
Also covers the prototype's actual weakness here, which the simple case hides:

- **3a** — remove A, add B, undo → A and B both present.
- **3b** — remove A, remove B, undo the *first* removal → A returns, B stays removed.
  The prototype fails this: it keeps one toast slot and `clearTimeout(tt)` silently
  discards the earlier undo.
- **3c** — remove A, re-add A manually, undo → one line of A at the right quantity,
  not two separate lines.
- **3d** — remove A, pay, then attempt undo → refused. Rule 4.

### 4. Repeat an order containing a sold-out item — the item is skipped and named

**Layer:** hub integration. **Phase:** 2.
Assert the remaining items are added, the skipped item is named in the message, and
the check happens **on the hub** (rule 13) — a device that asks for a sold-out item is
refused, not trusted. Also covers a *removed* product in a repeated order.

### 5. Reload or cut power after payment but before the receipt — the sale returns at the receipt check and is not charged again

**Layer:** hub integration. **Phase:** 2.
Capture payment, kill the hub process before the adapter is called, restart. Assert
the receipt is in `payment_captured`, the counter screen resumes at the receipt step,
the total is unchanged, and **exactly one** `payment` row exists.
Then the harder variant: kill it while `sent`. Assert the restart promotes to
`unknown` and resolves rather than assuming success. Rule 8.

### 6. Fail the first send to the barista — the order arrives later, exactly once

**Layer:** device. **Phase:** 3.
Drop the first ticket delivery. Assert the ticket appears on the barista screen after
retry, that exactly one `ticket` row exists, and that the counter shows a **persistent
failure indicator** — not a toast that disappears — until it clears. Rule 11.

### 7. The device prints but its reply is lost — no second receipt is issued

**Layer:** fiscal. **Phase:** 1.
The simulator prints, increments its receipt counter, then throws away the response.
Assert: state goes `sent → unknown → resolving → printed`; `device_receipt_no` matches
what the simulator actually printed; **the simulator's print count is exactly 1**; and
no code path attempted a second `POST /receipts`.
Variants: with a Z-report in between; with a third-party sale on the device in between
(must reach `needs_human`, not guess).

### 8. Two counters sell at the same moment — the order numbers differ

**Layer:** hub integration. **Phase:** 2.
Two clients `POST` concurrently. Assert two distinct `order_number`s and no gap.
The prototype fails this by construction — each device *infers* the next number from
what it has seen (`if(o.num>=num&&!busy) num=o.num+1`). Rule 10 moves it to a hub
sequence allocated inside the sale transaction.

### 9. Unplug the internet — ordering, payment, receipt and barista queue all keep working

**Layer:** device + fiscal. **Phase:** 3.
Block all egress except the shop subnet, then run a full sale end to end including the
barista queue.
This is also a **standing architectural test**: a CI check fails the build if any
selling-screen bundle references an external host. The prototype breaks this today at
line 5 — it loads Gabarito from Google Fonts — and its live queue goes through a cloud
database, falling back to "this device only" when it is unreachable. Both are fixed by
design, and this test keeps them fixed.

### 10. Disconnect the barista device for two minutes — it catches up with nothing missing or repeated

**Layer:** device. **Phase:** 3.
Sever the SSE stream, run several orders and state changes, reconnect. Assert the
device replays from `Last-Event-ID` and converges exactly: every event once, in order.
Then the nastier variant — disconnect *while* the barista taps "Mark ready" — and
assert the command replays idempotently rather than double-applying.

### 11. Press Pay twice quickly — one payment is recorded

**Layer:** hub integration + browser. **Phase:** 2.
Two identical `POST`s with the same client command id, issued concurrently. Assert one
`payment` row, one fiscal receipt, and that the second request returns the *first*
response rather than an error. Then the same thing through a real double-tap in
Playwright. Rule 9.

### 12. A staff PIN cannot change a price, even by calling the hub directly

**Layer:** hub integration. **Phase:** 2.
Authenticate as `staff`, then `POST` a price change straight at the hub with no UI
involved. Assert 403, no change written, and an `audit_log` row recording the refusal.
Repeated across every owner-only action: products, prices, VAT, refunds, reports,
staff PINs, pairing. Rule 14.

### 13. Restore last night's backup on a clean machine — the totals match

**Layer:** hub integration. **Phase:** 4.
Run a day of sales, take the backup the way the real backup job does (`VACUUM INTO`,
never a file copy of a WAL database), restore into an empty directory, and assert the
Z-totals, the order count, the VAT breakdown and the audit log all match exactly.
Also assert that **customer names are absent** from the restored database if the day
was closed. Rule 16.

### 14. One full sale in a real browser, at tablet and phone sizes, in Romanian and English

**Layer:** browser. **Phase:** 2, extended in 3.
Four passes: {tablet, phone} × {ro, en}. Each: pick a drink, choose size and milk, add
an extra, add a note, set a customer name, pay cash with change, see the receipt
resolve, see the ticket reach the barista screen.
Asserted on every pass:

- Every interactive target is **≥ 48 px** (the prototype currently ships 44–46 px).
- Romanian diacritics — **ă, â, î, ș, ț** — render correctly and are not clipped at
  any breakpoint. The order panel and the barista ticket are the tight spots, and
  Romanian runs longer than English.
- Keyboard-only completion, with a visible focus indicator at every step.
- No status conveyed by colour alone.
- axe-core reports no WCAG 2.2 AA violations.

---

## 3. Tests the brief does not require but the design does

Not padding — each covers a rule that would otherwise be unguarded.

| Test | Rule |
|---|---|
| No `REAL`/float anywhere in money arithmetic; `14,50` and `14.50` both parse to `1450` bani; rounding at the VAT boundary is exact | 1 |
| A product with no VAT group cannot be sold | 2 |
| A VAT rate change with a future start date does not affect today's sales, and applies on the day it starts | 2 |
| A finished sale cannot be updated or deleted through any route | 4 |
| Nothing the system prints is labelled a fiscal receipt — asserted on the drinks ticket template, in both languages | 5 |
| **No customer name ever appears in an `outbox` row or in any log line** | 16 |
| Closing the business day nulls every customer name for that day | 16 |
| Every price change, void and failed receipt writes an `audit_log` row in the same transaction | 17 |
| A paired device's token can be revoked and is then refused | 15 |
| PIN lockout after repeated wrong attempts, with backoff | 14 |
| An update is refused while any receipt is `unknown` or `needs_human` | arch §4.4 |

---

## 4. What runs when

- **On every commit:** unit, hub integration, fiscal, static checks. Target under 30
  seconds, because a suite nobody waits for is a suite nobody runs.
- **On every push:** the above plus device and browser.
- **End of each phase:** `/code-review:code-review` on the full diff, with critical
  findings fixed before the owner sees it. *(Standing in for `/engineering:code-review`,
  which is not installed.)*
- **After each screen:** `/impeccable:impeccable critique` and `audit`, every P0 and P1
  fixed, then `harden` and `polish`.
- **Before the pilot:** the full suite on the actual shop mini PC, plus a by-hand
  restore rehearsal and a by-hand power-cut rehearsal. Neither can be trusted to CI.

---

## 5. What testing cannot establish

Stated plainly, because the brief asks for it and because this is where a test plan
usually misleads.

- **Nothing here proves the fiscal device works.** Every fiscal test runs against the
  simulator. The simulator encodes my reading of DxPrint's published OpenAPI and
  Datecs' general Programmer's Manual — *not* the Romanian firmware, which I have not
  seen. A green fiscal suite means the state machine is correct given my assumptions.
  It does not mean a legal receipt will come out of a real machine.
- **Simulated fiscal results will never be reported as real ones.** Phase 1 will say
  exactly which assumptions remain untested.
- **Legal and tax correctness is not testable here at all.** VAT groups, rates, refund
  procedure and reporting obligations are confirmed by the accountant and an
  authorised fiscal technician. See [`05-open-questions.md`](05-open-questions.md).
- **Accessibility tooling catches a minority of real problems.** axe will not tell us
  whether a barista with wet hands can hit the right tile during a rush. The pilot does.
