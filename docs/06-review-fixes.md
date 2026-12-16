# Phase 0 — What the end-of-phase review changed

The brief requires a code review on the full diff at the end of every phase, with
critical findings fixed before the owner sees the work. This records what that review
found and what changed, so the corrections are visible rather than buried in a diff.

**How it was run.** `/code-review:code-review`, standing in for `/engineering:code-review`
which is not installed. The skill is built around GitHub pull requests; there is no
remote on this repository and the owner has not authorised a push, so its PR stages
were skipped and its two independent review passes were run against the local diff
instead. Its CLAUDE.md-compliance stages were no-ops — this repository has no CLAUDE.md.
Each finding was then validated against the documents before being accepted; a small
number were rejected.

Two passes, deliberately pointed at different material. They overlapped on only three
findings, which is a reasonable sign the split was worth it.

---

## Critical — would have caused a double receipt or a double charge

### 1. The write-ordering hole

**The worst one.** The `pending → sent` transition bundled "read status, store the
baseline, POST" into a single step, with the state write landing *after* the POST. A
power cut between them — an explicitly expected fault — would leave the row in
`pending`; crash recovery said `pending` means "resume and send"; the customer gets a
second legal receipt. The careful `sent → unknown` promotion sitting right beside it did
not cover this.

**Fixed:** the commit now happens *between* the status read and the transmission, and
it is invariant 1 of the state machine. `pending` now provably means nothing was
transmitted. `fiscal_attempt` carries `committed_at` and `transmitted_at` so a test can
prove the ordering held from the data rather than trusting the code.

### 2. The busy response could print twice

The driver returns HTTP 400 `"Bonul este in executie"` when a receipt is in execution —
which may be **our own earlier attempt whose reply we lost**. My draft said to treat it
as busy and "retry after a backoff without re-sending", which is both incoherent and
dangerous: read as "nothing of ours was accepted", an automatic retry prints twice. It
was also the only invisible automatic retry in the document, contradicting two of its
own stated rules.

**Fixed:** busy while `pending` is a readiness failure (nothing sent, safe to wait).
Busy while `sent` is **`unknown`** and goes through resolution like any other
indeterminate outcome.

### 3. One uuid per sale hid double prints

Retries reused a single `sale_uuid`, so a sale sent twice left two `executate/` entries
with the same id, and the corroboration step had no defined behaviour — it would have
picked one and recorded it as *the* legal receipt number, hiding a real double print
from reconciliation.

**Fixed:** a new `fiscal_attempt` table, one row and one `attempt_uuid` per attempt.
Two matches now resolve to `needs_human`, making a double print detectable instead of
invisible.

### 4. A second payment was possible for one order

`payment` had `command_id UNIQUE` only, which catches a replay of the *same* command.
A tablet reloading after payment and staff pressing Pay again sends a *fresh* command
id — a second payment row, a second charge. The reload is an explicitly supported
scenario, so this was not hypothetical.

**Fixed:** `UNIQUE (order_id)` on `payment`.

### 5. `command_log.response_json NOT NULL` was impossible to satisfy

Rule 6 requires the command committed before the fiscal device is contacted, at which
point the response does not exist. The constraint forced either a placeholder or a lie
to a duplicate arriving during the several-second fiscal round trip — the exact moment
rule 9 was written for.

**Fixed:** `status IN ('in_flight','complete')` with a nullable response. A duplicate
mid-flight is told the truth.

---

## Critical — would have broken a stated rule

### 6. Customer names leaked into four other tables

Rule 16 compliance was "null `order.customer_name` at close". The name was also written
into `command_log.response_json`, `audit_log`, `undoable_action.inverse_json` and event
payloads. Names would have survived indefinitely in the live database and in every
backup **while the tests passed**, because the tests checked the `order` table.

**Fixed:** a field allowlist on every JSON payload, log-sink redaction, and tests that
assert absence across every table. Also recorded as risk R18, because the shape of the
mistake matters more than the instance.

### 7. The proposed name-leak test was not implementable

My mitigation was "a test that scans every outbox row for anything name-shaped". A
Romanian first name is indistinguishable by pattern from a product name or a note, so it
would either miss leaks or fail constantly.

**Fixed:** allowlist the fields, assert the allowlist. Do not pattern-match names.

### 8. Undo could mutate a paid order

The only guard was "no later action touched `affected_lines`". Taking payment touches
the `payment` and `order` rows, not any line id — so undo on a paid order would have
*passed* the check, breaking rule 4 through the front door. Required test 3d asserted
the opposite of what the design did.

**Fixed:** three ordered checks, the first being that the order is still `draft`.
Restoring a line now reuses its original id so test 3c merges rather than duplicating.

### 9. SQLite has no GRANT

Rule 4's enforcement was "no `UPDATE`/`DELETE` grants on finished sales". SQLite has no
privilege system at all, and the architecture's rule-to-mechanism table is also the
specification for the test plan — so nobody would have written the guard or the test.
Both reviewers caught this independently.

**Fixed:** `BEFORE UPDATE/DELETE` triggers that `RAISE(ABORT)`, written out in data
model §11, with a test that calls `UPDATE` directly against the database rather than
through a route.

### 10. Crash recovery discarded every unpaid order

Recovery was specified as a query over `fiscal_receipt`, but `payment_id` is `NOT NULL`
there, so a `draft` order has no row. A power cut would have lost every open order on
every device — a direct breach of rule 8, which the recovery section claimed to satisfy.

**Fixed:** two separate queries, open orders and unresolved receipts.

---

## Serious design errors

### 11. The private CA could not be installed as described

No web page can write a trust anchor. iOS needs a `.mobileconfig` plus a separate
enable step under Certificate Trust Settings; Android needs a Settings install and a
screen lock. "Pairing installs the CA" was not achievable. Worse, the stated
non-negotiable — an untrusted certificate must never stop a sale — had no mechanism
behind it, because a certificate error is not a secure context and breaks an installed
PWA rather than warning.

**Fixed:** the recommendation reversed to a public certificate via DNS-01, with an
explicit plain-HTTP fallback after 30 days of failed renewal so the claim is actually
backed by something. Recorded as a reversal rather than quietly rewritten.

### 12. The autostart plan never started the fiscal driver

Five layers for the hub, nothing for the Windows-only driver that forced the platform
choice in the first place. If it is a tray application it needs a logged-in session,
and a service in Session 0 cannot interact with it. The failure ordering is the worst
possible: the hub comes up healthy, accepts orders, captures payments — rule 6 commits
payment *before* contacting the device — and only then finds no receipt can be issued.

**Fixed:** the driver's startup mode is now a pre-purchase question, and the hub runs a
fiscal readiness check at startup and refuses the first sale of the day until it passes.

### 13. SSE replay did not survive the failure it was for

I relied on `EventSource`'s `Last-Event-ID`. It lives in the live object and is sent
only on the browser's own reconnect — **a page reload loses it**, which is what a
sleeping or evicted tablet does. Test 10 would have passed while real two-minute gaps
silently resumed from "now". Also: `EventSource` stops permanently on any non-2xx, so a
503 during a version swap would leave the barista screen dead; and it cannot send an
`Authorization` header, so rule 15's token had nowhere to go.

**Fixed:** the device persists its own cursor and passes it as a query parameter.

### 14. One ticket-only sequence could not serve the counter

A single cursor can replay one sequence, and only ticket events were sequenced. A
reconnecting counter would have missed receipt-state and sold-out changes silently.

**Fixed:** `ticket_event` replaced by one shop-wide `shop_event` stream.

### 15. A paper jam stopped drinks being made

Tickets were created only after the receipt resolved, so a fiscal fault became a
drink-production outage for a customer who had already paid — contradicting both the
brief's "one device must do everything" and the system's own recovery wording.

**Fixed:** the ticket is created at `payment_captured`; the receipt resolves separately.

### 16. "The hub can compute a safe point exactly" was false

Two of the four conditions are unobservable: an unsent command is by definition one the
hub has never seen, and one abandoned open order would have blocked updates forever.

**Fixed:** the definition now uses only observable conditions, with honest handling of
the other two.

### 17. The double-receipt mitigation was false reassurance

Both the state machine and risk R4 named `fiscal_receipt.order_id UNIQUE` as the
structural defence. It prevents a second *row*; every retry reuses the same row, so it
is never consulted on the dangerous path.

**Fixed:** removed the claim, replaced it with an honest table of what each guard
actually does and an explicit statement that no database constraint can prevent a
second transmission.

### 18. Backups lost the morning

Nightly plus Z-report only. A failure at 11:00 loses every order, payment and receipt
record of the morning — while the device has already issued those receipts legally.

**Fixed:** every 15 minutes during trading.

### 19. R7's mitigations were all for the wrong half

The risk says the counter is what fails; every listed mitigation addressed the barista.

**Fixed:** rewritten to state plainly that a Wi-Fi drop stops the shop selling and the
design does not prevent it, with what can actually be done, and a wired counter
terminal floated as the real answer.

---

## Smaller corrections

| Finding | Fix |
|---|---|
| A null `number_before` compared as `A == B + 1` — and `1 == null + 1` is `true` in JavaScript, so the first-ever sale on a device would silently take the corroboration branch | Explicit null-baseline guard → `needs_human`; new `pending_blocked` state so a sale is never transmitted without a baseline |
| No branch for a failed pre-send status read | `pending_blocked` |
| `business_day` had no date column, while VAT resolution was defined against "the sale's business date" | `business_date TEXT NOT NULL` |
| `product_price` lacked `UNIQUE (product_id, starts_at)`, so "the current price" was a coin toss | Added |
| `ticket_event.seq` was not `UNIQUE` while the sibling `outbox.seq` was | Superseded by `shop_event`, keyed on an autoincrement primary key |
| `order.state` and `fiscal_receipt.state` were two unconstrained `TEXT` columns documented as holding the same values | Separate vocabularies, both with `CHECK` constraints, and an explicit note on which is authoritative |
| Test 9 cut egress by rejecting connections, which fails in milliseconds; a real outage black-holes packets and hangs | Split into 9a reject and 9b black-hole |
| Test 11 asserted the duplicate gets "the first response", which does not exist during the fiscal round trip | Split into 11a–11d including the reload-and-pay-again case |
| "The thirteen required tests" listed fourteen | Reworded |
| Sound on new orders had no mechanism, test, risk or open question anywhere, despite real autoplay and mute-switch blockers | Risk R19, a test, and the prototype's "Turn sound on" pattern carried over deliberately |

---

## Findings I did not accept

- **Forward `REFERENCES` in the DDL** (to `staff`, `business_day`, `device`,
  `command_log` before those tables appear). Flagged as a possible error, then correctly
  withdrawn by the same reviewer: SQLite resolves foreign-key targets at DML time, so
  the schema creates cleanly as ordered.
- **`VACUUM INTO` as a backup method.** Specifically checked and confirmed correct — it
  takes a consistent snapshot of a live WAL database and rebuilds the file. The second
  reviewer also noted a benefit I had not claimed: freed pages holding deleted customer
  names do not survive into the backup.
- **"Search has no mechanism"** in the counter requirements. Correctly identified by the
  reviewer as legitimate Phase 2 screen work, not a Phase 0 gap.

---

## What this says about the phase

Nineteen substantive corrections to a planning document, several of which would have
become double-receipt or double-charge bugs in production, is a lot. It is also the
cheapest possible moment to find them: every one was a text edit rather than a code
change, a migration, or an incident in the shop.

The ones that concern me most are not the subtle distributed-systems errors — those are
the kind of thing review is expected to catch. They are **the claims that sounded
authoritative and were simply false**: "no UPDATE/DELETE grants" on a database with no
privilege system, "the hub can compute this exactly" for something unobservable, and
`order_id UNIQUE` presented as a guarantee against double printing. Each of those would
have discouraged exactly the scrutiny the thing needed. I have left them visible in the
documents as corrections rather than silently rewriting them, for that reason.
