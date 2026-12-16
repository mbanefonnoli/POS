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

---

## 3. For the owner

These do not block Phase 1, but most block Phase 2.

1. **Shop name and city.** Needed for PRODUCT.md and the receipt header.
2. **The real menu, with real prices and a VAT group for each item.** The prototype's
   are samples and are being discarded.
3. **Counter tablet and barista phone/tablet** — model, OS version, and screen size.
   This decides the breakpoints I design against and whether the private-CA approach
   (architecture §4.1) is practical on them.
4. **A ticket or label printer, or none?** Phase 3 builds the optional drinks ticket
   only if there is something to print on.
5. **Card terminal bank and model** — recorded now even though it is not integrated,
   because it affects the counter wording and the end-of-day reconciliation.
6. **How many staff, and who is an owner?** Rule 14 has exactly two roles. If the shop
   needs a third — a supervisor who can void but not change prices — say so now rather
   than in Phase 4.
7. **Does the shop already have a `.ro` domain and DNS control?** Only relevant if we
   revisit the public-certificate option.
8. **Sign-off on deferring the cloud dashboard** (architecture §2) — the one place I
   think the brief overbuilds.

---

## 4. Things I decided myself, and will change on request

Recorded so they are visible rather than buried in the code.

| Decision | Why | Reversible? |
|---|---|---|
| Server-Sent Events rather than WebSockets | Automatic reconnection and `Last-Event-ID` replay are exactly required test 10, with no library | Easily, in Phase 3 |
| One Node process, not services | A coffee shop peaks at a few orders a minute | Easily |
| Private CA rather than a public certificate | Never depends on the internet, including at renewal | Yes, but it touches every paired device |
| Windows rather than Linux for the hub | The fiscal driver is a Windows product; that constraint wins | Only if a Linux driver exists |
| ULIDs rather than integer keys | Devices generate ids, which is what makes rule 9 work | No — it is structural |
| VAT rates in basis points, money in bani | No float touches money or tax anywhere | No — it is the point |
| Build the `outbox` table in Phase 2 but drain it never | Keeps Phase 5 cheap without building it now | Yes |
| `drawing` referenced by name, not tile colour | The prototype's colour lookup gives two products sharing a colour each other's picture | No — it is a bug fix |
