---
name: Coffee Counter
description: A Romanian coffee shop till — cherry red, crema yellow, layered cups, built for speed at the counter.
colors:
  cherry: "#8a0f2e"
  cherry-deep: "#6b0922"
  crema: "#ffc163"
  ink: "#2a0c12"
  ink-inverse: "#ffffff"
  paper: "#ffffff"
  paper-dark: "#1c0d12"
  ink-dark: "#fbeef0"
  mute: "#6d4a51"
  mute-dark: "#cdaab1"
  line: "#dcc9cd"
  line-dark: "#5a3a42"
  warn: "#a3123a"
  warn-dark: "#ff9db1"
  cherry-lift: "#a3173a"
  cherry-deep-lift: "#7d0f28"
  on-cherry: "#ffffff"
  on-cherry-mute: "#f9d5dc"
  on-cherry-line: "#e09eae"
  on-cherry-disabled: "#a94a61"
  crema-hover: "#ffd08a"
  hover-tint: "#0000001a"
  on-cherry-placeholder: "#f0c3cd"
typography:
  display:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "58px"
    fontWeight: 700
    lineHeight: 1
  headline:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "clamp(24px, 3vw, 34px)"
    fontWeight: 700
    lineHeight: 1.05
  title:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "26px"
    fontWeight: 600
    lineHeight: 1.1
  action:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: 1.1
  item:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.1
  body:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.4
  detail:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.3
  nav:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.2
  dialog-title:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.15
  ticket-item:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.2
  change:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "34px"
    fontWeight: 700
    lineHeight: 1
  display-phone:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "42px"
    fontWeight: 700
    lineHeight: 1
  caption:
    fontFamily: "Gabarito, 'Trebuchet MS', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.3
rounded:
  tile: "14px"
  card: "14px"
  control: "12px"
  action: "16px"
  dialog: "20px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  xxl: "26px"
components:
  tile:
    backgroundColor: "{colors.crema}"
    textColor: "{colors.ink}"
    rounded: "{rounded.tile}"
    padding: "12px"
    height: "178px"
  tile-sold-out:
    backgroundColor: "transparent"
    textColor: "{colors.mute}"
    rounded: "{rounded.tile}"
  order-panel:
    backgroundColor: "{colors.cherry}"
    textColor: "{colors.on-cherry}"
    padding: "16px 18px 18px"
  button-pay:
    backgroundColor: "{colors.crema}"
    textColor: "{colors.ink}"
    typography: "{typography.action}"
    rounded: "{rounded.action}"
    padding: "0 18px"
    height: "68px"
  button-pay-disabled:
    backgroundColor: "#a94a61"
    textColor: "{colors.on-cherry}"
  stepper:
    backgroundColor: "{colors.cherry-deep}"
    textColor: "{colors.on-cherry}"
    rounded: "{rounded.pill}"
    size: "48px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "56px"
  chip-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-inverse}"
  ticket:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "14px 16px 16px"
  ticket-advance:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-inverse}"
    rounded: "13px"
    height: "56px"
  ticket-advance-ready:
    backgroundColor: "{colors.crema}"
    textColor: "{colors.ink}"
---

# Coffee Counter

## Overview

**Creative North Star: The Espresso Bar.**

The screen behaves like the bar itself — the machine, the cups, the person behind it.
Cherry red is the bar front; crema yellow is the one thing worth reaching for; the cups
are drawn, not photographed, and they change as the drink changes. It is warm and
slightly formal, the way a good Italian bar is formal: nothing decorative, everything
in its place, built to be worked at speed by someone who has done it a thousand times.

Three adjectives: **warm, decisive, unhurried-looking.** The last one matters most. The
counter is a stopwatch, but the screen must never look frantic — a cluttered, blinking
till makes a barista slower, not faster. Confidence comes from large type, few colours,
and one obvious next action.

**Anti-references.** Not a SaaS dashboard: no cards-within-cards, no sidebars of icons,
no muted greys. Not a consumer food app: no photography, no gradients, no shadows
pretending to be paper. Not a legacy till: no dense grids of tiny coloured buttons.

This system is recorded from the approved prototype at `reference/prototype.html`,
which is binding for screens, flow, wording, the cherry panel, the coloured tiles and
the layered cup drawings. What follows is what that prototype *is*, with the specific
corrections required by the project rules noted inline.

Mode: **Operate.** Ambition shows as precision and restraint. Every pattern here is one
staff already know.

## Colors

**Primary — cherry.** `cherry #8a0f2e` is the running order and the barista board; it is
the colour of "this is the live thing". `cherry-deep #6b0922` is used only *inside* a
cherry field, for steppers and segmented tracks, where a lighter tone would read as
disabled. Nothing cherry is ever a button you press to finish something.

**Accent — crema.** `crema #ffc163` is the single action colour: Pay, Next customer,
Collected, the late-ticket outline.

The rule is **one crema decision per screen**, not one crema element. The counter has
exactly one: Pay. The barista board has a column of Collected buttons, which looks like
a violation and is not — they are the *same* decision repeated per ticket, and making
them quieter than Start making and Mark ready would invert the hierarchy of the board.
What must never happen is two *different* crema actions competing on one screen. (An
earlier draft of this document said "once per screen" flatly, which the board
contradicts on its first render.)

**Neutral.** `ink #2a0c12` is a near-black warmed towards the cherry, never pure black.
`paper #ffffff`, `mute #6d4a51` for secondary text, `line #dcc9cd` for borders.

**On-cherry set.** Text and chrome sitting on the cherry panel: `on-cherry #ffffff`,
`on-cherry-mute #f9d5dc` for secondary text, `on-cherry-line #e09eae` for row dividers
and the customer-name underline, `on-cherry-placeholder #f0c3cd`. These exist because
grey on cherry reads as broken.

The divider was raised from the prototype's `#b1475f` after the audit: at 1.80:1 it
failed WCAG 1.4.11's 3:1 for a non-text element that is doing real separating work in a
list a barista scans under pressure. `#e09eae` gives 4.42:1 on cherry and 3.53:1 on
cherry-lift, so it passes in both themes, and it replaced a second near-identical pink
that was hard-coded on the customer-name underline.

**Verified contrast.** Every pairing in this system was measured, in both themes: body
text 18.1:1, muted 7.6:1, white on cherry 9.6:1, ink on crema 11.3:1, the disabled Pay
state 5.5:1, tile text on the palest and darkest tiles 15.7:1 and 11.8:1, and the dark
palette 7.7–16.7:1. No pairing is below its threshold.

**Warn.** `warn #a3123a` for invalid input and failed steps. Note it is close to cherry
by design: the system does not shout in a different hue, it marks the specific thing.

**Tile colours** are per-product data, not tokens — a pale wash (`#ffcf8a`, `#a9d8ea`,
`#cfe09a`…) carrying `ink` text. They identify a drink at a glance; they never encode
status.

**Theme.** Light and dark are both defined. Per the owner's decision, **the theme is a
shop-wide staff setting, not a per-device automatic switch**: one tablet flipping at
dusk while another stays light is worse than either choice. The prototype's
`light-dark()` values are retained as the two palettes; what changes is that the shop
pins one. Default light.

**Dark mode needs a lighter cherry, and the prototype does not have one.** In the
prototype `--cherry` is a fixed `#8a0f2e` while the page background becomes `#1c0d12`.
Both are very dark, so the order panel stops reading as a distinct surface — the single
strongest piece of structure on the counter screen dissolves. White text on cherry is
still fine; the *boundary* is what fails. Dark mode therefore raises the panel to
`cherry-lift #a3173a` with `cherry-deep-lift #7d0f28` inside it, keeping the same
relationship to its page that light mode has. Verify both palettes at AA before either
ships; a theme that only one of them was checked against is worse than having one.

**Status is never colour alone.** Every state carries a glyph or a word as well — the
prototype already does this correctly (`✓` and `!` on receipt steps, ", late" in the
ticket text beside the crema outline). Preserve it without exception.

## Typography

**Gabarito**, falling back to Trebuchet MS. Bundled locally — rule 21 forbids any
selling screen depending on an outside website, and the prototype's Google Fonts link
is a known defect to fix, not a pattern to copy.

`font-variant-numeric: tabular-nums` globally. Prices and change must not jitter as
digits change, and a barista comparing a screen to a drawer needs columns to line up.

Roles, as observed: **display 58px/700** (the amount due — the largest thing in the
system, and deliberately so), **headline clamp(24–34px)/700**, **title 26px/600**,
**action 24px/700** (Pay), **item 18px/600** (product names, line prices),
**body 16px/1.4**, **detail 15px** (the options line under an order row).

This is not a geometric scale and should not be forced into one. The steps are 15, 16,
18, 24, 26, 34, 58 — ratios between 1.07 and 1.7. On an Operate surface the sizes are
answering the room rather than a ratio: 58px is "readable while handing over change",
18px is "readable at arm's length on a tilted tablet". A clean 1.25 scale would make the
amount due smaller and the product names larger, which is the wrong trade at a counter.

One genuine problem inherited from the prototype: **title 26px/600 and action 24px/700
are close enough to fight.** Where they meet — the till dialog, where "To pay" sits near
the Pay button — the heading and the button read as the same level. Fix by dropping
dialog titles to **22px** where an action is in the same pane, leaving 26px for headings
that stand alone. Weight and colour then carry the difference, not size.

Romanian runs longer than English and uses ă â î ș ț. The order panel and the barista
ticket are the tight spots. Never set a fixed height on anything containing a product
name, and check every breakpoint in both languages.

## Layout

Two columns: menu left, cherry order panel right at `clamp(290px, 34vw, 390px)`.
Below 620px the panel becomes a full-screen overlay with a bottom bar summarising the
order — one device must be able to do the whole job.

Menu grid: `repeat(auto-fill, minmax(132px, 1fr))`, rising to `minmax(168px, 1fr)` above
1000px. Tiles 178px tall, 196px above 1000px, 164px below 620px.

Breakpoints: **620px** (phone, panel overlays), **900px** (header wraps, search takes
its own row), **1000px** (larger tiles and drawings).

Category nav is sticky at the top of the scrolling menu; the order panel scrolls
independently. The Pay button is pinned to the bottom of the panel and is never scrolled
away from.

Spacing rhythm is 4/8/12/16/20/26.

**Touch targets are a minimum of 48px.** The prototype ships 44–46px and every one of
those must grow. Per the owner's decision, the pixels come from the controls and the
menu grid shows slightly fewer tiles per screen as a result — scrolling a little more
is a smaller cost than missing a target with a wet finger.

## Elevation & Depth

**Flat, with tonal layering. There are no drop shadows in this system.**

Depth comes from colour blocks: the cherry panel against white, white tickets on the
cherry board, a pale tile against the page. The only `box-shadow` in the prototype is
`inset 0 0 0 3px` — a hover ring, drawn inward, not a lift.

Emphasis is made by **outline**: the late ticket gets `outline: 5px solid crema`, the
selected picture gets a ring. Dialogs sit on `#2a0c12b8`, a cherry-tinted scrim rather
than neutral black.

Keep it flat. A shadow added here would be the first thing that looks like a template.

## Shapes

Generously rounded, never circular except for true pills.

Tiles and cards **14px**. Controls, chips and inputs **12px**. The primary action
**16px**. Dialogs **20px**. Pills — tabs, category buttons, steppers, segmented
controls — fully rounded.

Be honest about this: 12, 14 and 16 are not three perceptible tiers. The real
distinction in this system is **soft rectangle versus pill**, and that one is strongly
legible — anything fully rounded is a control you tap repeatedly, anything softly
rounded is a surface holding content. The small variations are inherited from the
prototype and kept because changing them buys nothing, not because they are carrying
meaning. Do not invent a fourth value in that range; if something needs to read as a
different kind of thing, make it a pill or change its fill.

Borders are 2px when they carry meaning (an unselected chip, an input). A sold-out tile
is a **2px dashed** border on no fill, which reads as absence rather than as an error.

**The cup drawings are the signature.** An SVG built from stacked layers — espresso,
milk, foam — in a cup silhouette, clipped to the cup path. The milk layer recolours with
the chosen milk; the whole cup scales with the chosen size; iced drinks swap the steam
curl for a straw and add floating cubes. They are never decoration: they tell the
barista what the drink is before they read a word. Carry them over as a component, and
reference each product's drawing **by name** — the prototype matches by tile colour,
which gives two products sharing a colour each other's cup.

## Components

**Tile.** Product colour wash, name bottom-left at 18px/600, price or "from X lei"
beneath, drawing bleeding off the top-right. Sold out: dashed border, no fill, the words
"Sold out" — and it cannot be pressed.

**Order panel.** Customer name as a borderless 24px field with an underline. Rows of
name + options + price with a stepper. A segmented Takeaway / Sit in. Two underlined
text links (Repeat last order, Clear order). The Pay button fills the width at 68px tall
and states the amount: "Pay 36,50 lei".

**Stepper.** A 48px pill in `cherry-deep` with − and +. At quantity 1, − removes the
line and offers undo.

**Chip.** Size, milk, extras. 2px `line` border, 56px tall, name over a small
"+3,00 lei" or "included". Selected inverts to `ink` on `ink-inverse`.

**Options dialog.** Two panes: the product's colour and its cup on the left, choices on
the right. The cup updates live as size and milk change — a 250ms scale, a 200ms fill.

**Receipt steps.** A vertical list of three: payment taken, sent to the fiscal device,
receipt printed. Done is a crema disc with `✓`; failed is an outlined disc with `!`.
Below it, one plain sentence saying what to do next. This screen must never look like an
error dialog.

**Barista ticket.** White card on cherry. Customer name or order number at 22px, a
metadata line, then items at 20px/600 each with a 64px drawing. One full-width advance
button: Start making → Mark ready → Collected, the last in crema. Over five minutes it
gains a crema outline **and** ", late" in its text.

**Toast.** Ink on paper, bottom-left, with an Undo button. Each undo is independent —
the prototype keeps a single slot and silently discards the earlier one.

## Do's and Don'ts

**Do**

- Keep one crema action per screen. Scarcity is what makes it work.
- Say the amount on the button: "Pay 36,50 lei", not "Pay".
- Lead failure messages with the customer's money being safe, then what to do.
- Write plain, calm, imperative sentences. "Tap a drink to start the order."
- Give every state a glyph or a word, not just a colour.
- Keep `tabular-nums` anywhere money appears.
- Test every screen in Romanian at phone and tablet width before calling it done.
- Keep the focus ring: 3px solid, 2px offset, white on cherry fields.
- Preserve `prefers-reduced-motion` — the cup transitions must be removable.

**Don't**

- Don't add a shadow. This system is flat and the discipline is the point.
- Don't use cherry for a confirm button or crema for anything that is not the action.
- Don't put a second primary action on the counter screen.
- Don't load a font, image or script from the internet on a selling screen. Rule 21.
- Don't let a touch target fall below 48px, including icon-only buttons.
- Don't set a fixed height on anything that contains a product name.
- Don't signal "late", "sold out" or "failed" with colour alone.
- Don't photograph the drinks. The drawings are the identity.
- Don't animate anything on the critical path to taking money.
- Don't label anything the system prints a "fiscal receipt" — only the device issues one.
