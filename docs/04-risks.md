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

*Mitigation, corrected after review:* my first draft claimed `fiscal_receipt.order_id
UNIQUE` made this database-guaranteed. **That was false reassurance.** The constraint
prevents a second receipt *row*; every retry in the design reuses the same row, so it is
never consulted on the dangerous path, and two legal receipts could exist against one
valid row. No database constraint can prevent a second `POST`.

What actually guards it: the receipt state machine's invariant 1 (the `sent` state is
committed before transmission, closing the crash window), invariant 4 (no edge from
`unknown` to `sent`), `printed` being terminal, and a fresh `attempt_uuid` per attempt
so that a double print is at least **detectable** in reconciliation rather than
invisible. Simulator print-count assertions catch regressions in development only —
they do not run in production. This risk is guarded by design discipline, not by the
database, and saying otherwise would have discouraged the scrutiny it needs.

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

*Mitigation:* UPS; `VACUUM INTO` backups **every 15 minutes during trading**, plus
after the Z-report and nightly, mirrored to a USB stick in the shop; a rehearsed restore
(required test 13).

The 15-minute cadence is a review fix. My first draft backed up nightly and at
Z-report only, so a failure at 11:00 would have lost the whole morning's orders,
payments and receipt records — **while the fiscal device had already issued those
receipts legally**, leaving the shop's records and the fiscal record permanently out of
step. A restored database would also carry a receipt-number baseline a day behind the
device, undermining the `number_before` evidence the recovery algorithm depends on.
Restoring yesterday does not reconstruct today for the accountant.

The fallback during the pilot is the existing till, which is why Phase 6's "run beside
the current till" plan matters. A warm spare is the obvious answer if the pilot shows
the exposure is real.

### R7. Wi-Fi in the shop is unreliable
**Likelihood: medium · Impact: high**

Everything degrades gracefully *except* the counter, which cannot sell if it cannot
reach the hub.

*Mitigation, corrected after review:* my first draft listed mitigations that all
addressed the **barista** side while the risk statement says the **counter** is what
fails — and nothing there actually helped it. Order numbers come from the hub (rule 10),
availability is checked on the hub (rule 13), and payment and receipt both require the
hub, so a counter that cannot reach the hub cannot sell, full stop. "Wire the tablet"
is not available on the iPad/Android devices the rest of the docs assume.

Honest position: **a Wi-Fi drop stops the shop selling, and the design does not prevent
that.** What can be done is to make it short and visible — a dedicated access point
within sight of the counter, on the UPS; the counter showing its connection state
plainly and never optimistically; the open order surviving in the database so nothing is
lost when it returns. A genuinely offline-capable counter would mean devices allocating
order numbers and checking availability locally, which breaks rules 10 and 13. **I do
not recommend it, and the owner should know the exposure rather than be told it is
mitigated.** A wired counter terminal instead of a tablet would remove this risk
entirely and is worth considering.

### R8. Tablets update themselves and break something
**Likelihood: medium · Impact: medium**

An OS or browser update lands overnight and the screen behaves differently, or kiosk
mode exits.

*Mitigation:* pin tablet OS updates to a known schedule outside service hours. Keep a
third device as a cold spare. Avoid anything exotic in the frontend — this is a reason
to keep the stack boring. Moving from a private CA to a public certificate
(architecture §4.1) removes the largest part of this risk, since nothing depends on a
device-local trust store surviving an update.

Related and unavoidable: **kiosk mode does not survive a reboot** on either platform —
iOS Guided Access is cleared by a restart, Android screen pinning by a reboot. The
mechanisms that do survive need MDM. Opening the tablets is therefore a manual step in
the morning routine and belongs in the staff guide.

### R9. Phase 5 leaks customer names to the cloud
**Likelihood: low · Impact: high**

Rule 16 is absolute, and an outbox is exactly the mechanism that would break it by
accident — someone adds a field to a payload six months from now.

*Mitigation, corrected after review:* my first draft proposed "a test that scans every
`outbox` row for anything name-shaped". **That is not implementable** — a Romanian first
name is indistinguishable by pattern from a product name, a note or a staff label, so
the scanner would either miss real leaks or fail the build constantly.

The enforceable version is a **field allowlist**: every outbox payload is constructed by
copying explicitly permitted keys, and any key not on the list is dropped rather than
inspected. The test asserts the allowlist, not the contents. The review also showed this
leak was wider than the outbox — see risk R18. Deferring the cloud tier (architecture
§2) removes most of the remaining exposure for now.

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

### R18. Customer names leak into places nobody thought of
**Likelihood: was certain in the first draft · Impact: medium**

The Phase 0 review found that my first data model wrote the customer name into
`command_log.response_json`, `audit_log`, `undoable_action.inverse_json` and event
payloads, while rule 16 compliance was defined as nulling a single column — and the
tests asserting compliance checked only that column. Names would have persisted
indefinitely in the live database and in every backup, with a green test suite.

*Mitigation:* a field allowlist on every JSON payload, redaction at the log sink, and a
test that asserts absence across **every** table rather than `order`. Fixed in data
model §7. Recorded here because the shape of the mistake — a privacy rule enforced in
one place while the data travels through five — is one to watch for again in Phase 5.

### R19. The barista screen comes back silent
**Likelihood: high · Impact: medium**

"Sound on new orders" is a brief requirement with a real platform blocker that no part
of my first draft addressed. Browsers will not play audio without a prior user gesture,
a suspended `AudioContext` does not resume by itself after a reload, and an iPad's
hardware mute switch silences Web Audio entirely. After exactly the events architecture
§4.2 plans for — power cut, reboot, re-pinning the kiosk — the screen can come back
visually perfect and permanently mute, and the barista discovers it by missing orders.

*Mitigation:* the prototype already has the right pattern and it should be carried over
deliberately — an explicit "Turn sound on" control with a visible pressed state, so the
screen can never look armed while silently muted. The state is restored on load and the
control is prominent when sound is off. A test asserts the control survives a reload.
Staff guide: checking the sound is part of opening up. **The hardware mute switch cannot
be detected from a web page at all**, which is worth knowing before relying on sound as
the only signal — the late warning after five minutes is the visual backstop.

### R20. A fiscal fault stops drinks being made
**Likelihood: was certain in the first draft · Impact: medium**

My first data model created the barista ticket only after the receipt resolved
successfully, so a paper jam would have meant a paid customer's drink never reached the
person making it — contradicting the brief's "one device must also be able to do
everything" and the system's own "the payment is safe, keep going" posture.

*Mitigation:* fixed. The ticket is created at `payment_captured`; the receipt resolves
on its own track. See `02-fiscal-receipt-states.md` §6.

---

### R21. The product becomes a platform before it has worked once
**Likelihood: medium · Impact: high**

Raised after Phase 2, when the intent to serve the wider hospitality industry
came up. The failure mode is generalising for imagined restaurants before the
one real coffee shop has taken money through this system during a real rush:
building tables, split bills and multi-tenancy against guesses instead of
evidence, and arriving at something that serves nobody well.

*Mitigation:* the owner chose pilot-first, which is the right call and removes
most of this risk. The quick-service assumptions are now written down in
PRODUCT.md with where each is enforced, so reversing one is a known cost rather
than a discovery. **The discipline to hold: no restaurant feature gets built
until the coffee shop has traded on this for a period the owner is happy with.**

### R22. One site's failure stops a business, and nobody is on call
**Likelihood: medium · Impact: high**

For one shop the owner is present and the old till is the fallback. For a
customer's restaurant on a Friday night neither is true, and a POS that cannot
print stops them trading.

*Mitigation:* none yet, and the plan contains none — no remote monitoring, no
remote diagnosis, no way to see a site's receipt states without being there.
Recorded as open question 6.2. **This needs answering before a second site
exists, not after.**

---

## Accepted without mitigation

- **The card terminal is not integrated.** Staff key the amount in by hand and confirm
  on screen. Mis-keying is possible and undetectable by us. Accepted for release one by
  the brief; worth revisiting once the shop has lived with it.
- **One shop, one hub, no high availability.** Correct for the size of the problem.
- **No stock control**, so sold-out is a manual toggle someone has to remember during a
  rush. Accepted; it is also the cheapest thing in the system to get wrong without harm.
