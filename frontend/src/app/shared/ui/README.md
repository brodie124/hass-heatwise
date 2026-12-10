# Shared UI kit: usage notes for screen packages

Import from `shared/ui` (`import { … } from '../../../shared/ui'`). Strings come from `core/strings/en/kit.ts`.
Wave-2 packages must not edit the kit, `styles/` or `core/state/`; everything below already exists.

## 0. Redesign design system (v1.1, "Simple (iOS-style)")

Source of truth: `docs/design/redesign/` (README rules, `tokens.json`, `screens/*.html`). Build screens **only from tokens and
kit components**; never hard-code a hex value. `DesignSystem.html` is the visual reference, `redesign-kit.spec.ts` and
`core/theme/design-tokens.spec.ts` are the living checks.

### Tokens (`styles/_tokens.less`)

Dark is the default; light (`data-theme="light"`, or a light system preference unless the user pinned dark) swaps **colour
values only**. Same names in both themes.

| Group | Custom properties |
| --- | --- |
| Background | `--hw-bg` (canvas), `--hw-surface`, `--hw-sheet`, `--hw-raised`, `--hw-selected`, `--hw-inverse`, `--hw-heating`, `--hw-manual-bg`, `--hw-chip-neutral`, `--hw-scrim`, `--hw-scrim-light` |
| Separator | `--hw-sep-surface`, `--hw-sep-raised`, `--hw-sep-heating` |
| Text | `--hw-text-primary`, `-secondary`, `-tertiary`, `-caption`, `-disabled`, `--hw-on-inverse` |
| Accent | `--hw-action` (tappable text, switch on), `--hw-heating-text`, `--hw-manual` (amber, on `--hw-manual-bg`), `--hw-destructive`, `--hw-humidity`, `--hw-pending-dot` |
| Control | `--hw-switch-off`, `--hw-switch-on`, `--hw-switch-knob` |
| Temperature bands | `--hw-band-frost` (<=12), `--hw-band-eco` (12.5-18), `--hw-band-comfort` (18.5-21.5), `--hw-band-warm` (>=22); same in both themes, schedule periods only |
| Type | `font: var(--hw-type-large-title \| display \| display-card \| headline \| body \| callout \| callout-strong \| footnote \| section-header \| chip \| axis)`. Add `letter-spacing: var(--hw-ls-large-title)` (-0.02em), `var(--hw-ls-display)` (-0.03em; display and display-card) and for section headers `var(--hw-ls-section-header)` + `text-transform: uppercase`. Classes `.hw-t-<style>` do all of that. Tabular numerals are on `body` already. |
| Spacing | `--hw-inset-screen` 16, `--hw-inset-title` 20, `--hw-inset-section` 32, `--hw-row-pad-x` 16, `--hw-gap-cards` 12, `--hw-gap-sections` 20, `--hw-gap-large` 24, `--hw-gap-inline` 8, plus the 4 px grid `--hw-space-1..7` |
| Sizes | `--hw-tap` 44 (minimum target), `--hw-size-nav-bar` 44, `--hw-size-row` 50, `-row-sheet` 52, `-row-two-line` 56, `-segmented` 36, `-chip` 26, `-round-button` 56, `-day-chip` 48, `-bar-24h` 40, `-dial` 270 |
| Radius | `--hw-radius-md`/`-list` 12 (lists, buttons), `--hw-radius-lg` 16 (cards, sheet top), `--hw-radius-menu` 14 (menus, alerts, toasts), `--hw-radius-segmented` 10, `--hw-radius-xs` 8 (thumb), `--hw-radius-pill` |
| Elevation | `--hw-elev-menu`, `--hw-elev-knob`. Everything else is flat. |

**Contrast rule:** `--hw-text-caption` only on canvas, sheet or surface; on raised, heating or manual surfaces use
`--hw-text-tertiary`. Light values the design file lacks: `--hw-chip-neutral` `#ECE7DF`, `--hw-pending-dot` `#B04A2A`.

Legacy names (`--hw-surface-2`, `--hw-text`, `--hw-text-muted`, `--hw-border`, `--hw-border-soft`, `--hw-heat`, `--hw-cool`,
`--hw-comfort`, `--hw-off`, `--hw-alert`, `--hw-stale`, `--hw-*-soft`, `--hw-tint-*`, `--hw-font-size-*`) still exist and map to
the new palette, so unredesigned screens keep working. **Do not use them in new code.**

### Components added or restyled

All are standalone, exported from `shared/ui`, strings in `core/strings/en/kit.ts`. Real buttons/links/switches, targets >= 44 px.

- **`hw-nav-bar`**: `[backLabel]` (previous screen title), `[backTo]` (route, makes a real link; without it a button emitting
  `(back)`), `[title]`, `[actionLabel]` + `[actionDisabled]` + `(action)` (Save: action colour when enabled, disabled colour and
  `disabled` otherwise). Projected content sits left of the action (Undo icon button: `<hw-icon-button tone="action" icon="undo" label="Undo" />`).
- **`hw-large-title`**: `[title]` (the h1), `[settingsTo]` (gear link; name "Settings"), `[alert]` (red dot, name "Settings, 1 alert").
- **`hw-segmented-control`**: new `[variant]="'primary' | 'secondary'"` (primary: selected thumb inverse; secondary: selected
  thumb `--hw-selected`), `[caption]` (13 pt line under it), `[captionAction]` + `(captionActionClick)` ("Use automatic"), and
  `SegmentOption.detail` ("Mon-Fri", lighter text). Check icons were dropped; the fill and `aria-checked` show the selection.
- **`hw-list-group`**: `[header]` (section header, inset 32), `[footer]` (13 pt caption), `[raised]` (inside a sheet). Wrap rows in it.
- **`hw-list-row`**: new `[kind]="'navigation' | 'menu' | 'action' | 'destructive'"` (menu = up/down chevron; action = coral
  label; destructive = own group at the bottom), `[leadingDot]` (CSS colour, e.g. `var(--hw-band-comfort)`), `[secondary]`
  gives the 56 px two-line row, `[value]` right-aligned tertiary. Use `routerLink` for navigation, `[interactive]="true"` + `(click)` for buttons.
- **`hw-toggle`**: now the iOS switch (51x31). `role="switch"`, the whole row is the button. New `[row]="true"` draws it as a list
  row inside `hw-list-group`. `[showState]` now defaults to **false** (no "On/Off" word); pass `[showState]="true"` to keep it.
- **`hw-chip`**: 26 px pill. `tone="manual"` = amber Manual/Boost chip (`icon="hand"`), default neutral = presence chip
  (`icon="house"`), `tone="heat"` = warm. Other tones keep the legacy soft tint.
- **`hw-pending-dot`**: pulsing 8 px dot (static under reduced motion). Pair it with text ("Setting to 21.0°").
- **`hw-icon-button`**: new `[variant]="'plain' | 'surface' | 'raised'"`, `[size]="'md' | 'lg'"` (lg = 56 px round, `raised` in
  sheets), `[tone]="'default' | 'action' | 'muted'"`. `label` is still required.
- **`hw-button`**: restyled (radius 12, 17/600, 50 px). `variant="secondary"` + `[fullWidth]="true"` is the Boost button;
  `[heating]="true"` makes it the warm active state. `variant="text"` is action-coloured text, `primary` the coral call to action.
- **`hw-humidity`**: `[value]="48"`; droplet + "48%", name "48 percent humidity".
- **`hw-day-chip`**: `letter`, `day` (full name), `[selected]`, `[today]`; a button with `aria-pressed`; use `(click)`.
- **Bottom sheet**: `BottomSheetService.open(Component, config)` as before; the panel now has the grabber, `--hw-sheet` background, top
  radius 16. `hw-sheet-header` gains `[done]="true"` (centred title, **Done** on the end, optional `cancelLabel` on the start,
  `(closeRequested)` / `(cancelRequested)`); without `done` it is still the old title + close icon. Tapping the scrim closes.
- **`ActionSheetService.chooseAsync({ title, items: [{ value, label, detail? }], current?, cancelLabel? })`**: resolves
  `{ value }` (so `null` is a valid choice) or `undefined` on Cancel/scrim/Escape/Back. The current item gets a coral check and `aria-checked`.
- **`hw-popover-menu`**: `[origin]` (anchor element), `[items]` (`{ value, label, detail? }`), `[current]`, `[label]`,
  `[(open)]`, `(chosen)`. 270 wide, over the light scrim; Arrow keys move, Escape/scrim close.
- **Alert**: `DialogService.confirmAsync({ title, message, confirmLabel, cancelLabel, destructive })`, now laid out as the design's
  alert: 270 wide, Cancel on the left (action colour), confirm on the right (destructive colour at 600 when `destructive`).
- **Toast**: `ToastService.show({ message, action: { label: 'Undo', handler }, durationMs })` (5000 default; the Home "Heating off"
  toast uses 8000). Raised, radius 14, message left and the action right; a toast without an action keeps a dismiss button.
- **Icons** (`hw-icon [name]`): added `chevron-left`, `chevron-up-down`, `clock`, `undo`, `house`, `droplet`, `alert-circle`; redrawn to the
  design: `settings` (gear), `hand`, `flame` (**filled**), `drop`, `warning`, `copy`, `chevron-up-double`. Size with `--hw-icon-size`.

## 1. Tile tint and tone (design decision "B Tint", IR-23)

`<hw-tile [tone]="tone">` tints the **whole card** with the state colour at 13 % over the surface. There is no border
accent. Tones: `heat | cool | comfort | off | manual | alert | stale`; `neutral` = no tint.

- Tokens (light and dark): `--hw-tint-<tone>` (the tint), `--hw-<tone>` (solid colour).
- Inside a tile, **`--hw-tone`** is the solid state colour of the tile's tone (text colour for neutral). Colour the
  temperature numeral and the status glyph with `color: var(--hw-tone)`. Body text stays `--hw-text`.
- Colour is never the only signal: keep the glyph or text for the state.
- Contrast is verified by `tint-contrast.spec.ts` (worst case: text 5.77:1, numeral on its own tint 4.56:1 in light;
  6.11:1 and 5.02:1 in dark). If you need another tint use the existing tokens; do not hard-code colours.

## 2. `hw-temperature-readout` (design decision: target inline, smaller and bold)

```html
<hw-temperature-readout
  [current]="room.current_temperature"
  [target]="room.effective_target"   <!-- number | 'off' | null -->
  [unit]="unit"                       <!-- the server's '°C' | '°F' (IR-15) -->
  [stale]="stale"
/>
```

Renders `21.4° 24°` on one baseline: current large (`--hw-readout-current-size`, default `--hw-font-size-numeral`),
target smaller and bold (`--hw-readout-target-size`, default `--hw-font-size-lg`); wraps instead of overflowing.
`Off` target shows "Off"; no target (null/undefined) shows only the current temperature; unknown current shows "—".
One accessible name for the pair: "Current 21.4°C, target 24°C" (the visible text is `aria-hidden`).
Inside `hw-tile` the numeral takes `--hw-tone` automatically; standalone pass `[tone]`. If the tile has its own
`ariaLabel` that name wins (IR-21). The dial can use it with `--hw-readout-current-size: var(--hw-font-size-dial)`.

## 3. Pending state (IR-06 optimistic UI, IR-23, IR-24)

**State layer** (`core/state`)

| API | Meaning |
| --- | --- |
| `RoomCommandService.submit(roomId, { optimistic, pendingTone, send, onRollback })` | new optional `pendingTone: Tone`: the state the command is heading to (e.g. `'heat'` for a higher target, `'off'` for Off). |
| `RoomCommandService.pendingTone(roomId): Tone \| null` | `null` when idle; the newest submitted tone while in flight (`'neutral'` if none was given). Cleared on confirm, rollback and the 10 s timeout together with `optimisticValue`. |
| `ModeCommandService.submit(mode, { send, pendingTone?, onRollback? })` | global Home/Off command: one at a time (a second call resolves at once with `superseded`), 10 s timeout, applies the server `global_state` to the store on success, calls `onRollback(error)` on failure/timeout. |
| `ModeCommandService.pendingMode()` / `pendingTone()` / `isSending()` | signals. Show `pendingMode() ?? store.global()?.mode` in the control; replaces the home page's local `_pendingMode`. `pendingTone` defaults come from `MODE_PENDING_TONES` (`home` -> `comfort`, `off` -> `off`). |

Example for the mode control: `send: () => this._api.setModeAsync(mode)`; read the result's `ok` for the toast, no
`applyGlobalState` call needed any more.

**Kit** (`hwPending`, works on any element, not only `hw-tile`)

```html
<hw-tile [tone]="tone" [pending]="commands.pendingTone(room.room_id)">…</hw-tile>
<div class="dial" [hwPending]="commands.pendingTone(room.room_id)">…</div>
<hw-segmented-control [hwPending]="mode.pendingTone()" …/>
```

Value: a `Tone`, `true`/bare attribute (neutral), or `null`/`false` (idle). While active the element gets class
`hw-pending`, `data-pending-tone`, `aria-busy="true"` and a "Sending…" label (visually hidden normally). It shows a
pulsating, dulled version of the target tone (tint and accent). **Reduced motion (IR-24):** no animation; a static
dulled style, a dashed outline in the dulled colour and the visible "Sending…" label.
For your own styles on a pending element: `--hw-pending-color` (dulled state colour, use it for arcs/numerals),
`--hw-pending-tint` (pulsing background colour), `--hw-pending-mix`, and `--hw-pending-fill` (set it to `transparent`
on a host whose inner element carries the tint, as `hw-tile` does). `hw-tile` with `[pending]` swaps its tint and
`--hw-tone` itself; its inner card also carries `aria-busy`.

## 4. Field + action row (issue 5)

```html
<hw-field-action-row>
  <hw-select label="Split at" [hint]="s.splitHint" [options]="options" … />   <!-- hw-select / hw-text-field ARE fields -->
  <hw-button hwFieldAction variant="secondary" (click)="split()">Split</hw-button>
</hw-field-action-row>
```

The field is an `hw-form-field`, an `hw-select` or an `hw-text-field` (the last two already contain a form field and have
no wrapper of their own: do not put an `hw-form-field` around them, that renders two labels). It becomes a subgrid of the
row, so the action's box sits on the **same line as the control box** whatever the label wraps to and whether a hint or
error shows below. `hw-select` and `hw-text-field` read `--hw-field-host-display` (the row sets it to `contents`), so
nothing else is needed. Below 24rem of row width (360 px phones, 200 % text) the action drops under the field at full
width. Do not add offsets or `align-items: flex-end`.
`hw-form-field` now has three rows (label, `.control`, `.foot` with hint and error); standalone use is unchanged.

## 5. Sheet / dialog action bar

```html
<hw-sheet-action-bar>
  <hw-button hwActionStart variant="text">Delete</hw-button>   <!-- optional, pinned to the start -->
  <hw-button variant="secondary">Cancel</hw-button>
  <hw-button>Save</hw-button>                                    <!-- primary last -->
</hw-sheet-action-bar>
```

Buttons share one minimum width (7rem) and gap, wrap if needed, and below 26rem stack full width with the primary on
top. It brings its own top margin (1.5rem); do not wrap it in a `.footer` of your own.
`hw-button` reads `--hw-button-width`, `--hw-button-min-width` and `--hw-button-display` from its container, so other
layouts can make buttons equal or full width the same way.

## 6. Mobile layout primitives (issue 1, IR-25)

Global classes from `styles/_layout.less`:

- `.hw-page`: centred body, `--hw-content-max`, side padding `--hw-gutter` (16 px on phones, 24 px from 48rem).
- `.hw-stack`: vertical rhythm, gap `--hw-stack-gap` (default 16 px). `.hw-cluster`: wrapping row, gap `--hw-cluster-gap`.
- `.hw-user-text`: user-provided names wrap at any character. Names must wrap, never truncate.
- `.hw-scroll-x`: the only sanctioned sideways scroll (wide table, weekly grid).
- `.hw-bleed`: full-bleed child of `.hw-page`.
- Spacing is the 4 px grid `--hw-space-1..7`. There is deliberately **no** global `overflow-x: hidden`: overflow bugs
  stay visible. Give flex and grid children `min-width: 0` and long text `overflow-wrap: anywhere` instead.
- Kit components already fixed for 360 px / 200 % text: banner, segmented control, page header, list row, chip,
  stepper, form field, select, text field, sheet padding (safe-area bottom).
