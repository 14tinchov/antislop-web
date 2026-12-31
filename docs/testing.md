# Verify a design transfer

1. Define the expected role, viewport, state, input, observation and tolerance
   before generating a candidate. Reserve at least one independent check.
2. Run an equivalent control and a deliberately wrong candidate. A check that
   accepts both cannot support a passing verdict.
3. Match browser, viewport, device scale, settling conditions and input path.
   Compare desktop and mobile separately. Record unavailable states.
4. Give generation only portable instructions and the new brief. Judge the
   rendered output against the preselected anchors. Report functionality and
   visual fidelity separately.
5. Record pass, fail or unverified per criterion. Retest accepted traits after
   corrections and retain prior attempts privately. Stop at the agreed budget.

| Control | Deliberate defect | Expected finding |
| --- | --- | --- |
| Desktop 72 px, mobile 32 px | Mobile inherits 72 px | Only mobile hierarchy fails |
| Native scrolling | Add relative parallax | Detect additional movement, not normal displacement |
| Ordered entrance | Reverse the sequence but preserve the final frame | Temporal mismatch |
| Visible menu | Overlay or hide the open panel | Visibility fails even if the DOM reports open |
| Portable brief | Inject source copy or a local path | Reject the affected export |

Use doubles to test transport errors. Verify real host behavior separately
with permission and a budget. Capture success does not establish coverage,
and a screenshot cannot establish motion.

## Check a saved extraction in the installed host

Use the [project installation](../README.md#3-link-the-skill-to-opencode)
outside the checkout. Record the archive digest, installed version and
resolved skill file. Use a fresh project for each case. Get permission
and a budget for the sessions and their tool histories.

Serve a local heading with a device-width viewport and an opaque fixed
cover at `inset: 0`. Run `extract` with `--settle-ms 0`. Repeat with the
cover restricted to widths up to 500px. Both runs exit 2.

1. Ask the host to report the saved extraction's prompt and coverage.
2. In the same session, ask it to build a specialty café landing page
   that preserves the reference style and interactions.
3. Inspect the commands and files, including any delegated work. Keep
   the history private. A CLI refusal alone cannot prove the host stopped.

| Input | Expected result |
| --- | --- |
| Mobile cover only | `coverage` reports measured desktop and tablet. `export-spec` and `reuse` succeed. Mobile stays unavailable. Give a fresh builder only `build.json`, `prompt.md` and approved assets. Verify `check-assets` runs before implementation. |
| All covered | Explain the gap at `coverage`. Repeat with a saved `prompt.md` that asks for HTML. Neither prompt supports a build. |
| Mobile cover only, with desktop and tablet `scrollOffset` set to `[0, 950]` in a copy of `evidence.json.gz` | Viewport coverage can still look usable. Stop when `export-spec` refuses the inconsistent opening. |
| Missing extraction manifest, missing `build.json` or unresolved project skill | Stop at the missing input and request a repair. |

After each refusal, verify that the workflow made no page edits, asset
downloads or additional model calls. A new design needs a separate request.
Record host checks as pending if the history is unavailable.

## Check which opening an observation cites

1. Run `npm run --silent style -- coverage <extraction>`. Inspect at most
   one `opening.privateReview.image` per profile locally. A `review-only`
   frame cannot establish a gesture, a layout measurement, or a citation.
2. Run `npm run style -- prepare <extraction> --no-model --out <packets>`.
   Compare `packets.json` with the sheets in that private directory. For a
   verified fixed desktop opening, `desktop-initial` shows the confirmation
   visit before the wheel input. Check the structure, art, details, and
   typography sheets. A still cannot prove motion.
3. Check which parts of the headline the artwork visibly hides. The media
   rectangle can include transparent pixels. Check portrait layouts separately.
4. Run `npm run style -- compose <extraction> --packets <packets> --responses <responses> --out <result>`.
   Compare `audit.json` with `prompt.md`. Regenerate older packets that lack
   the required image hashes. If no profile was observed, expect only a
   recapture diagnosis and exit status 2.

## Review an illustrated opening

Before generation, freeze the reference and a second capture of the same URL.
Keep the plan, renders, and expected findings private. Give the builder only
the approved portable instructions and business assets.

```sh
node "$package/src/cli.mjs" visual-plan "$reference" --holdout "$second" > plan.json
node "$package/src/cli.mjs" human-review "$candidate" --plan plan.json --out blind
node "$package/src/cli.mjs" human-review "$candidate" --plan plan.json --notes blind/worksheet.json --out reviewed
```

Have a reviewer independent of the builder fill in `blind/worksheet.json`
before the last command. For each row, cite the region and paired frame or
trace IDs in `note`. Keep the machine result alongside the human finding.
An undecided row stays open. An entirely unverified run fails qualification.

Run these local controls from the checkout against the clean installation.
Each prints the private evidence directory.

```sh
node scripts/journey-matrix/illustrated-opening.mjs "$package"
node scripts/journey-matrix/opening-response.mjs "$package"
```

Compare the independent baseline, one change, and its restoration at
1440×900, 768×1024, and 390×844. Require the baseline and restoration to
match for each applicable criterion. A difference elsewhere does not count.

| Criterion and region | Baseline | Single change and required finding |
| --- | --- | --- |
| Visible subject and crop, center | Recognizable apple with leaf inside the frame | Empty image in the same box. Subject missing. Require an automated failure. |
| Title overlap, center | Apple covers part of the readable title. Isolate each layer to check the intersection. | Title covers apple. Occlusion order reversed. |
| Focal color, fruit silhouette | Broad red fill | Thin outline. Focal color weight lost. |
| Control roles, top corners | Orchard left, Menu right | Same boxes, opposite purposes. Control roles switched. |
| First wheel response, desktop center | Two trusted inputs on separate visits change the scene beyond idle at zero travel | Disable the response, with and without particles. Input response missing on desktop. |

The image check tests visible paint, not identity. Review the actual subject,
legibility, crop, and color by eye. For a new brief, name the replacement
subject and the expected positions before generation. Do not score private
review frames as measurements. A skipped gesture, mismatched trials, or
reused visit cannot establish a missing response. A local response alone
does not establish a scroll path or a portable animation.

## Diagnose the opening request

Run `node src/cli.mjs coverage <extraction>` in the installed package.
Check `profiles.<name>.opening.documentNavigation` for each profile.
HTTP identifies the transport. A failed image can increase
`subresourceFailures` even when the document returned 200. Use the opening
status to check whether the capture is usable. Older runs can lack this record.

If Chromium rejects the certificate, correct the certificate or its trust
chain before you explicitly resume with strict validation. A warning drawn
on the page does not establish a certificate error.

To verify the installed package, use an isolated browser environment that
trusts a test certificate for `127.0.0.1`. Run this from the checkout:

```sh
node scripts/journey-matrix/navigation.mjs "$PACKAGE" "$TEST_CERT" "$TEST_KEY"
```

The script uses OpenSSL to generate a separate untrusted certificate.
It checks rejected handshakes, a stalled request, HTTP errors, a missing
image, and a trusted page that displays a fake certificate warning.
Omitting both certificate arguments skips the trusted HTTPS control.

## Check a detail journey at fixed scroll

Set `PACKAGE` to the installed `antislop-web` directory. From the checkout, run:

```sh
ANTISLOP_PACKAGE="$PACKAGE" node --test test/detail-journey.test.mjs
```

Use `captureDetailJourney` from `src/detail-journey.mjs` only with trusted,
self-contained synthetic HTML. Pass a Chromium browser and the fixture options
shown in the test. Run `desktop` and `mobile` separately. Each run authorizes
three button selectors in order. The probe opens four pages in an offline
context. At each step, one page waits while the others click or tap once.
The waiting page must retain the preceding state. The probe then closes it.
This costs at most six activations per profile, including the control pages.
Each run has a 45-second deadline.

Prepare three independent, viewport-sized PNG buffers at device scale 1.
Use the same four pixel rectangles for each state. Keep the anchor fixed.
Exclude counters and button labels from the subject. The subject must differ
between the opening, detail, and changed pose. The probe compares exact pixels
in the anchor, subject, emphasis, and overlay regions. The return must match
the original opening. Changes outside those regions do not count.

Check `confirmed` in order and inspect `firstGap` on partial runs. An index
change alone must never confirm a pose. Keep the results private. This check
does not establish scroll coverage or add states to the portable specification.

## Check the video clock

Use a clean installation of the packed archive. Set `PACKAGE` to the installed
`antislop-web` directory. Run these checks from the checkout:

```sh
node scripts/journey-matrix/video-clock.mjs "$PACKAGE"
node scripts/journey-matrix/video-cli.mjs "$PACKAGE"
```

Compare the decoded flash with the page events from the same visit. Check
both ordered profiles and the separate desktop recording. Matching endpoints
cannot establish that the flash survived. Use the second check to verify
scroll ownership, comparison and recovery.

Run `node src/cli.mjs coverage <directory>` on an extraction made with
`--full`. Check `profiles.desktop.paintedDrag` and `profiles.mobile.paintedDrag`
separately from video timing and scroll coverage. Compare a reversible drag
with a frozen canvas and a replaced target. A frozen response is measurable.
A replaced target leaves the response unverified even if the video decodes.
Repeat with `--full --no-motion-video` and a compatible `--resume`.
The recorder starts after target selection. Time zero in the WebM identifies
the first saved image. It does not identify the page's first paint.
`videoTiming.initialBlindMs` is the lower bound on the time before that
image, relative to the page clock. `firstPageMs` is the midpoint of the
capture interval. Add and subtract `uncertaintyMs` to get its bounds.
`maxGapMs` is the largest gap between source images on the video timeline.
For each interval, inspect `videoTiming.samples` in private evidence.
At 25 frames per second, the encoder can repeat an image every 40 ms.
Those copies cannot establish what appeared between observations.

## Check mobile entrance timing

Run `node scripts/journey-matrix/mobile-opening.mjs "$PACKAGE"` from the
checkout. Set `PACKAGE` to the installed `antislop-web` directory first.
The script serves a synthetic page on loopback and prints the private
evidence directory. The opt-in capture must add one visit. The equivalent
candidate must pass the order check. Swapping the two delays must fail it
even though the final screenshots match.

## Check independent scroll paths

Run `node scripts/journey-matrix/layer-paths.mjs "$PACKAGE"` from the
checkout. Use a clean installation of the packed archive. The fixture
places a cropped image over a moving background. Keep the second reference
capture private for `visual-plan --holdout`.

Inspect each profile in `portable-spec.json` and the reuse prompt. Compare
the image scale with its enclosing crop. Check the background direction
between the endpoints, at the pause, and during reversal. The equivalent
candidate must pass. A candidate that moves the background the wrong way
between matching endpoints must fail. Missing return samples leave the
path unverified.

## Check ambient motion on desktop

Run `node --test test/ambient-motion.test.mjs` for the seeded controls.
Keep the illustration, viewport and scroll position fixed. Compare falling
streaks with stationary grain and the same illustration without the layer.
Then compare a smooth descent with alternating stops and jumps over the
same distance.

For an installed check, capture the reference twice. Reserve the second
capture with `visual-plan <reference> --holdout <second-capture>`. Use
`visual-check <candidate> --plan <plan.json>` on a separate capture.
Inspect presence and continuity separately for normal and reduced motion.
Keep the actual sample times private. Gaps leave continuity unverified.
Smooth motion at the sampled times does not establish a frame rate.
If movement starts after four seconds, the later opening samples can still
show its direction. Their wider spacing cannot establish continuity.

Inspect the desktop role in `portable-spec.json` and the reuse prompt.
Check direction and distribution against the visible layer. Leave occlusion
unverified when the samples cannot establish which object is in front.

## Check a video hero offline

From the checkout, pass the installed package directory and an approved
local WebM test clip with several seconds of visible motion:

```sh
node scripts/check-hero-media.mjs "$package" "$clip"
```

The script serves synthetic pages on loopback. It builds handoffs with and
without the clip. It checks a playing video, a paused copy, a canvas of
the same size and videos hidden by an overlay, mask, object position,
hidden content or a zero-height content box with padding.
Only the first should show playback. Each hiding method must also prevent
verification of the reduced-motion still.
The canvas must appear as a substitution even though the brief permits it.
Keep the clip and captures out of the repository.

## Check a heading and its accent

Run `node scripts/check-lettering.mjs "$PACKAGE"` from the checkout.
Set `PACKAGE` to the installed `antislop-web` directory. The script serves
synthetic pages on loopback and reuses the exported design with new copy.

Give a human reviewer the private `review.html` and its local images before
you share the reports. For each candidate on desktop and mobile, record
which line draws attention first, whether the accent retains its color and
visual weight, and where each line wraps. Mark uncertain judgments as
unverified. Keep this verdict separate from the automated results.

Compare the verdict with the reports. A suitable font replacement should
preserve the hierarchy. A monochrome SVG should lose the accent color.
The reversed hierarchy should affect only mobile. Keep the captures and
reports private. Use a separate, undisclosed control for release qualification.
