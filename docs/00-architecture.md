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

**Use Server-Sent Events, with our own cursor — not the browser's.** Devices are one
hop from the hub on the shop's own LAN and the traffic is overwhelmingly hub → device,
so SSE is the right transport. But my first draft leaned on `EventSource`'s built-in
`Last-Event-ID` replay, and **the review showed that does not survive the failure this
system actually has.** Three facts, all correct:

- `Last-Event-ID` lives inside the live `EventSource` object and is sent only on the
  browser's *own* automatic reconnect. **A page reload loses it** — and a reload is the
  normal outcome of a tablet sleeping, being evicted under memory pressure, or being
  power-cycled. Test 10 as I first wrote it would have passed while the real two-minute
  gap silently resumed from "now".
- `EventSource` stops **permanently** on any non-2xx response or wrong content type. A
  hub returning 503 during the §4.4 version swap would leave the barista screen dead
  and silent rather than reconnecting.
- `EventSource` cannot set an `Authorization` header, so rule 15's paired-device token
  cannot travel that way.

Corrected design:

- **The device persists its own cursor** — the last `shop_event.seq` it has applied —
  in `localStorage`, and passes it as `GET /events?since=<seq>&token=<...>`. Replay is
  ours, not the browser's, and it survives a reload, a reboot and a flat battery.
- **One `shop_event` stream for the whole shop**, not a ticket-only stream. A single
  cursor can only replay one sequence, and a reconnecting *counter* needs receipt-state
  and sold-out changes, not just tickets. My first draft sequenced only ticket events,
  which would have left the counter silently stale — the counter half of rule 8.
- **A reconnect with an unknown or too-old cursor triggers a full state resync**, not a
  partial replay.
- The hub never returns a non-2xx on `/events` for a transient condition; during a
  version swap it holds the connection rather than refusing it.

Commands go the other way as ordinary idempotent `POST`s. Still no bidirectional sync
engine, no CRDT, no offline-first database on the tablet.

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

> **This recommendation reversed after the Phase 0 review.** My first draft proposed a
> private CA installed on each tablet during pairing. The review showed that does not
> work, and it was right. Both findings are worth stating because they rule out the
> obvious approach.

**Why a private CA fails here.** No web page can install a trust anchor — on iOS the
user downloads a `.mobileconfig`, installs it in Settings, and then *separately* enables
it under Settings → General → About → Certificate Trust Settings, a second step that is
very easy to miss. On Android the CA is installed from Settings and requires a screen
lock to be configured first. So "the pairing flow installs the CA" was not achievable,
and pairing could not be the self-contained flow rule 15 describes.

**Worse, the fallback did not exist.** My first draft declared that an untrusted
certificate must never stop a sale, with the implied escape being that staff click
through the browser warning. But a page served with a certificate error **is not a
secure context**: service workers will not register, and an installed PWA breaks rather
than warning. The stated non-negotiable was unachievable with the mechanism I had
chosen, which is the worst kind of specification error — a safety claim with nothing
behind it.

**Recommendation: a real public certificate, via DNS-01.** A domain the owner controls,
with a record resolving to the hub's fixed LAN address, and a certificate from Let's
Encrypt issued over DNS-01 — which never requires the hub to be reachable from the
internet, only to reach DNS at renewal time. Tablets trust it with no configuration at
all, and pairing becomes a genuinely self-contained flow.

Handling the renewal dependency, which was my original objection to this approach:

- Certificates last 90 days and renewal starts at 30 days remaining. There is a month
  of slack before anything is at risk.
- The hub alerts the owner on the end-of-day screen from the first failed renewal, and
  escalates daily. A certificate never expires silently.
- If renewal has genuinely failed for 30 days, the hub falls back to serving plain HTTP
  on the LAN rather than serving a broken certificate — selling continues, the owner
  gets a prominent warning, and the failure is loud rather than fatal.

That fallback is the honest answer to "never block a sale", and it only works because
the design does not depend on service workers (see §4.2).

This requires the owner to have a domain and DNS control — added to the open questions.
If they have neither, the fallback position is plain HTTP on an isolated LAN with no
service worker, which is secure in the sense that matters here but does not satisfy the
brief's HTTPS requirement, and the owner would need to accept that explicitly.

### 4.2 Starting automatically after a power cut

Five layers, because any one alone leaves a hole. Layer 5 is a review fix.

1. **BIOS: "Restore on AC power loss" set to Power On.** Without this the mini PC simply
   stays off and nothing else matters.
2. **The hub runs as a Windows Service**, automatic start, with failure recovery set to
   restart. Not a user-session scheduled task — nobody is logged in at 06:00.
3. **A UPS** sized for a clean shutdown, with the fiscal device on it too. This is as
   much about not corrupting the fiscal device mid-receipt as about the PC.
4. **The tablets** open the counter screen on boot.
5. **The fiscal driver must come up too, and must be verified before trading.**

Layer 5 is the one my first draft missed entirely, and it is the most dangerous
omission in it. DxPrint is a separate Windows product. If it is a tray application
rather than a service it needs a logged-in session, and a hub running as a service in
Session 0 cannot launch or interact with it. The failure mode is precisely wrong:
**the hub comes up healthy, accepts orders, and captures payments — rule 6 commits the
payment before contacting the device — and only then discovers no receipt can be
issued.**

So:

- The driver's startup mode is a question for the distributor before purchase, now in
  the open questions. If it cannot run headless as a service, the hub cannot run as a
  service either and both must start in an auto-logon session instead.
- **The hub runs a fiscal readiness check at startup and refuses to accept the first
  sale of the day until it passes.** A shop that cannot issue receipts should discover
  that at 06:05 with no customer present, not at 07:30 holding someone's money.

On the tablets, note that **kiosk mode does not survive a reboot**: iOS Guided Access is
cleared by a restart and Android screen pinning is cleared by a reboot. After exactly
the power cut this section exists to handle, every tablet boots to a lock screen and
must be unlocked by hand. The mechanisms that do survive — iOS Supervised with Single
App Mode, Android device-owner lock task — need MDM or provisioning that is not in
scope for one shop. **The honest position: opening the tablets is a manual step in the
morning routine, and it belongs in the staff guide rather than being pretended away.**

Rule 8 — unfinished sales come back on screen at the correct step — is a property of the
data model, not the startup script, and is specified in
[`02-fiscal-receipt-states.md`](02-fiscal-receipt-states.md) §5.

### 4.3 Backups

SQLite in WAL mode **must never be backed up by copying the `.db` file** — that is the
classic way to get a backup that restores to a corrupt or stale database.

- `VACUUM INTO` a timestamped file. This is atomic and safe against a live database,
  and because it rebuilds the file, freed pages holding deleted customer names do not
  survive into the backup either.
- **Every 15 minutes during trading hours**, plus after every Z-report, plus nightly.

  The 15-minute cadence is a review fix. My first draft backed up nightly and after the
  Z-report only, which means **an SSD failure at 11:00 loses the entire morning** —
  orders, payments and receipt records — while the fiscal device has already issued
  those receipts legally. Restoring yesterday does not reconstruct today for the
  accountant, and the restored database's receipt-number baseline would be a day
  behind the device, undermining the `number_before` evidence the recovery algorithm
  depends on. A 15-minute `VACUUM INTO` of a database this small is cheap.
- Keep 30 days on the SSD, mirrored to a USB stick that lives in the shop.
- **Restore is tested, not assumed.** Required test 13 — restore last night's backup on
  a clean machine and check the totals match — runs in CI against a real backup file,
  and is rehearsed by hand before the pilot.

Encrypted offsite copies are a sensible later addition. They are not in the first
release, and if they are added, rule 16 applies: no customer names.

### 4.4 Updates that never interrupt a sale

The rule is simple to state: **the hub never restarts itself while anything is in
flight.**

Define a *safe point*. My first draft defined it as four conditions and claimed "the
hub can compute this exactly, because it is the system of record". **The review showed
that claim is false** on two of the four: an *unsent* command is by definition one the
hub has never seen, held by a device that is typically offline — unobservable. And "no
order open on any device" means one abandoned order on a tablet blocks every update
indefinitely.

Corrected definition — only conditions the hub can actually observe:

- No `fiscal_receipt` in `pending`, `sent`, `unknown` or `needs_human`. **Hard block,
  no override.**
- No HTTP request in flight.
- No device has acknowledged a command within the last few seconds.
- No `shop_event` written in the last few seconds.

And for the two unobservable ones, honest handling rather than a false claim:

- **Unsent device commands:** the hub cannot see them, so it does not pretend to. On
  reconnect after a restart, the device replays its outbox and idempotency (rule 9)
  makes that harmless. This is the case the `command_log` exists for.
- **Open orders:** a draft order survives a restart in the database (rule 8) and is
  restored, so it does not need to block an update. It is a reason to prefer updating
  after the Z-report, not a hard condition.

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
| 4 | Sales never edited or deleted | **SQLite `BEFORE UPDATE/DELETE` triggers that `RAISE(ABORT)`** — see data model §11. My first draft said "no `UPDATE`/`DELETE` grants", which SQLite does not have at all. Corrections are new rows linking back, with staff and reason |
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
