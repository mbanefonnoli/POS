# Phase 0 — Risk list

**Status:** proposal for approval. Ordered by what would actually hurt the shop.

Likelihood and impact are my judgement, not measurements.

---

## Severe — could cost money, a fine, or the ability to trade

### R1. The Romanian firmware does not behave like the documentation I read
**Likelihood: medium · Impact: severe**

The entire receipt recovery design rests on `GET /receipts/status` returning a usable
`currentReceiptNumber` and `currentZNumber`, and on the `executate/` copy carrying our
`uuid`. I verified both from DxPrint's published OpenAPI and corroborated the
underlying capability in Datecs' Programmer's Manual — but that manual is the
general/Bulgarian "X" series document, and **Romanian fiscal firmware is a separate
certification**. I have seen no Romanian protocol manual and no real device.

*Mitigation:* Phase 1 proves this against hardware or declares it unproven and stops —
that is already the brief's instruction and I intend to follow it literally. Get the
Romanian protocol documentation from the distributor before buying. Make the
`FiscalDevice` interface the only coupling point so a driver swap is contained.

### R2. The `executate/` copy is written after the reply, not before
**Likelihood: medium · Impact: severe**

The second recovery channel assumes the driver records our `uuid` on disk *before* it
answers. If it writes afterwards, there is a window where a receipt has printed, the
reply is lost, and the corroboration file does not exist yet — so the system reaches
`needs_human` on sales it could otherwise have resolved automatically.

*Mitigation:* this is a specific, answerable question for Phase 1 testing. Not fatal —
it degrades to asking a person, which is the safe direction. Worth knowing the real
answer so staff are not interrupted needlessly.

### R3. Someone rings a sale on the fiscal device's own keyboard
**Likelihood: medium · Impact: high**

The ECR has its own keys. A sale rung directly on it moves the receipt counter without
our knowledge, and if that happens during a lost reply, the counter comparison points
at the wrong conclusion.

*Mitigation:* the algorithm already refuses to guess in this case (`A > B+1` →
corroborate → `needs_human`). Operationally: the staff guide must say the fiscal device
is not to be used directly while the POS is running. Worth considering a fiscal
*printer* rather than an ECR for the pilot, since a printer has no keyboard — a real
argument for the FP-700 class over the DP-25 class. **Decision needed.**

### R4. Double receipt through a path nobody modelled
**Likelihood: low · Impact: severe**

The thing the whole design exists to prevent. The modelled paths are covered; the risk
is an unmodelled one — a well-meaning retry added later, a queue that redelivers, an
operator tapping something twice on a screen built in a hurry in Phase 4.

*Mitigation:* `fiscal_receipt.order_id` is `UNIQUE`, so the database refuses a second
receipt record for one order regardless of what the code above it believes. `printed`
is terminal with no outbound edge. The simulator counts its own prints and the tests
assert that count, which catches a double send even if the state machine looks right.

### R5. VAT set up wrong
**Likelihood: medium · Impact: severe**

Wrong VAT group on a product, or a rate that changes without the start date being set,
produces incorrect fiscal receipts at scale and quietly. Takeaway versus sit-in may
attract different treatment, which is precisely the kind of thing a coffee shop gets
wrong.

*Mitigation:* not a software problem and must not be solved by software. Rule 2 already
forbids rates in code. Every group carries `confirmed_by` / `confirmed_at` from the
accountant, and a product cannot be sold without a group. Listed for the accountant in
[`05-open-questions.md`](05-open-questions.md). **I will not settle this.**

---

## High — would disrupt service

### R6. The shop computer is a single point of failure
**Likelihood: medium · Impact: high**

One mini PC runs the hub, the database and the fiscal driver. If it dies mid-morning,
the shop cannot sell through this system at all.

*Mitigation:* UPS; nightly `VACUUM INTO` backups mirrored to a USB stick in the shop;
a rehearsed restore (required test 13). The honest fallback during the pilot is the
existing till, which is exactly why the brief's Phase 6 "run beside the current till"
plan matters. Accepting this risk is reasonable for one shop; a warm spare is the
obvious later answer if the pilot shows the exposure is real.

### R7. Wi-Fi in the shop is unreliable
**Likelihood: medium · Impact: high**

Everything degrades gracefully *except* the counter, which cannot sell if it cannot
reach the hub.

*Mitigation:* wire the counter tablet if it has an Ethernet option, or at minimum put
the access point where the counter is. SSE reconnects on its own and the device outbox
covers brief gaps. Required test 10 proves the barista side; the counter side needs
the same treatment and a visible connection state that is never silently optimistic.

### R8. Tablets update themselves and break something
**Likelihood: medium · Impact: medium**

An OS or browser update lands overnight and the PWA behaves differently, or the
private CA stops being trusted, or kiosk mode exits.

*Mitigation:* pin tablet OS updates to a known schedule outside service hours. Keep a
third device as a cold spare. Avoid anything exotic in the frontend — this is a reason
to keep the stack boring. The private CA choice (architecture §4.1) is more exposed to
this than a public certificate would be, which is the main argument against it.

### R9. Phase 5 leaks customer names to the cloud
**Likelihood: low · Impact: high**

Rule 16 is absolute, and an outbox is exactly the mechanism that would break it by
accident — someone adds a field to a payload six months from now.

*Mitigation:* a test that scans every `outbox` row for anything name-shaped and fails
the build. Recommending the cloud tier be deferred entirely (architecture §2) removes
most of this risk for now.

---

## Medium — would cost time or trust

### R10. Staff do not trust the recovery screen and charge the customer twice
**Likelihood: medium · Impact: high**

The system can be perfectly correct and the shop can still take money twice, because a
flustered barista in front of a queue does not believe the screen.

*Mitigation:* this is a wording and training problem, not an engineering one. Every
message leads with the payment being safe. `needs_human` gives an instruction, not an
error. The staff guide and the pilot rehearse a jam deliberately, so the first time it
happens is not during a rush. **I rate this as likely as the technical failure modes
and would push for rehearsal time in the pilot.**

### R11. Romanian text overflows the layout
**Likelihood: high · Impact: low**

Romanian runs noticeably longer than English and the prototype was designed in English,
with tight boxes — `maxlength="18"` on the customer name, a three-column barista board,
and a fixed-width order panel at `clamp(290px, 34vw, 390px)`.

*Mitigation:* required test 14 covers all four language × size combinations, and
diacritic rendering is asserted rather than eyeballed. Cheap to fix early, tedious to
fix late.

### R12. Scope creeps back in
**Likelihood: medium · Impact: medium**

Loyalty, stock and tables are excluded now, and they will be asked for during the
pilot, when the system is working and the appetite is highest.

*Mitigation:* the exclusion is recorded in PRODUCT.md. The data model stays open to
several shops but builds no screens for it, which is the right precedent for the rest.

### R13. The brief's own plugin workflow cannot be followed as written
**Likelihood: certain · Impact: low**

The `engineering` plugin is not installed and is not in any configured marketplace, so
six of the brief's checkpoints have no source: `system-design`, `architecture`,
`testing-strategy`, `code-review`, `deploy-checklist` and `documentation`.

*Mitigation:* the owner directed that Phase 0 be written unaided, and it was —
labelled as such at the top of each document. `/code-review:code-review` stands in at
phase ends. The Impeccable and frontend-design steps are unaffected and all six
Impeccable modes the brief names are present. **Phase 6's `deploy-checklist` and
`documentation` steps will hit the same wall** and need the same decision then.

---

## Accepted without mitigation

- **The card terminal is not integrated.** Staff key the amount in by hand and confirm
  on screen. Mis-keying is possible and undetectable by us. Accepted for release one by
  the brief; worth revisiting once the shop has lived with it.
- **One shop, one hub, no high availability.** Correct for the size of the problem.
- **No stock control**, so sold-out is a manual toggle someone has to remember during a
  rush. Accepted; it is also the cheapest thing in the system to get wrong without harm.
