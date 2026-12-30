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

Pass the installed candidate directory to `node scripts/journey-matrix/run.mjs "$package"`
to include the `flow-v9` control from #80. The check replays false completions
from `flow-v9`, `flow-v10` and `flow-v11` through the candidate's gap check.
It also checks the final visible section on a fresh recording of each page.

## Verify installed video capture

Run `node scripts/journey-matrix/video-cli.mjs "$package"` with the installed
package directory. The nested page opens on blue and ends on red. A concurrent
four-section document must keep its viewport and travel range throughout capture.
The runner
decodes both ends of each recording, checks explicit permission, removes a
recording from the retry input, and closes the server before the last resume.
Keep the printed evidence directory private.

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
each frozen design revision against the [maintainer's budget](https://github.com/14tinchov/antislop-web/issues/131#issuecomment-7955247218).
Round 18 checks profile dimensions. Reserve round 19 for independent blind qualification.

## Check native capture and recovery with supplied targets

Install the candidate archive in a clean project. Set `package` to its
`node_modules/antislop-web` directory. Run this command from the checkout:

```sh
node scripts/journey-matrix/ownership.mjs "$package"
```

The check runs the disclosed fixtures in three modes, including the wrapped
sidebar from [#81](https://github.com/14tinchov/antislop-web/issues/81).
It tests the installed recorders, not automatic target
selection. Each recording visits the synthetic page once. The test supplies
`document.scrollingElement` for pages marked `html[data-document-target]`
or the element marked `[data-root="main"]` for a fixed app.

The border-only fixtures have no target. The overlapping and wrapped
sidebars declare both targets. The recorder must send no input and report
partial in either case. Locked documents also stay partial despite a
supplied target. The independent observer checks offsets, element identity,
and terminal visibility. Each `result.json` includes those observations.

The recovery check changes a recorded desktop trace and recomputes its
checkpoint hash. It rejects legacy and unresolved bindings, contradictory
offsets, and a stale `flow-v9` version. It retains the tablet checkpoint,
retries desktop, and closes Chromium before restoring both profiles offline.
This exercises the internal checkpoint API. Check the installed CLI separately.

## Check ordered capture through the installed CLI

```sh
node scripts/journey-matrix/ordered-cli.mjs "$package"
```

The loopback server serves a short document and a moving heading. Compare
the default HTML visit count with the core build. Both ordered profiles must
reach the final section. The independent capture must verify the candidate
but cannot verify itself. The script checks the portable handoff and changes
the desktop return input with a matching file hash. Only desktop should run
again. The final resume runs with the server closed.

## Check automatic selection

Run the same installed package without supplying the target:

```sh
node scripts/journey-matrix/ownership.mjs "$package" --automatic
```

Compare `offsets`, `visible`, and `reached` in each private `result.json` with
the recorder's claim. On the short page, the document must reach 40/40 and
expose the last section. On the wrapped sidebar, that same document offset
with the app at 0/448 is a false completion. Accept only a visible last
section at 448/448 with the document at zero, or a partial result that cannot
be reused. A recorder that always returns partial fails the short page.

Both adjacent columns must stay at zero when each has its own continuation.
A border on the document column must not change that decision. A header may
cover the heading at the end only when the recording shows it earlier.
The section edge must still be visible beside a fixed side panel.

In both checks, `nested-shell` must reach 400/400 inside the app while the
shell stays at 0/200 and the document at 0/0. Blocking or replacing the
inner scroller must prevent completion and checkpoint reuse. When the shell
is the only scroller, it must reach its own end.

Run both checks. The supplied targets isolate input and recovery failures
from selection failures. Narrative video is an internal control only.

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

## Distinguish delayed wheel input from a timer

For [CAP-14](https://github.com/14tinchov/antislop-web/issues/108), install
dependencies and Chromium as above. Run this command from the repository root:

```sh
node scripts/journey-matrix/receptivity.mjs
```

The script installs the package from `HEAD` offline. Each synthetic desktop
case opens two fresh contexts. Once both openings are visible, the fixture
clock starts. One page receives no input. The other receives one wheel event
in each window. The native case resets to the top between windows.

| Case | 0 to 1,200 ms | 1,800 to 3,000 ms |
| --- | --- | --- |
| Delayed wheel | Neither page advances | Only the wheel page advances |
| Timer | Neither page advances | Both pages advance |
| Static | No change | No change |
| Animated background | Only background color changes | Only background color changes |
| Native scroll | Wheel scrolls 400 px | Wheel scrolls 400 px |
| Gate at 16 seconds | No response | No response |

Read the private `receptivity.json` for opening samples, trusted events,
panel hits, pixel colors, offsets, expected outcomes and costs. Each pair
shares a 15-second deadline including setup and cleanup. The limits are
three contexts per profile, four forward gestures and one reverse per
candidate. A missed window fails the run without a retry.

The matrix rejects both blanket abstention and completion based on zero
range. Measured wheel response does not establish journey completion.
A static page and a gate beyond the observation window remain indistinguishable.

## Check a fixed scene across capture modes

```sh
node scripts/journey-matrix/wheel-entry.mjs "$package"
```

Compare the active and inert routes. With `--wheel-reveal`, both receive
two gestures across three extra desktop visits. Only the active route
should export the initial layout. Neither route completes a scroll journey.
The log includes request paths, input events, file sizes and trial timing.

The interruption case stops the CLI after the desktop checkpoint. Resume
should visit only the two missing profiles. A fresh comparison must run
its own trials. The mixed case replaces a desktop frame and checks that
the tablet measurements still reach `reuse`.

Pass a second installed package directory to create a checkpoint with
the earlier CLI. The current CLI must preserve its original desktop visit.

```sh
node --test-name-pattern='^legacy captured opening$' scripts/journey-matrix/wheel-entry.mjs "$package" "$basePackage"
```

## Check a fixed opening panel with the installed CLI

Install the checkout dependencies and Chromium as above. Pass the installed
package directory, not the tarball, to this command:

```sh
node scripts/journey-matrix/wheel-reveal.mjs "$package"
```

The script extracts a loopback page with `--wheel-reveal` and reserves a
second capture before reuse. It runs the independent visual check on six
local pages. The wheel handler activates after 1.5 seconds. The timer shows
the same final image after 2.4 seconds. The last handler activates after
16 seconds, beyond the shared probe budget.

| Candidate | Trigger | Painted replacement | Document travel |
| --- | --- | --- | --- |
| Delayed wheel | Passed | Passed | 0 px |
| Timer | Failed | Passed | 0 px |
| Timer that resets at 3.41 seconds | Failed | Passed | 0 px |
| Beyond budget | Unverified | Unverified | 0 px |
| Header changes above an identical remounted panel | Unverified | Unverified | 0 px |
| Opaque overlay hides the destination | Unverified | Unverified | Unverified |

The script prints probe counts and the private workspace location.
Do not share the workspace or its visual plan with the builder.

## Find the first editorial divergence

Pass the installed package directory to the local research script:

```sh
node scripts/journey-matrix/editorial-divergence.mjs "$package"
```

Open `<profile>-<edition>/report.json` in the private directory printed by
the script. Read the desktop and mobile results separately. Start with the reflow control.
The same article must still match after it moves down the page. Then check
that swapping articles and changing a headline's font produce different findings.
The `distant` case swaps two articles around a third section. Both displaced
roles must be observed before the diagnostic reports an order change.
A different document must have no comparable opening. A route change,
a fragment change, or a missing landmark must stop the comparison after
the matching opening. Check `nextObservation` for the evidence still needed.

The `late` case changes the headline before navigation. The earlier
typography finding takes precedence over the route change. The `incomplete`
case limits the capture to one gesture. Its report must show a gap.
In `unresolved`, both visits lack a confirmed middle heading. The report
must stop there before it reaches a later change in type.

The synthetic publication supplies stable landmarks. Frame IDs and scroll
percentages cannot identify an article across captures. The diagnostic
does not infer motion from a change in position.
