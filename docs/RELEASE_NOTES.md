# Rich Integrity — Release Notes

Current build tag: `round26` (shown on Title and Halted;
`scripts/live-tag-check.mjs` walks the live chunks and asserts it).

## round26 (six-games loop round 26, victory / QTE / hidden / announcer)

- Victory hidden hold: focus (the announcement), the 6s
  auto-dismiss and manual dismiss now hold in a hidden tab /
  behind Save-Load, like talk/toast/QTE already did; the fanfare
  plays from the card once it can be heard, instead of dropping
  into a hidden tab and returning silent.
- QTE announcer: the assertive alert no longer mounts hidden /
  context-lost / behind Save-Load (it spoke to nobody and never
  repeated); it remounts and re-announces on return, chain and
  field prompts alike. Answer buttons disable behind Save-Load
  with a spoken reason; answerQte itself refuses hidden/Save.
- QTE window start re-fires when Save/Load closes or the tab
  returns (deps were missing): a prompt mounting behind Save
  previously never started its window — chain failed unseen via
  the ~15s fallback, field QTE hung forever.
- Tag round26. Suite tests/ri/ri-jan01-twentysixth.test.mjs.

## round25 (six-games loop round 25, hidden cue / phase / reasons)

- Hidden-tab cues held: damage-float expiry, QTE window start +
  expiry + fallback + ears-only pitch, battle kickoff and the
  explore hint now hold while the tab is hidden (toast already
  did); the QTE pitch and talk-line focus fire on return instead
  of being consumed unseen. Audio cues scheduled into the
  hidden-suspended context no longer queue up and burst out
  together on return — they drop, and the grass wolf howl holds.
- Toast announcement: a toast landing hidden/context-lost now
  speaks when the tab/context returns (keyed announcer), instead
  of announcing to nobody and never repeating.
- Phase-truthful wording: context banner names Retry (gameover)
  / Again (success) / Starting (title) as held; assets banner
  names the held entry per phase; Save/Load no longer promises
  "Saving still works" on the title's load-only screen; every
  battle phase says whose turn it is (enemy/choose/spell/QTE).
- Disabled reasons: Start / Full / Continue / Recenter held by
  the open Start confirm now point at its reason text.
- Reduced-motion game-over joke no longer finishes (and focuses
  Retry) inside a hidden tab.
- Tag round25. Suite tests/ri/ri-dec31-twentyfifth.test.mjs.

## round24 (six-games loop round 24, polish + notes)

- Affordance disabled reasons completed: explore Menu/Use/Fire and
  Antidote are disabled with spoken reasons while graphics recover;
  Dose/Antidote (battle, explore, Halted) disable at zero with a
  "none left" label; title settings toggles name the open Start
  confirm as their hold reason.
- Empty-slot Load reason: Load autosave / Load slot now say
  "empty — nothing to load" (label + describedby) instead of a
  silent grey button when the slot/autosave is empty.
- Region talk + forest intro no longer eaten: a battle, talk,
  Halt, Save/Load or context loss inside their window defers them
  until explore (terminal/title phases still drop them), and they
  ride uiLater so pausing cannot cancel the defer timer itself.
- Toast expiry: identical repeat toasts re-arm via a sequence
  number; expiry also holds in a hidden tab (already held behind
  Halted/Save-Load/context banner).
- Banner crowding/wording: shorter context-loss copy, banner stack
  height-capped and scrollable on short screens.
- Focus fallback: landmark rescue falls back to the first live
  visible non-inert button; talk-close restore checks the previous
  control is still usable before focusing it.
- Unchanged: save parser one-time IDs (potion farm fix), QTE cue
  hold, victory/talk focus holds, floats/toast deferral, decoder
  vendoring + uncompressed fallback, context-loss gates.
- Suite: tests/ri/ri-dec31-twentyfourth.test.mjs.

## round23

QTE cue held until answerable (once per prompt), victory/talk
focus + dismiss held blind and re-announced on restore,
floats/toast defer behind banner/Save-Load/Halted, Reload
last-save warning. See git history for earlier rounds.
