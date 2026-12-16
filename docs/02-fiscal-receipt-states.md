# Phase 0 — Fiscal receipt state machine

**Status:** proposal for approval. This document is the specification that Phase 1
builds and the simulator attacks.

This is the part of the system that can cost the shop real money or a real fine, so
it is written as a state machine with no implicit transitions, and its single governing
principle is:

> **When the system cannot determine what happened, it stops and asks a person.**
> It never retries blindly, and it never charges again.

---

## 1. States

| State | Meaning | Terminal? |
|---|---|---|
| `draft` | An order is being built. No money has moved. | no |
| `payment_captured` | **Rule 6 boundary.** Payment and the unique sale ID are committed to disk. Nothing has been said to the fiscal device yet. | no |
| `pending` | Queued to send. Device readiness and `number_before` not yet read. | no |
| `sent` | `number_before` / `z_number_before` recorded, request in flight. | no |
| `printed` | The device confirmed issuance. The legal receipt number is stored. | **yes — success** |
| `failed` | The device explicitly refused, **and we know nothing was printed.** Out of paper, sale rejected, device not ready. Safe to send again. | no |
| `unknown` | No answer, a timeout, or a crash. **We do not know whether a receipt exists.** Must be resolved by query before anything else happens. | no |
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

    payment_captured --> pending : sale queued

    pending --> sent : read GET /receipts/status<br/>store number_before, z_number_before<br/>then POST /receipts with our uuid

    sent --> printed : 200, receipt number returned
    sent --> failed  : explicit refusal<br/>(paper out, not ready, rejected)
    sent --> unknown : timeout, connection lost,<br/>hub crash, power cut

    failed --> pending : staff fixes the device and retries<br/>(attempts += 1, re-read number_before)
    failed --> needs_human : attempts exhausted

    unknown --> resolving : MANDATORY — never retry from here

    state resolving {
        [*] --> compare
        compare : re-read GET /receipts/status<br/>compare against number_before / z_number_before<br/>cross-check executate/ for our uuid
    }

    resolving --> printed     : proven issued — record the number, never send again
    resolving --> failed      : proven NOT issued — safe to send once more
    resolving --> needs_human : cannot be determined

    needs_human --> printed : person confirms it printed,<br/>enters the receipt number
    needs_human --> failed  : person confirms it did not print

    printed --> [*]
```

---

## 3. The resolution algorithm

This is the heart of it. We hold `number_before` (`B`) and `z_number_before` (`ZB`),
both read from the device immediately before sending. We now read the device again and
get `number_after` (`A`) and `z_number_after` (`ZA`).

```
if ZA == ZB:                        # no Z-report happened in between
    if A == B:                      # counter did not move
        → failed        # proven not issued. Safe to send again.
    elif A == B + 1:                # counter moved by exactly one
        → corroborate()             # probably ours — but prove it
    else:                           # A > B+1, or A < B
        → needs_human   # somebody else used the device, or something is wrong
else:                               # a Z-report ran between our two reads
    → corroborate()     # the counter reset; number comparison is meaningless
```

```
corroborate():
    look for our sale_uuid in the driver's executate/ directory
    if found, with a receipt number:
        → printed, device_receipt_no = that number
    else:
        → needs_human
```

**Why `A == B + 1` is not enough on its own.** The fiscal device has its own keyboard.
If a member of staff rang something up on it directly in the same moment, the counter
moved by one and it was not our sale. Claiming it was would mark our sale printed when
no receipt for it exists. So the number tells us *something changed*; the
`executate/` copy — which carries the `uuid` we supplied — tells us *it was ours*.

That second channel is the reason DxPrint is the recommended driver. Its OpenAPI
documents the `uuid` field as *"Identificator optional al clientului. Driverul nu îl
validează. Îl păstrează în copia bonului din `executate/`."* The driver does not treat
it as an idempotency key — it will print twice if we send twice — but it does leave our
id on disk next to the receipt, and that is enough to answer the question.

**Known gap.** DxPrint's `ReceiptStatus` schema returns `currentReceiptNumber`,
`currentZNumber`, `receiptTotalCount`, `zReportBlockDatetime` and
`isReceiptIssuedAfterZReport`. It does **not** appear to expose the device's `IsOpen`
flag, which the native Datecs command 4Ch does return — the flag that says a receipt is
currently open on the device. A half-open receipt is a real failure mode, and we may
need `GET /status` for it. **This is an open question for Phase 1 and for the
technician**, listed in [`05-open-questions.md`](05-open-questions.md). I am not
assuming the answer.

---

## 4. Ordering guarantees

Four invariants. Each is a test.

1. **Payment is on disk before the device is contacted.** `payment_captured` is
   committed in its own transaction. The adapter is not called from inside that
   transaction. Rule 6, required test 5.
2. **`number_before` is read before every send, including every retry.** A retry that
   reuses a stale `number_before` can prove the wrong thing.
3. **`unknown` can never transition to `sent`.** Not by timer, not by a staff tap, not
   by a hub restart. The only edge out of `unknown` is through `resolving`. Rule 7.
4. **`printed` is final.** No path re-sends a printed receipt. The `fiscal_receipt`
   row's `order_id` is `UNIQUE`, so a second receipt for one order cannot be recorded
   even if some future bug tried.

---

## 5. Crash recovery — rule 8

On startup, the hub queries for every receipt not in `printed` and puts each back at
the correct step. No sale is ever silently dropped.

| Found in state | What the hub does | What the counter shows |
|---|---|---|
| `draft` | Restore the open order | The order, as it was |
| `payment_captured` | Resume — nothing was sent, so nothing to resolve | "Payment taken. Issuing the receipt." |
| `pending` | Resume — read status, then send | Same |
| `sent` | **Treat as `unknown`** and resolve. The process died mid-flight; it has no idea what happened | "Checking whether the receipt was issued." |
| `unknown` | Resolve | Same |
| `failed` | Offer retry | "The receipt was not issued. The payment is safe." |
| `needs_human` | **Block.** Show it until a person settles it | The recovery screen, with the device's own number to read |

The `sent → unknown` promotion on restart is the one that matters. A process that
crashes while a request is in flight genuinely does not know the outcome, and must say
so rather than assume the optimistic case.

This also means the hub refuses to apply an update while anything sits in `unknown` or
`needs_human` — see architecture §4.4.

---

## 6. What staff see

Wording follows the prototype's register: plain, calm, imperative, and it always says
what to do next. The prototype's own line is the model, and it is a good one:

> "The printer stopped. The payment is safe, so do not charge again. Clear the paper,
> then check the receipt."

Rules for this screen:

- **Never show a state by colour alone** (rule 19). Each state carries a glyph and a
  label. The prototype already does this correctly with its `✓` and `!` step markers.
- **The customer's money is addressed first.** Staff panic about having taken money
  without issuing a receipt; every message leads with the payment being safe.
- **`needs_human` gives an instruction, not an error.** It tells staff to read the
  last receipt number off the device and type it in, and it says plainly that the
  system does not know and will not guess.
- **No automatic retry is ever invisible.** If the system is going to talk to the
  device again, it says so first.
- Romanian first, English second, from language files (rule 20).

---

## 7. What the simulator must do

Phase 1 builds `SimulatorAdapter` against this specification. The brief requires it to
jam, time out, lose the reply after printing, and refuse a sale. Expanded to the full
list of faults this state machine claims to survive:

| Fault | Expected outcome |
|---|---|
| Refuses the sale outright | `failed`, retryable, nothing printed |
| Out of paper before printing | `failed`, retryable |
| Times out, nothing printed | `unknown` → resolve → `failed` |
| **Prints, then the reply is lost** | `unknown` → resolve → `printed`. **No second receipt.** Required test 7 |
| Prints, reply lost, *and* a Z-report runs before we resolve | `unknown` → corroborate via `executate/` → `printed`, or `needs_human` |
| Prints, reply lost, and somebody rings a sale on the device keyboard | `A > B+1` → corroborate → `printed` or `needs_human`. Never a guess |
| Hub killed between `payment_captured` and send | Restart resumes at `pending`. Required test 5 |
| Hub killed while `sent` | Restart promotes to `unknown` and resolves |
| Device unreachable entirely | `failed` with a clear instruction; selling continues; the sale stays open |
| Driver returns `"Bonul este in executie"` (400) | Treated as busy, not as a refusal; retried after a backoff **without** re-sending the receipt |
| Driver returns its own `Timeout ... Reincercati` message | Treated as `unknown`. **The driver's advice to retry is deliberately ignored** |
| Status query itself times out during resolution | Stay in `unknown`, keep asking, escalate to `needs_human` after a bounded wait. Never fall through to a send |

The last two rows are the ones most likely to be got wrong by a well-meaning
implementation, because the driver's own error text invites exactly the behaviour rule
7 prohibits.

---

## 8. What this cannot prove

The simulator can prove the state machine. It cannot prove the device.

Everything above rests on `GET /receipts/status` behaving, on Romanian firmware, the
way DxPrint's OpenAPI describes — and on the `executate/` copy being written before the
reply is sent rather than after. If that write happens *after* the response, the second
recovery channel has a window where it is blind, and the design needs revisiting.

**I have not tested any of this against hardware.** Per the brief, if no device is
available Phase 1 finishes the simulator, states exactly what is unproven, and stops.
That is the expected Phase 1 outcome as things stand.
