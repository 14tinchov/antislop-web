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
