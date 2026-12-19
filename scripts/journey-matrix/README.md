# Replay historical scroll claims

Run this development check from the repository root. It needs Node 20 or later,
Git, tar, and the Chromium and FFmpeg builds for the locked Playwright version.
The command uses the two commits from [PR #82](https://github.com/14tinchov/antislop-web/pull/82).
If either commit is missing, fetch the PR first:

```sh
git fetch origin refs/pull/82/head
```

```sh
npm ci
npx --no-install playwright install chromium
node scripts/journey-matrix/run.mjs
```

The runner packs each commit and installs each archive offline from the npm cache.
It uses synthetic pages at 600 × 400. Each row gets a fresh browser context.
The runner prints the private directory for `matrix.json` and each row's evidence.
Keep those files local.

## Read the results

The same expectation applies to desktop wheel, mobile touch, and desktop
narrative wheel. `document` and `main` require the intended surface to reach
its end with continuous evidence and a visible terminal landmark. `partial`
requires the recorder to decline completion and the checkpoint to fail reuse.
Offsets are `[position, maximum]` in CSS pixels.

`reused` reports whether the installed package restored a checkpoint with the
recorded trace. The test supplies a stable synthetic opening. For narrative
video it also supplies a valid companion scroll and motion status. This isolates
the narrative decision. It does not qualify a full CLI recording or test
cross-version recovery.

A successful command reproduces historical defects. It does not approve either
package. Compare the [original replay](https://github.com/14tinchov/antislop-web/issues/81#issuecomment-7784482394)
with the new rows. The wrapper must expose false completion in the newer
package. The aligned footer and offset panel must expose the opposite error
in the older package. The runner also rejects a wrong root and a recorder
that always returns partial.

Keep the independent review cases separate. These disclosed examples are
development controls. Replaying history consumes no design revision. Count
each new frozen design decision against the shared five-round limit, including
the blind review.

## Compare selection strategies

For [CAP-11](https://github.com/14tinchov/antislop-web/issues/85), install
the dependencies and Chromium as above. This experiment uses the checkout
and synthetic routes. It does not need the historical packages.

```sh
node scripts/journey-matrix/compare.mjs --pilot
node scripts/journey-matrix/compare.mjs
```

The full run starts with the pilot. For each profile, B must reach the same
end on the short page and transparent wrapper during exploration and recording.
The runner checks denied visits, timeouts, changed openings, duplicate matches and two
independently movable candidates before it runs the other 13 layouts.

All strategies use the same native driver and at most 16 forward inputs for
the recording. Desktop and mobile save PNGs. Narrative records a WebM.
These are experimental journeys, not product CLI or checkpoint tests.

* A accepts a single scrollable region outside an aside. It abstains on ties.
* B probes each such region in its own context. It looks for displacement of
  sections, paragraphs, articles, footers or direct text and a successful
  reversal. It requires one match. It compares the opening and target again
  in a new context before recording. Only the synthetic experiment permits
  extra visits. Each row allows three probe contexts, four forward inputs
  and one reverse per candidate, and 15 seconds across probes. At expiry
  the runner closes the active context and records a timeout. Elapsed time
  includes cleanup. The pilot forces expiry with a 100 ms budget.
* C uses the fixture's known main or document and checks the terminal
  element or text boundary. It is a diagnostic control.

### Private evidence contract, draft 1

Keep the temporary directory private. `comparison.json` pairs rows by case,
profile and strategy. Each `result.json` contains separate probe journals
and a recording journal. Each journal stores the opening descriptor, visit
count, signed input distances, observed input types, offsets, content positions
and root continuity. An empty recording journal means selection stopped
before the recording visit. The independent observer checks terminal visibility
and which region reached its end. A bottom claim without that proof is a false
completion. An abstention on a supported page is a false partial.

Visits and gestures include probes and recording. Elapsed milliseconds include
context setup, input waits, images and video finalization. Bytes count the
row JSON and media, excluding the summary. `probeBytes` measures serialized
probe journals within that JSON. The totals describe work performed, including
early exits. They are not speed estimates. The summary excludes pilot-only
negative controls. Share only aggregate counts and synthetic failure names.

The content heuristic can miss custom layouts. Matching text and geometry
cannot detect every state change. Fresh contexts cannot undo server effects.
Reject false completions first, then require every supported positive before
considering cost. Keep blind controls separate and public modes disabled.
