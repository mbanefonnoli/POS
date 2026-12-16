# Phase 0 — Architecture

**Status:** proposal for approval. No application code written.
**Author:** Claude, unaided. The `engineering` plugin named in the brief is not
installed and is not available in any configured marketplace; the owner directed that
Phase 0 be written without it. Nothing in this document was produced by a plugin.

---

## 1. The decision that drives everything else

Rule 7 says that when no answer arrives from the fiscal device we must *find out*
whether the receipt was issued before any retry, and stop and ask a person if that
cannot be determined. Everything else in this system is ordinary shop software. That
one sentence is the hard part, and it is a **hardware and driver selection
requirement**, not something the application can solve on its own.

So Phase 0 started there. The owner has not bought a device or chosen a driver, and
asked for a recommendation.

### What I verified, from primary sources

**The Datecs protocol exposes the exact query we need.** From the Datecs
Programmer's Manual (v2.00, 2019), command 76 (4Ch), quoted verbatim:

```
Command: 76 (4Ch) Status of the fiscal transaction
Parameters of the command: none
Answer: {ErrorCode}<SEP>{IsOpen}<SEP>{Number}<SEP>{Items}<SEP>{Amount}<SEP>{Payed}<SEP>

  IsOpen  0 - Receipt is closed;  1 - Normal receipt is open;
          2/3/4 - Storno receipt is open (operator mistake / refund / tax base reduction)
  Number  - The number of the current or the last receipt (1...9999999)
  Items   - number of sales registered on the current or the last fiscal receipt
  Amount  - The sum from the current or the last fiscal receipt
  Payed   - The sum payed for the current or the last receipt
```

**Caveat, and it matters:** that manual is Datecs' general/Bulgarian-market
Programmer's Manual for the "X" series. **Romanian firmware is a separate
certification and may differ.** I have not seen a Romanian Datecs protocol manual. The
Romanian variant must be confirmed by the distributor or an authorised technician
before Phase 1 writes a single command.

**Both drivers named in the brief are Datecs-family.** `FiscalNet` is published by
datecs.ro, the Romanian importer, for DP25, DP150, WP500, WP50, FP800, FP700 and
FP650. `DxPrint` supports 15 Datecs and Daisy models. The brief's own shortlist
therefore already points at Datecs hardware.

**DxPrint publishes its integration API, and it exposes the recovery primitive.**
From its OpenAPI specification:

| Endpoint | Operation | Why it matters |
|---|---|---|
| `POST /receipts` | `printSaleReceipt` | Issue the receipt |
| `GET /receipts/status` | `getLastReceiptStatus` | **The recovery query** |
| `GET /status` | `getDeviceStatus` | Health, paper, readiness |
| `POST /reports/z` | `printReportZ` | End of day |
| `POST /reports/x` | `printReportX` | Mid-day totals |

`GET /receipts/status` returns:

```
currentReceiptNumber        integer
currentZNumber              integer
receiptTotalCount           integer
zReportBlockDatetime        string, nullable
isReceiptIssuedAfterZReport boolean, nullable
```

Two further findings from the same specification, both load-bearing:

- **`POST /receipts` accepts an optional client `uuid`.** The spec says: *"Identificator
  optional al clientului. Driverul nu îl validează. Îl păstrează în copia bonului din
  `executate/`."* — the driver does not validate it, but it keeps it in the copy of the
  receipt in the `executate/` directory. **This is a second, independent recovery
  channel**: after a lost reply we can look for our own sale ID on disk. It is
  explicitly *not* an idempotency key — the driver will happily print twice if we send
  twice. The protection has to be ours.
- **The driver serialises and reports contention explicitly.** `"Bonul este in
  executie. Incercati din nou!"` returns HTTP 400, and the busy timeout returns
  `"Timeout: Imprimanta este ocupata de prea mult timp. Reincercati."` Note that the
  driver's own message says *retry* — **we must not obey it**. A timeout is precisely
  the case where rule 7 forbids a blind retry.

### Recommendation

| Decision | Recommendation | Why |
|---|---|---|
| Fiscal device | **Datecs**, ECR class (DP-25X / DP-150X) or fiscal printer class (FP-700 family) | Native protocol exposes command 4Ch; both candidate Romanian drivers support it |
| Fiscal driver | **DxPrint** | The only candidate whose API I could read publicly. It has `GET /receipts/status`, the `uuid` passthrough with an on-disk `executate/` copy, explicit busy and timeout errors, and plain HTTP+JSON — which also makes the simulator honest |
| Shop computer | **Windows mini PC**, fanless, N100-class, 8–16 GB, SSD, on a UPS | The fiscal driver is a Windows product. That is the binding constraint and it decides this. Linux is cleaner for everything else and loses anyway |

**The driver matters more than the device here.** The device has the capability
natively; the risk is a driver that hides it. That is the single criterion I selected
on, and it is why I can recommend DxPrint but cannot responsibly recommend FiscalNet —
not because it is worse, but because I could find no public API documentation for it
and will not guess at a product's capabilities.

**None of this is settled.** Items for the authorised technician and the distributor
are listed in [`05-open-questions.md`](05-open-questions.md).

---

## 2. Where I think the brief overbuilds

The brief asked me to challenge the proposed architecture and to say when the owner is
overbuilding. One thing qualifies.

### Drop the Vercel + Postgres dashboard from the first release

The proposal is a Next.js owner dashboard on Vercel with Postgres, fed by a one-way
outbox from the hub, built in Phase 5.

For **one shop with one owner**, the end-of-day totals and CSV export already specified
in Phase 4 cover the actual need. The owner is physically in the shop. Against that,
the cloud tier costs:

- a second schema and the drift between it and the hub's,
- a second deployment target, with its own secrets, auth and billing,
- sync semantics to design, test and operate,
- and a **privacy surface that must be proven, not assumed** — rule 16 says customer
  names never go to the cloud, so every outbox row needs filtering with a test that
  fails loudly if a name ever appears in it.

That is a lot of machinery to look at numbers you could read on the hub.

**What I recommend instead.** Build the `outbox` table in Phase 2 — append-only, a few
columns, nearly free, and it keeps the door open. Write no sync and no dashboard.
Revisit after the pilot, when the owner knows whether they actually want it. If the
answer is yes, Phase 5 is then a small job against a table that has been accumulating
correct data for months.

This is the one place I would push back. Everything else in the brief's architecture I
think is right, and some of it is better than what I would have proposed unprompted —
in particular putting the hub in the shop rather than treating the cloud as the
system of record.

### Three places I would keep it simpler than the words imply

**Use Server-Sent Events, not WebSockets or a sync framework.** Devices are one hop
from the hub on the shop's own LAN. The traffic is overwhelmingly hub → device. SSE
gives automatic reconnection and `Last-Event-ID` replay in the browser with no library,
which is *exactly* required test 10 — disconnect the barista for two minutes, catch up
with nothing missing and nothing repeated. Commands go the other way as ordinary
idempotent `POST`s. No bidirectional sync engine, no CRDT, no offline-first database on
the tablet.

**One process, not services.** The hub is a single Node process: HTTP, SSE, SQLite in
WAL mode, and the fiscal adapter. A coffee shop's peak is a few orders a minute.

**No client state framework beyond what the screens need.** The hub is the source of
truth; devices hold the current order plus a small durable outbox of unsent commands
(rule 11, test 6). Resist anything larger.

---

## 3. The shape

```
┌──────────────────────── shop LAN, no internet needed ────────────────────────┐
│                                                                              │
│  Counter tablet            Barista phone/tablet          (either can do all) │
│  ─────────────             ────────────────────                              │
│  PWA, bundled fonts        PWA, bundled fonts                                │
│  local command outbox      local command outbox                              │
│         │  POST /commands (idempotent, client-generated id)                  │
│         │  GET  /events  (SSE, Last-Event-ID replay)                         │
│         ▼                                                                    │
│  ┌──────────────────────────────────────────────────────────┐                │
│  │  HUB  —  one Node process on the shop mini PC            │                │
│  │                                                          │                │
│  │   HTTP + SSE   ·   roles & pairing   ·   order numbers   │                │
│  │   SQLite (WAL) — the system of record                    │                │
│  │   FiscalDevice interface                                 │                │
│  │        ├── DxPrintAdapter  ──► localhost HTTP ──► driver ──► ECR          │
│  │        └── SimulatorAdapter (jams, timeouts, lost replies, refusals)      │
│  │   outbox table (written from Phase 2, not drained yet)   │                │
│  └──────────────────────────────────────────────────────────┘                │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
            ╎ later, and only if the pilot says it is wanted
            ╎ one-way, filtered, never customer names
            ▼
      Owner dashboard (deferred out of the first release — see §2)
```

**Stack.** TypeScript throughout, one repository, npm workspaces.
Hub: Node + Fastify + `better-sqlite3`. Screens: Vite + a small component layer,
served by the hub itself so nothing on a selling screen reaches the internet
(rule 21). Tests: Vitest for logic, Playwright for the browser pass.

No dependency enters without a reason tied to a rule or a phase.

---

## 4. The four operational questions the brief asked me to address

### 4.1 Secure access from tablets on the local network

The constraint that decides this: **the shop must be able to sell with no internet**,
so the certificate story cannot depend on reaching anything at sale time, or at
renewal time either, if renewal failure could ever block a sale.

**Recommendation: a long-lived private CA, installed on each tablet during pairing.**
The hub generates its own CA once at install, issues itself a leaf certificate for a
stable name and LAN IP, and the pairing flow (rule 15) installs the CA on the device as
one of its steps. Ten-year CA, leaf renewed automatically by the hub. No internet, ever,
in either path.

The alternative — a real public certificate for something like `pos.shopname.ro`
resolving to a private address, via Let's Encrypt DNS-01 — is tempting because it needs
no device trust store changes. I am recommending against it as the primary: it makes a
selling-path dependency out of a renewal that happens over the street, and a certificate
that expires on a Monday morning is a very bad failure. Worth revisiting if tablet MDM
makes CA installation painful.

**Non-negotiable either way:** an expired or untrusted certificate must never be the
reason a sale cannot be taken. The pilot plan must include what staff do if the browser
shows a warning.

### 4.2 Starting automatically after a power cut

Four layers, because any one of them alone leaves a hole:

1. **BIOS: "Restore on AC power loss" set to Power On.** Without this the mini PC simply
   stays off and nothing else matters.
2. **The hub runs as a Windows Service**, automatic start, with failure recovery set to
   restart. Not a user-session scheduled task — nobody is logged in at 06:00.
3. **A UPS** sized for a clean shutdown, with the fiscal device on it too. This is as
   much about not corrupting the fiscal device mid-receipt as about the PC.
4. **The tablets** run the PWA pinned in kiosk/guided-access mode so that powering on
   lands on the counter screen with no navigation.

And then rule 8: after a restart, unfinished sales come back on screen at the correct
step. That is a property of the data model, not of the startup script, and it is
specified in [`02-fiscal-receipt-states.md`](02-fiscal-receipt-states.md).

### 4.3 Backups

SQLite in WAL mode **must never be backed up by copying the `.db` file** — that is the
classic way to get a backup that restores to a corrupt or stale database.

- `VACUUM INTO` a timestamped file. This is atomic and safe against a live database.
- **After every Z-report**, which is the moment the day's money becomes final, and
  **nightly** as a floor.
- Keep 30 days on the SSD, mirrored to a USB stick that lives in the shop.
- **Restore is tested, not assumed.** Required test 13 — restore last night's backup on
  a clean machine and check the totals match — runs in CI against a real backup file,
  and is rehearsed by hand before the pilot.

Encrypted offsite copies are a sensible later addition. They are not in the first
release, and if they are added, rule 16 applies: no customer names.

### 4.4 Updates that never interrupt a sale

The rule is simple to state: **the hub never restarts itself while anything is in
flight.**

Define a *safe point*: no order open on any device, no payment captured without a
resolved fiscal receipt, no barista ticket mid-transition, no unsent command in any
device outbox. The hub can compute this exactly, because it is the system of record.

- A new version is installed side by side. It does not take over.
- The service swaps at the next safe point, or when the owner presses "update now",
  which **waits** for a safe point rather than forcing one. The natural moment is right
  after the Z-report.
- Anything in `fiscal_unknown` or `fiscal_needs_human` **blocks the update outright**.
  Never restart a process that is holding the only in-memory knowledge of an unresolved
  receipt — though note that by design it should not be holding any, because rule 6
  requires it to be on disk first.
- The device PWA pins its version for the life of a session. A new version shows a
  "reload when you have a moment" banner; it never swaps mid-order.

Rollback is the same mechanism in reverse, and the previous version stays on disk.

---

## 5. How the rules map onto the design

Each rule and the thing that enforces it. This table is also the specification for the
test plan.

| # | Rule | Enforced by |
|---|---|---|
| 1 | Money in whole bani, never float; accept `14,50` | `Bani` branded integer type; a lint rule banning float arithmetic on money; parser accepting both separators |
| 2 | VAT rates are dated settings; every product needs a group | `vat_group` / `vat_rate(start_date)` tables; `NOT NULL` group on product; sale blocked without one |
| 3 | Order lines carry their own copy | `order_line.snapshot_json` written at add time; nothing in pricing reads the live menu |
| 4 | Sales never edited or deleted | No `UPDATE`/`DELETE` grants on finished sales; corrections are new rows linking back, with staff and reason |
| 5 | Only the fiscal device issues the receipt | `FiscalDevice` is the only path; our own ticket print is labelled a drinks ticket and never a receipt |
| 6 | Save payment and sale ID before contacting the device | Transaction boundary: `payment_captured` committed before the adapter is called. Ever |
| 7 | Receipt states; resolve unknown before retry; ask a person | The state machine in `02-fiscal-receipt-states.md`, built on `GET /receipts/status` |
| 8 | Unfinished sales return at the correct step after a crash | State lives in SQLite, not memory; devices rehydrate from the hub on connect |
| 9 | Every change carries a unique ID; sending twice is harmless | `command_log` keyed by client-generated command id; replay returns the first result |
| 10 | The hub assigns order numbers | A single sequence in SQLite, allocated inside the sale transaction |
| 11 | Failed barista sends retry; the counter shows the failure | Device outbox + hub-side ticket state; a persistent banner, not a toast |
| 12 | Undo reverses only its own action | Undo entries carry the id of the action they reverse and refuse if later actions touched the same line |
| 13 | Sold out / removed cannot be added, including via Repeat | Availability checked **on the hub** at add time and at repeat time |
| 14 | Hashed PINs, lockout, owner-only actions, enforced hub-side | Argon2id; attempt counter with backoff; role checked in the route handler, never only in the UI |
| 15 | Devices paired before use | Pairing token issued once by an owner; device certificate + token on every request |
| 16 | Customer names optional, deleted end of day, never cloud, never logs | Column nulled at Z-report; redaction in the logger; outbox filter with a test that fails if a name appears |
| 17 | Audit log for price changes, voids, refunds, failed receipts | Append-only `audit_log` written in the same transaction as the change |
| 18 | Secrets out of the repository | `.env` ignored; `.env.example` committed; secrets generated at install |
| 19 | 48 px targets, WCAG 2.2 AA, keyboard, visible focus, never colour alone | Design tokens with a 48 px minimum; axe in CI; manual keyboard pass |
| 20 | All text from language files; Romanian checked at every size | `ro` and `en` catalogues; no literal user-facing strings; diacritic rendering checked in the Playwright pass |
| 21 | Fonts and images bundled; nothing external on a selling screen | Gabarito self-hosted; a CI check that fails on any external URL in a selling-screen bundle |

Rule 21 is already broken by the prototype, at line 5 — it loads Gabarito from Google
Fonts. That is carried as a known fix, not a surprise.

---

## 6. What I am deliberately not deciding yet

- Which Datecs model. Needs the distributor and a technician, and needs the Romanian
  certification list, which I will not guess at.
- Whether DxPrint's Romanian build behaves as its public OpenAPI describes. Phase 1
  proves this against a real device or it is not proven at all.
- Anything involving VAT rates or refund procedure. Those belong to the accountant.
  See [`05-open-questions.md`](05-open-questions.md).
