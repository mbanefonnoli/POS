# Phase 0 — Open questions

Three audiences. I have answered none of these myself, and the legal and tax ones I
will not answer at any point in this project.

---

## 1. For the accountant

Rule 2 says the accountant confirms every VAT group. Rule 4 says to ask for the refund
procedure before building refunds. These block Phase 4 and parts of Phase 2.

1. **What VAT rate applies to each thing the shop sells?** Coffee, tea, soft drinks,
   bottled water, cakes and pastries, packaged goods. One group per product, confirmed
   in writing.
2. **Does takeaway differ from sit-in?** This is the question most likely to be got
   wrong, and it changes the data model's behaviour if the answer is yes — the same
   product would need a different VAT group depending on the service type, which the
   current schema does not do. **If the answer is yes, tell me before Phase 2.**
3. **Are any rate changes scheduled?** The system supports future-dated rates; it
   needs to know about them.
4. **Which tax group letter (A–H) on the fiscal device maps to which rate?** The device
   is programmed with its own groups and ours must line up exactly.
5. **What is the correct procedure for a refund or a correction?** A voided drink, a
   wrong order discovered after the receipt, a customer refund the next day. Romanian
   practice uses a *storno* / "bon de stornare" and the Datecs protocol has explicit
   storno receipt types — but the *procedure*, and what documentation must accompany
   each case, is the accountant's call. **No refund functionality is built until this
   is answered.**
6. **What must the end-of-day export contain**, and in what format, for the
   accountant's own system?
7. **What are the retention requirements** for sales records, and does anything in
   rule 16's end-of-day deletion of customer names conflict with them? I do not believe
   it does — a customer's first name is not part of the fiscal record — but it should
   be confirmed rather than assumed.
8. **Is a tip subject to VAT, and how should it appear on the receipt** — or should it
   not appear on the fiscal receipt at all? The prototype treats a tip as an addition
   to the amount paid, which may not be correct fiscally.

> I have deliberately written no VAT rates into any document in this repository.
> Romania's rates changed in 2025 and I will not be the source for them.

---

## 2. For an authorised fiscal technician / the distributor

These block Phase 1. Without them, Phase 1 ends with a finished simulator and an
explicit statement of what is unproven — which the brief anticipates.

1. **Which Datecs models are currently certified for use in Romania**, and which of
   those the distributor actually supplies and services locally?
2. **Can I have the Romanian protocol documentation?** I have read the general
   Programmer's Manual (v2.00, 2019) for the FMP-350X / FP-700X / DP-25X family and
   verified command 76 (4Ch). I need to know whether the Romanian firmware's command
   set and responses match. Rule: never invent commands.
3. **ECR or fiscal printer?** A fiscal printer has no keyboard, which removes risk R3
   — staff cannot ring a sale directly on it behind the system's back. I lean towards
   a printer for that reason alone. Does this conflict with anything in Romanian
   regulation for a shop of this type?
4. **Does `GET /receipts/status` expose whether a receipt is currently open?** DxPrint's
   schema returns the receipt number, Z number, total count and the
   `isReceiptIssuedAfterZReport` flag, but does not appear to expose the device's
   `IsOpen` state, which native command 4Ch does return. A half-open receipt is a real
   failure mode and I need to know how to detect it.
5. **When does the driver write its `executate/` copy** — before it replies, or after?
   This decides whether the second recovery channel has a blind window. See risk R2.
6. **Does the device have a training or non-fiscal mode** we can use for Phase 1, and
   what exactly switches it in and out? **No command that could issue a real receipt
   will be sent without the owner's explicit approval first.**
7. **What are the reporting obligations to ANAF**, who performs them, and does anything
   the POS does affect them?
8. **Who services the device, and what is the response time** if it fails during
   trading hours?
9. **Does the DxPrint driver run as a Windows service, or as a tray application that
   needs a logged-in session?** This decides whether the hub can run as a service at
   all. A service in Session 0 cannot interact with a desktop tray app, and the failure
   mode is the worst possible: after a power cut the hub comes up, takes orders and
   captures payments, and only then finds it cannot issue a receipt. **Ask before
   buying.**

---

## 3. For the owner

These do not block Phase 1, but most block Phase 2.

1. **Shop name and city.** Needed for PRODUCT.md and the receipt header.
2. **The real menu, with real prices and a VAT group for each item.** The prototype's
   are samples and are being discarded.
3. **Counter tablet and barista phone/tablet** — model, OS version, and screen size.
   This decides the breakpoints I design against, and whether kiosk mode is workable
   without MDM (architecture §4.2).
4. **A ticket or label printer, or none?** Phase 3 builds the optional drinks ticket
   only if there is something to print on.
5. **Card terminal bank and model** — recorded now even though it is not integrated,
   because it affects the counter wording and the end-of-day reconciliation.
6. **How many staff, and who is an owner?** Rule 14 has exactly two roles. If the shop
   needs a third — a supervisor who can void but not change prices — say so now rather
   than in Phase 4.
7. **Does the shop have a domain with DNS control?** This is now load-bearing rather
   than optional. The Phase 0 review ruled out the private-CA approach — a web page
   cannot install a trust anchor on an iPad or an Android tablet, so pairing could not
   have done it. The recommended approach is a real certificate issued over DNS-01 for
   a name resolving to the hub's LAN address, which needs a domain the owner controls.
   **If there is no domain, the fallback is plain HTTP on an isolated LAN, which does
   not meet the brief's HTTPS requirement and would need to be accepted explicitly.**
8. **Is a wired counter terminal acceptable instead of a tablet?** Risk R7, rewritten
   after review: a Wi-Fi drop stops the shop selling and the design does not prevent
   that. A wired counter removes the risk entirely. It costs the tablet's flexibility.
9. **Is sound alone acceptable as the new-order signal on the barista screen?** An
   iPad's hardware mute switch silences web audio and a web page cannot detect it. The
   five-minute late warning is the visual backstop, but the owner should know the
   limitation rather than discover it.
10. **Sign-off on deferring the cloud dashboard** (architecture §2) — the one place I
   think the brief overbuilds.

---

## 4. Things I decided myself, and will change on request

Recorded so they are visible rather than buried in the code.

| Decision | Why | Reversible? |
|---|---|---|
| Server-Sent Events rather than WebSockets | One-directional push over a LAN, no library needed. **Note:** the browser's own `Last-Event-ID` replay is not used — see the row below | Easily, in Phase 3 |
| One Node process, not services | A coffee shop peaks at a few orders a minute | Easily |
| ~~Private CA~~ → **public certificate via DNS-01** | **Reversed after review.** A web page cannot install a trust anchor on iOS or Android, and a certificate error is not a secure context, so the stated "never block a sale" fallback did not exist | Needs a domain; see owner question 7 |
| Windows rather than Linux for the hub | The fiscal driver is a Windows product; that constraint wins | Only if a Linux driver exists |
| ULIDs rather than integer keys | Devices generate ids, which is what makes rule 9 work | No — it is structural |
| VAT rates in basis points, money in bani | No float touches money or tax anywhere | No — it is the point |
| Build the `outbox` table in Phase 2 but drain it never | Keeps Phase 5 cheap without building it now | Yes |
| Devices keep their own replay cursor rather than using SSE `Last-Event-ID` | **Changed after review.** `Last-Event-ID` is lost on a page reload, which is exactly what a sleeping tablet does | No — it is a correctness fix |
| The barista ticket is created at payment, not after the receipt resolves | **Changed after review.** Otherwise a paper jam stops a paid customer's drink being made | No |
| One `attempt_uuid` per transmission attempt, not one per sale | **Changed after review.** One per sale made a genuine double print invisible to reconciliation | No |
| `drawing` referenced by name, not tile colour | The prototype's colour lookup gives two products sharing a colour each other's picture | No — it is a bug fix |

---

## 5. Raised during Phase 2

These came out of building, and two of them block correct trading.

1. **Is a tip subject to VAT, and must it appear on the fiscal receipt?**
   Already question 1.8, now urgent and concrete. The code currently collects
   a tip, stores it in `payment.tip_bani`, and **does not send it to the
   fiscal device** — `FiscalSale` has no tip field. So cash in the drawer is
   `goods + tip` while the fiscal record is `goods`, and the till will not
   reconcile. I have deliberately not guessed: whether a tip is part of the
   taxable supply, a separate line, or outside the receipt entirely is the
   accountant's call, and the answer changes the data that reaches the device.
   **Until it is answered, the tip is an unreconciled difference. Flagging it
   rather than papering over it.**

2. **Who confirms a VAT group, and how is that recorded?** The hub now
   refuses to sell any product whose `vat_group.confirmed_at` is NULL. The
   demo seed marks its two groups confirmed by the literal string
   `SEED-PLACEHOLDER` and the hub prints a warning naming it at startup.
   Before trading, a real name and date must replace that. Phase 4 builds the
   owner screen for it.

3. **What timezone is the business day?** The hub now derives the business
   date from `Europe/Bucharest` (overridable with `POS_TZ`), not UTC — a sale
   at 01:00 belongs to that night's trading, and VAT rates resolve against
   this date. Confirm the shop's actual day boundary: if the shop closes at
   02:00, a date that rolls at midnight splits one night's trading across two
   business days and two Z-reports.

4. **Does the shop have a domain with DNS control?** Still open from Phase 0
   and now blocking the install: without it there is no trusted HTTPS on the
   LAN, and the fallback is plain HTTP, which does not meet the brief.

5. **Confirm the shop's closing time.** Taken from "it doesn't work till
   midnight" that the shop closes before midnight, so a calendar-date business
   day is safe and needs no special handling. If any site ever trades past
   midnight, one night's work would split across two business days and two
   Z-reports, and the day boundary would have to become a setting.

---

## 6. For the owner, about selling this to other businesses

Recorded after Phase 2, when the intent to serve the wider hospitality industry
came up. **None of these blocks the pilot.** They block the second customer,
and they are cheaper to think about now than after the first install.

1. **Who buys and owns the hardware at each site?** Answered "haven't thought
   about it yet", which is a fine answer and the reason it is written here. It
   decides whether you support one known mini PC and one fiscal device, or
   every combination a customer already owns — a large difference in cost.
2. **Who answers the phone at 20:00 on a Friday when a site cannot print?**
   A POS failure stops a business trading. Whatever the plan is, the software
   has to support it: remote monitoring, remote diagnosis, and a way to see a
   site's receipt states without visiting. None of that exists and none of it
   is in the current phases.
3. **How does a new site get set up?** Today the hub seeds a demo shop on
   first run. A real product needs menu import, VAT group setup, device
   pairing and fiscal configuration as a guided process a non-engineer can do.
4. **GDPR changes shape.** For one shop you are the controller of your own
   customers' data. Selling to other businesses makes you a **processor** of
   theirs: a data processing agreement, defined retention, breach
   notification, and a documented position on where data lives. Rule 16's
   end-of-day deletion helps; it is not the whole answer.
5. **Fiscal certification varies by device.** Each model a customer owns is a
   separate integration and a separate thing to prove. The `FiscalDevice`
   interface keeps this contained, but contained still means an adapter, a
   real device to test against, and a technician to confirm it.
6. **What is the commercial model?** Per site, per terminal, per month? It
   affects licensing, device pairing limits, and what the hub must enforce.
