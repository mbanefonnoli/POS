# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Delegated, pending Phase 0 sign-off: TypeScript throughout in one repository; a hub
service on a shop computer with SQLite serving the counter and barista screens over
the shop's own LAN. Proposed by the owner in the project brief, challenged and
confirmed in `docs/00-architecture.md`.

## Users

**Primary — the barista on shift.** One or two people, standing, at a counter, with a
queue in front of them. They are taking an order, making drinks, and handling money,
often all three within the same minute. Hands may be wet or milky. They are
interrupted constantly. They are not trained on software and will not read help text.
They work in Romanian.

**Primary — the same person at the hatch.** The barista queue is the same job seen from
the machine rather than the till. On a quiet shift one person does both on one device;
on a busy shift two people split it across two devices.

**Secondary — the owner.** Sets up products, prices and VAT groups, manages staff PINs,
reads the end-of-day totals, exports for the accountant. Works outside service hours,
on the same hardware or a laptop.

**Not a user — the customer.** The customer never touches the system. They are the
reason for every speed constraint in it.

**Later, not yet — other hospitality businesses.** See `## Direction`. The
first release serves one coffee shop and is built as quick service.

## Product Purpose

A point-of-sale system for one independent coffee shop in Romania that takes an order,
takes payment, causes a legal fiscal receipt to be issued by an approved fiscal device,
and puts the drinks in front of the person making them.

Success is that a sale takes fewer seconds than the current till, that no sale is ever
charged twice, that no receipt is ever issued twice, and that the shop can keep selling
when the internet is down.

## Direction

**Updated after Phase 2.** The owner's longer-term intent is a product for the
Romanian hospitality industry, not software for one shop.

Three decisions taken when that came up:

1. **The coffee shop is still the first real customer.** It gets built,
   piloted and made to survive a real rush before anything is generalised. A
   POS that has never taken money in a real service is a guess, and the second
   customer is far cheaper than the first.
2. **Quick service only in the first release.** One order, one payment, paid
   immediately. That covers cafes, bakeries, takeaways and bars honestly.
   Table service is a different order lifecycle and is not being built yet.
3. **Who owns and supports the hardware at each site is undecided.** Recorded
   as an open commercial question rather than silently assumed.

What this changes today: nothing in the build. `shop_id` is already on every
table, `FiscalDevice` is already an interface, and the hub is already per-site
— the Phase 0 brief asked for the data model to stay open to several shops and
it did. What it changes is that the quick-service assumptions below are now
*temporary* rather than permanent, and they are written down so the cost of
reversing one is known rather than discovered.

### Quick-service assumptions a restaurant would break

Each is currently enforced in the schema or the rules, deliberately. Each would
need deciding again, not just loosening.

| Assumption | Where it lives | What a restaurant needs instead |
|---|---|---|
| One payment per order | `UNIQUE (order_id)` on `payment` | Split bills — several payments against one tab |
| An order is paid immediately | `order.state` draft then paid | A tab open for an hour, paid at the end |
| Lines freeze once the order leaves draft | `order_line_frozen_after_payment` trigger | Items added after a course is sent to the kitchen |
| One ticket per order | `UNIQUE (order_id)` on `ticket` | Courses fired in waves: starters, then mains |
| One person at one till | Session model, counter screen | Waiters each carrying several tables |
| The customer is at the counter | The whole counter flow | A table number and a floor plan |

None of these is wrong today. All of them are the right call for a counter.

## Positioning

Built against one shop's actual counter rather than configured down from a multi-site
platform. Two consequences a general POS could not truthfully copy:

- **It sells with no internet.** The hub is in the shop. The cloud is downstream of it
  and strictly optional. Losing the connection degrades reporting, never selling.
- **It treats the fiscal receipt as a distributed-systems problem, not a print job.**
  Every receipt has an explicit state, a lost reply is a first-class outcome with a
  defined recovery, and the system refuses to guess rather than risk a double receipt.

## Operating Context

- A counter tablet, and a second phone or tablet at the machine. Either device must be
  able to do the whole job alone.
- Wi-Fi inside the shop. Internet from the street, which drops.
- An approved fiscal cash register beside the till, connected to the shop computer.
- A bank card terminal, operated by hand and **not integrated** in the first release.
  Staff read the amount off the screen, key it into the terminal, and confirm.
- Cash, which means change, which means the system must do the subtraction so the
  barista does not have to.
- Peak is a morning rush. The design target is the thirty seconds between "two
  cappuccinos" and the next customer.

## Capabilities and Constraints

**First release**

- Counter: menu by category, search, favourites, size, milk, extras, note, customer
  name, takeaway or sit-in, repeat last order, clear with undo.
- Payment: cash with change calculation, card confirmed by hand, optional tip.
- Fiscal receipt with visible status and a safe recovery path.
- Barista queue: New, Making, Ready, Collected. Sound on new orders, late warning
  after five minutes.
- Optional printed drinks ticket.
- Owner area: products, prices, VAT groups, sold out, staff PINs, end-of-day totals,
  CSV export.

**Deliberately excluded from the first release.** Loyalty, online ordering, delivery
apps, stock, multiple shops, tables, AI features. The data model stays open to several
shops; no screens for it are built.

**Hard constraints**

- Money is stored as whole bani. Never floating point. Input accepts both `14.50`
  and `14,50`.
- VAT rates are owner-editable settings with a start date, never written into code.
  Every product needs a VAT group before it can be sold.
- An order line stores its own copy of name, price, options and VAT group. Later menu
  changes never alter an open or finished order.
- Finished sales are never edited or deleted. Corrections are new linked records
  carrying the staff member and the reason.
- Only the approved fiscal device issues the legal receipt. Nothing the system prints
  may be labelled a fiscal receipt.
- The hub assigns order numbers. The hub, not the screen, enforces roles.
- Customer names are optional, deleted at end of day, never sent to the cloud, never
  written to logs.
- Nothing on a selling screen may depend on an outside website. Fonts and images are
  bundled locally.

**Explicitly undecided — owner to confirm**

- Shop name and city.
- Fiscal cash register make and model. *Owner answered "not bought yet" and asked for
  a recommendation; Phase 0 proposes one.*
- Fiscal driver. *Same — unchosen, Phase 0 proposes one. The deciding criterion is
  whether the driver can report, after a lost reply, whether a receipt was issued.*
- Shop computer. *Same — unchosen, Phase 0 proposes one.*
- Counter tablet model and barista phone/tablet model.
- Ticket or label printer model, or none.
- Card terminal bank and model. Not integrated in release one regardless.
- The accountant's refund and correction procedure. Refunds are not built until this
  is confirmed.
- VAT group for each product, and the rates themselves, with start dates.

## Brand Commitments

- **Staff language is Romanian**, with English as a second language. All text comes
  from language files. Romanian diacritics — ă, â, î, ș, ț — must be checked at every
  screen size.
- **The approved prototype at `reference/prototype.html` is binding** for the screens,
  the order flow, the wording style, the cherry red order panel, the coloured tiles,
  and the layered cup drawings that change with size and milk. Its single-file code,
  browser storage, sample prices, demo PIN and simulated receipt are explicitly not
  carried forward.
- **Voice, taken from the prototype and to be matched in Romanian:** plain, calm,
  imperative, no jargon, no exclamation. "Tap a drink to start the order." "The payment
  is safe, so do not charge again." It tells staff what to do next, especially when
  something has gone wrong.

## Evidence on Hand

- `reference/prototype.html` — the approved working demo. Read and traced in full.
  Contains the real screen inventory, the real wording, and the `cup()` drawing
  routine to be carried over.
- No fiscal device documentation yet. No device, driver or distributor contact.
  Phase 1 cannot produce a real-device proof until this exists.
- No accountant input yet. No confirmed VAT groups or rates.
- No real menu or prices. The prototype's are samples and are discarded.

## Product Principles

1. **The counter is a stopwatch.** Speed and clarity during service beat every other
   consideration, including decoration and including configurability.
2. **Never charge twice, never print twice.** When the system cannot determine what
   happened, it stops and asks a person. It does not guess and it does not retry
   blindly.
3. **A finished sale is a fact, not a record to tidy.** Money and tax history is
   append-only. Corrections are new entries that point at the old ones.
4. **The shop keeps selling.** No selling path may depend on the internet, the cloud,
   or any third party reachable only over the street.
5. **Tell the truth on screen.** Status is always visible, never signalled by colour
   alone, and never optimistic about something the system has not confirmed.

## Accessibility & Inclusion

- WCAG 2.2 AA. Keyboard access throughout and a visible focus indicator.
- Touch targets at least 48 px. *The prototype currently ships 44–46 px and must be
  raised.*
- Status is never conveyed by colour alone; every state carries a label or glyph.
- Romanian and English, switchable, with diacritics verified at tablet and phone sizes.
- Usable with wet hands, in a hurry, by someone being spoken to at the same time.
