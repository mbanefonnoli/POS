# Phase 0 — Fiscal receipt state machine

**Status:** proposal for approval. This document is the specification that Phase 1
builds and the simulator attacks.

> **Revision note.** This document was substantially corrected after the end-of-phase
> review. The first draft contained a write-ordering hole that could have produced a
> double receipt after a power cut, and mishandled the driver's "busy" response in a
> way that could have produced another. Both are fixed below and both are now
> invariants with tests. The corrections are listed in `docs/06-review-fixes.md`.

This is the part of the system that can cost the shop real money or a real fine, so
it is written as a state machine with no implicit transitions, and its single governing
principle is:

> **When the system cannot determine what happened, it stops and asks a person.**
> It never retries blindly, and it never charges again.

---

## 1. States

| State | Meaning | Terminal? |
|---|---|---|
| `draft` | An order is being built. No money has moved. No `fiscal_receipt` row exists yet. | no |
| `payment_captured` | **Rule 6 boundary.** Payment and the unique sale ID are committed to disk. Nothing has been said to the fiscal device. | no |
| `pending` | Queued to send. **Nothing has been transmitted.** See §4 invariant 1 — this state is only ever true if no `POST` has left the hub. | no |
| `sent` | An attempt is in flight, **and its evidence was committed to disk before transmission.** | no |
| `printed` | The device confirmed issuance. The legal receipt number is stored. | **yes — success** |
| `failed` | The device explicitly refused **and we know nothing was printed.** Out of paper, sale rejected, device not ready. Safe to send again. | no |
| `unknown` | No answer, a timeout, a busy response, or a crash. **We do not know whether a receipt exists.** Must be resolved by query. | no |
| `needs_human` | The query was inconclusive. A person must look at the device. | **yes — until a person resolves it** |

`failed` and `unknown` are different states and the distinction is the entire point.
`failed` means *we know* nothing printed. `unknown` means *we do not know*. Collapsing
them into one "error" state is how a shop ends up issuing two receipts for one sale.

---

## 2. The diagram

```mermaid
stateDiagram-v2
    [*] --> draft

    draft --> payment_captured : take payment<br/>(committed to disk first — rule 6)
    payment_captured --> pending : sale queued, nothing transmitted

    pending --> pending_blocked : pre-send status read FAILED<br/>(we have no baseline — do not send)
    pending_blocked --> pending : device reachable again

    pending --> sent : 1. read GET /receipts/status<br/>2. COMMIT number_before, z_number_before,<br/>   new attempt_uuid, state=sent<br/>3. only then POST /receipts

    sent --> printed : 200, receipt number returned
    sent --> failed  : explicit refusal<br/>(paper out, not ready, rejected)
    sent --> unknown : timeout, connection lost, BUSY response,<br/>hub crash, power cut

    failed --> pending : staff fix the device and retry<br/>(attempts += 1, NEW attempt_uuid,<br/>re-read number_before)
    failed --> needs_human : attempts exhausted

    unknown --> resolving : MANDATORY — never retry from here

    state resolving {
        [*] --> compare
        compare : re-read GET /receipts/status<br/>compare A/ZA against number_before/z_number_before<br/>then corroborate via executate/ on attempt_uuid
    }

    resolving --> printed     : proven issued — record the number, never send again
    resolving --> failed      : proven NOT issued — safe to send once more
    resolving --> needs_human : cannot be determined

    needs_human --> printed : person confirms it printed,<br/>enters the receipt number
    needs_human --> failed  : person confirms it did not print

    printed --> [*]
```

The three-step label on `pending → sent` is the correction. **The commit happens
between the status read and the transmission, not after it.** See §4.

---

## 3. The resolution algorithm

We hold `number_before` (`B`) and `z_number_before` (`ZB`), committed before the
attempt was transmitted, and `attempt_uuid` for this specific attempt. We now read the
device again and get `number_after` (`A`) and `z_number_after` (`ZA`).

```
# Guard: we must have a baseline at all.
if B is NULL or ZB is NULL:
    → needs_human       # we sent without evidence, or never read one. Cannot reason.

if ZA == ZB:                        # no Z-report happened in between
    if A == B:                      # counter did not move
        → failed        # proven not issued. Safe to send again.
    elif A > B:                     # counter moved — but whose receipt?
        → corroborate()             # could be ours, could be theirs. Prove it.
    else:                           # A < B with no Z-report
        → needs_human   # the counter cannot run backwards on its own
else:                               # a Z-report ran between our two reads
    → corroborate()     # the counter reset; number comparison is meaningless
```

```
corroborate():
    matches = entries in the driver's executate/ directory carrying THIS attempt_uuid
    if exactly one match, with a receipt number:
        → printed, device_receipt_no = that number
    if more than one match:
        → needs_human   # a genuine double print. Must be seen by a person.
    if no match:
        → needs_human   # cannot prove it either way
```

**Why any forward move corroborates, rather than only `+1`.** An earlier draft of
this algorithm sent `A > B + 1` straight to `needs_human` on the grounds that another
sale had clearly been rung on the device. Building it showed that to be needlessly
conservative: we hold *positive* evidence — our own `attempt_uuid` in the driver's
executed list — that can settle the question outright, and a jump of three is no less
answerable than a jump of one. Interrupting staff mid-rush for something the system can
actually determine is a real cost, and if corroboration cannot find our id we still end
up asking a person. So any forward move goes to corroboration; only a *backwards* move
with no Z-report is unanswerable on its face.

**Why `A == B + 1` is not enough on its own.** The fiscal device has its own keyboard.
If a member of staff rang something up on it directly in the same moment, the counter
moved by one and it was not our sale. Claiming it was would mark our sale printed when
no receipt for it exists. The number tells us *something changed*; the `executate/`
copy — which carries the `attempt_uuid` we supplied — tells us *it was ours*.

**Why the uuid is per attempt, not per sale.** The first draft used one `sale_uuid` for
the life of a sale. Because retries reuse it, a sale that was sent twice would leave two
`executate/` entries with the same id, and `corroborate()` had no defined behaviour for
that — it would have picked one and recorded it as *the* legal receipt number, hiding a
genuine double print from reconciliation. A fresh `attempt_uuid` per attempt makes a
double print **detectable** instead of invisible, which is the whole point.

**Why a null baseline is a hard stop.** `number_before` is nullable, the very first sale
on a device has no prior receipt to report, and a pre-send status read can fail. Without
the guard, `A == B + 1` evaluates against null — and in JavaScript `1 == null + 1` is
*true* — so the first-ever sale would silently take the corroboration branch on
arithmetic that proves nothing.

**`pending_blocked`.** If the pre-send status read fails we have no baseline, so we
**do not send at all**. The sale waits, the counter says the device cannot be reached,
and the payment is already safe on disk. Sending without a baseline would mean that any
subsequent lost reply is unresolvable by construction.

**Known gap.** DxPrint's `ReceiptStatus` returns `currentReceiptNumber`,
`currentZNumber`, `receiptTotalCount`, `zReportBlockDatetime` and
`isReceiptIssuedAfterZReport`. It does **not** appear to expose the device's `IsOpen`
flag, which native Datecs command 4Ch does return — the flag that says a receipt is
currently open on the device. A half-open receipt is a real failure mode and we may
need `GET /status` for it. Open question for Phase 1 and for the technician.

---

## 4. Invariants

Each is a test. The first is the one the review caught missing.

1. **`sent` and its evidence are committed to disk *before* the adapter transmits.**
   The order is: read status → `COMMIT (state=sent, number_before, z_number_before,
   attempt_uuid)` → `POST`. Never the other way round.
   *Why this matters:* with the commit after the POST, a power cut between them leaves
   the row in `pending`, restart re-sends, and the customer gets a second legal
   receipt. With the commit first, `pending` provably means nothing was transmitted and
   `sent` means we must assume something might have been.
2. **Payment is on disk before the device is contacted.** `payment_captured` commits in
   its own transaction; the adapter is not called from inside it. Rule 6.
3. **A fresh `attempt_uuid` and a fresh `number_before` for every attempt.** A retry
   that reuses either can prove the wrong thing.
4. **`unknown` can never transition to `sent`.** Not by timer, not by a staff tap, not
   by a hub restart, and not because the driver's error text said to retry. The only
   edge out of `unknown` is through `resolving`. Rule 7.
5. **`printed` is final.** No path re-sends a printed receipt.
6. **A sale is never transmitted without a baseline.** See `pending_blocked`.

### What actually prevents a double receipt

The first draft claimed `fiscal_receipt.order_id UNIQUE` was the structural defence.
**That claim was wrong and has been removed.** The constraint prevents a second *row*
for one order; every retry in this design reuses the same row, so the constraint is
never consulted on the dangerous path. A second `POST /receipts` would produce two legal
receipts against one perfectly valid row.

What actually prevents it, honestly stated:

| Guard | Strength |
|---|---|
| Invariant 1 — commit `sent` before transmitting | **Strong.** Removes the crash window |
| Invariant 4 — no edge from `unknown` to `sent` | **Strong.** Structural in the state machine |
| `printed` is terminal | **Strong** |
| Per-attempt uuid + `executate/` corroboration | **Detects** a double print; does not prevent one |
| Simulator print-count assertions (test 7) | **Development only.** Does not run in production |

There is no database constraint that can prevent a second transmission, and the
documents should not have implied one. The defence is the state machine, and that is why
it is specified this precisely.

---

## 5. Crash recovery — rule 8

On startup the hub restores **open orders** and **unresolved receipts**. These are two
separate queries, because a `draft` order has no `fiscal_receipt` row at all —
`fiscal_receipt.payment_id` is `NOT NULL`, so nothing exists until payment is captured.
The first draft specified only the receipt query, which would have silently discarded
every unpaid open order on every device after a power cut.

```sql
-- 1. Open orders, including drafts with no payment yet
SELECT * FROM "order" WHERE state <> 'closed';
-- 2. Unresolved receipts
SELECT * FROM fiscal_receipt WHERE state <> 'printed';
```

| Found in state | What the hub does | What the counter shows |
|---|---|---|
| `draft` | Restore the open order and its lines | The order, as it was |
| `payment_captured` | Resume — nothing was sent | "Payment taken. Issuing the receipt." |
| `pending` | **Safe to send.** Invariant 1 guarantees nothing was transmitted | Same |
| `pending_blocked` | Re-check the device, then send | "Cannot reach the fiscal device." |
| `sent` | **Treat as `unknown`** and resolve. The process died mid-flight and does not know the outcome | "Checking whether the receipt was issued." |
| `unknown` | Resolve | Same |
| `failed` | Offer retry | "The receipt was not issued. The payment is safe." |
| `needs_human` | **Block.** Show it until a person settles it | The recovery screen, with the device's own number to read |

The `sent → unknown` promotion and the `pending → safe to send` conclusion are only
sound *together with invariant 1*. That is the whole reason invariant 1 exists.

The hub refuses to apply an update while anything sits in `unknown` or `needs_human` —
see architecture §4.4.

---

## 6. The drinks still get made

**A ticket is created when payment is captured, not when the receipt resolves.**

The first draft had it the other way round, and the review was right to call it a
defect: a paper jam would have meant the drink never reached the person making it. The
customer has paid, is standing there, and wants their coffee. A fiscal fault must not
become a drink-production outage — that contradicts the brief's "one device must also
be able to do everything" and the system's own "the payment is safe, keep going"
posture.

So:

- `payment_captured` creates the `ticket` in state `new`. The barista starts making it.
- The receipt resolves on its own track. The counter shows its status.
- If the receipt ends in `needs_human`, **that is a counter problem, not a barista
  problem.** The drink is already being made.
- The business day cannot be closed while any receipt is unresolved, which is where the
  two tracks rejoin.

---

## 7. What staff see

Wording follows the prototype's register: plain, calm, imperative, and it always says
what to do next. The prototype's own line is the model:

> "The printer stopped. The payment is safe, so do not charge again. Clear the paper,
> then check the receipt."

- **Never show a state by colour alone** (rule 19). Each state carries a glyph and a
  label. The prototype already does this correctly with its `✓` and `!` step markers.
- **The customer's money is addressed first.** Staff panic about having taken money
  without issuing a receipt; every message leads with the payment being safe.
- **`needs_human` gives an instruction, not an error.** Read the last receipt number off
  the device and type it in. It says plainly that the system does not know and will not
  guess.
- **No automatic retry is ever invisible.** If the system is going to talk to the device
  again, it says so first.
- Romanian first, English second, from language files (rule 20).

---

## 8. What the simulator must do

Phase 1 builds `SimulatorAdapter` against this specification.

| Fault | Expected outcome |
|---|---|
| Refuses the sale outright | `failed`, retryable, nothing printed |
| Out of paper before printing | `failed`, retryable |
| Times out, nothing printed | `unknown` → resolve → `failed` |
| **Prints, then the reply is lost** | `unknown` → resolve → `printed`. **No second receipt.** Test 7 |
| Prints, reply lost, Z-report runs before we resolve | `unknown` → corroborate on `attempt_uuid` → `printed`, or `needs_human` |
| Prints, reply lost, somebody rings a sale on the device keyboard | `A > B+1` → corroborate → `printed` or `needs_human`. Never a guess |
| **Driver returns `"Bonul este in executie"` (HTTP 400)** | **`unknown`.** See below |
| Driver returns its own `Timeout ... Reincercati` | `unknown`. **The driver's advice to retry is deliberately ignored** |
| Pre-send status read fails | `pending_blocked`. Nothing transmitted |
| Hub killed between `payment_captured` and send | Restart resumes at `pending`, sends once. Test 5 |
| Hub killed while `sent` | Restart promotes to `unknown` and resolves |
| Hub killed between the `sent` commit and the POST | Restart finds `sent`, promotes to `unknown`, resolves to `failed`. Sends once |
| Device unreachable entirely | `failed` with a clear instruction; selling continues |
| Status query times out during resolution | Stay in `unknown`, keep asking, escalate to `needs_human` after a bounded wait. **Never fall through to a send** |
| First ever sale on a brand-new device | Null-baseline guard. Resolves or asks a person; never guesses |

### The busy response, corrected

The first draft said a busy 400 should be *"retried after a backoff without re-sending
the receipt"*. That was wrong twice over: it is incoherent — there is nothing else to
retry — and it is dangerous, because the receipt "in execution" may be **our own earlier
attempt whose reply we lost**. Treating it as "the device is occupied, nothing of ours
was accepted" and re-posting would print twice.

Corrected rule:

- Busy **before** we have transmitted anything for this sale (i.e. in `pending`):
  a readiness failure. Stay in `pending`, back off, try again. Nothing was sent, so
  nothing can double.
- Busy **after** we have transmitted (i.e. in `sent`): **`unknown`.** Resolve through
  the normal path. This was the hole.

---

## 9. What this cannot prove

The simulator can prove the state machine. It cannot prove the device.

Everything above rests on `GET /receipts/status` behaving, on Romanian firmware, the way
DxPrint's OpenAPI describes — and on the `executate/` copy being written **before** the
reply is sent rather than after. If that write happens after the response, the
corroboration channel has a blind window and more sales land in `needs_human` than they
need to. That is the safe direction, but it should be measured, not assumed.

**I have not tested any of this against hardware.** Per the brief, if no device is
available Phase 1 finishes the simulator, states exactly what is unproven, and stops.
That is the expected Phase 1 outcome as things stand.
