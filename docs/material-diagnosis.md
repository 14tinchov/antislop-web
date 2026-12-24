# Where the opening loses material and depth cues

VIS-09 found the first identical representation of different openings at
`export-spec` on the measurement-only path. The source screenshots still
showed the difference. The installed package came from commit
`11102a83bbd9d0a84549780b4882c92f0a736df0`. This experiment does not
qualify a release.

## Reproduce the comparison

Run from the repository root with Node 20 or later and Playwright Chromium
installed. Use a private temporary directory. The script prints its output
directory and serves only the original fixture on loopback.

```sh
project=$(mktemp -d)
archive=$(npm pack --silent --pack-destination "$project")
npm install --prefix "$project" --ignore-scripts --no-audit --no-fund "$project/$archive"
node scripts/check-material.mjs "$project/node_modules/antislop-web"
```

Inspect `summary.json` and the per-variant reports. Compare the initial
capture, `portable-spec.json`, `prompt.md`, and the `subjectPresence` row
in each report. The script runs the installed CLI on desktop, tablet, and mobile.

## Check the opening subject

Use the same reference plan for all three controls. The media box should
keep its position and size in each case.

| Candidate | Expected subject result |
| --- | --- |
| `same` | The original subject passes. |
| `unavailable` | The uniform surface fails even though the box passes. |
| `gray` | The same subject in grayscale passes. |

The forced fallback adds a gray surface color to the exported instructions.
That color alone cannot tell a reviewer whether the subject disappeared.
The independent check compares the pattern inside the opening canvas.
An unverified result requires review. A match does not establish object
identity, material finish, or pointer response.

## Separate the finish from the pointer response

Read each profile in `summary.json` separately. Compare the opening with
the reference at the same viewport size. Then compare the pixel changes
after pointer entry, while the pointer stays inside, and after it leaves.
Use each scene's own opening as the starting point. A static difference
on the bevel should not count as a moving reflection.

| Scene | Opening | Pointer response |
| --- | --- | --- |
| `same` | Matches the reference | The highlight shifts, stays in place, and returns. |
| `finish` | The bevel differs | The highlight follows the reference. |
| `frozen` | Matches the reference | The highlight never moves. |
| `matte` | The highlight is absent | No highlight moves. |
| `flat` | The cast shadow is absent | The highlight follows the reference. |

A frozen picture can match the final frame without showing a return.
Check the transition as well as the endpoint. Keep the CLI result for
`subjectPresence` separate. The fixture controls use known changes in
one synthetic scene. They cannot classify arbitrary materials or verify
touch input. All three profiles use a mouse.

`still` compares the entire opening. `outside` counts changed pixels
outside each named region. Check the bevel for `finish`, the inset for
`matte`, and the shadow for `flat`. No pixel outside the intended region
should change. The CLI can still report `unverified` for `matte` and `flat`.

`deltas` compares signed RGB changes at each pixel. The finish control
must match exactly. The shadow control accounts for the strip's 42%
light transmission. Grayscale allows one level of rounding error. The
empty fallback leaves the still and response unverified.

## Original VIS-09 observations

The fixture shades a beveled solid and a circular inset in WebGL. An orange
strip crosses the inset. The matte variant removes only the reflection.
The flat variant removes only the strip's cast shadow. Geometry, base colors,
camera, light direction and occlusion stay fixed. The shadow changes local
pixel brightness. This is a test of visible cues, not recovered 3D geometry.

Chromium 145 used ANGLE Metal at device scale 1 and scroll position zero.
Two runs gave the same pixel counts. Each count compares the entire settled
frame with the reference at the same size.

| Authored output | Changed pixels at 1440 × 900 | Changed pixels at 390 × 844 | Static checks per size |
| --- | ---: | ---: | --- |
| Identical | 0 | 0 | 6 passed |
| Matte | 5,320 | 1,563 | 6 passed |
| Flat | 9,936 | 3,042 | 6 passed |

The independent browser probe repeated each frame without input, moved the
pointer over the inset, then moved it out. Holds and returns matched the
initial pixels exactly. Only the matte inset stayed still on pointer entry.
The narrow viewport used a mouse, not a touch gesture. The forced fallback
showed gray and remained unverified. If WebGL is unavailable on the reference,
the script stops without a material verdict.

## Stage evidence

1. Each `extract` initial PNG matched the independent render pixel for pixel.
   `renderedTone` in `src/visual.mjs` summarizes pixels as tones, swatches
   and contrast. It does not identify a highlight or a cast shadow.
2. `style.json` and `brief.json` retained aggregate differences. Removing
   the reflection reduced the contrasting area from 9% to 8% on desktop
   and from 10% to 9% on mobile. Removing the shadow raised the midtone
   share from 8% to 9% and from 9% to 10%, respectively. Compare
   `profiles.<profile>.visual.initial`, not the whole prompt. Even the
   identical control had different sample times. `analyze --no-model`
   skipped the art specialist. Its prompt is separate from `export-spec`.
3. `exportSpec` in `src/cli.mjs` rebuilds the brief from evidence.
   Without specialist responses, `projectProfile` in `src/portable-spec.mjs`
   exports only media bounds, viewport proportions and page background
   for this scene. It omits the rendered summary. Both negative controls
   produced the same `portable-spec.json` bytes as the reference.
4. `reuse` with the same brief produced byte-identical `handoff/prompt.md`
   content across variants. No generator ran. The authored outputs isolate
   verification and provide no evidence of generator failure.
5. `visualPlan` in `src/visual-checks.mjs` checked two background colors
   and the media box's center, width, top and height. The passes are valid
   for those properties. Treating them as proof of material fidelity would
   accept both defects. The static plan has no verdict on either cue.

## Recommended follow-up

Add one explicit `unverified` material and depth review item for a dominant
opening canvas when the portable specification contains only its bounds.
Carry that gap into the handoff so a reviewer knows to inspect the surface.
Use these three controls to check that geometry alone never clears the item.
This evidence does not justify a new renderer detector or a generator change.
