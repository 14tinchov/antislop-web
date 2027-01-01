# Fixed opening controls

An opening can be visible even when the capture engine reports `unresolved`.
In [v0.0.3](https://github.com/14tinchov/antislop-web/tree/v0.0.3),
[`entryGeometry`](../src/entry-availability.mjs) samples 25 points. A fixed
surface that spans at least 80% of the viewport and receives at least 20 hits
can count as cover. A heading and button beside that layer in the DOM do
not exempt it. Both can be visible above it.

`observeEntry` needs two stable comparisons without cover or a paint transition.
By default, [capture](../src/capture.mjs) rejects unresolved profiles before
the usual gesture measurements. Clearing `cover` would also admit the inert twin.

In v0.0.3 the dialog received all 25 hits but its visible button made the
observer return `available-candidate`. The current observer treats that
modal as a blocker even when its button is visible.

## Inspect a saved opening

Run `node src/cli.mjs coverage <extraction>` and look at
`profiles.<name>.opening.privateReview`. A `review-only` result names one
PNG relative to the extraction directory. Keep the image private. Read
`reason` and `limitations` before interpreting it. The profile still failed,
and the image cannot establish a gesture response or qualify for export.

An `unavailable` result has no image. Older extractions can lack the identity
needed to match a frame to its visit. Do not choose a file by name or rerun
the visit without permission.

## Reproduction

Run the [matrix](../test/interactive-opening.test.mjs) with Chromium and
the dependencies from `npm ci`. Set `ARCHIVE` to the absolute path of the
tarball under test. For v0.0.3 use the test from the CAP-23 revision
`ea7ec9d`, which expects the old dialog result. Copy only the test
and its [loopback server](../test-support/interactive-opening.mjs) into
the clean installation.

```sh
project=$(mktemp -d)
npm install --prefix "$project" --ignore-scripts --no-audit --no-fund "$ARCHIVE"
pkg="$project/node_modules/antislop-web"
mkdir -p "$pkg/test" "$pkg/test-support"
cp test/interactive-opening.test.mjs "$pkg/test/"
cp test-support/interactive-opening.mjs "$pkg/test-support/"
CAP23_REPORT=1 node --test "$pkg/test/interactive-opening.test.mjs"
```

Each case uses fresh documents for idle, wheel, and repeat. The report
includes screenshot digests, hit counts, sample phases, and input targets.
The test advances the observer clock and animation positions to compare
the same moments. It does not measure wall time or exercise CLI permissions.
The fixture disables overscroll so browser bounce cannot change the image
at zero document travel.

## Check the installed wheel permission

Use the clean installation above. Run the following command from the checkout.
The [check](../scripts/journey-matrix/wheel-entry.mjs) uses the installed CLI and a
local server. It keeps each extraction in a separate private directory.

```sh
node scripts/journey-matrix/wheel-entry.mjs "$pkg"
```

Read the request list and input log for each case. The three ordinary profile
visits use desktop, tablet, and mobile. Only `--wheel-reveal` permits three
extra desktop visits. The idle visit receives no input. Each of the other
two visits must receive one trusted wheel event. No visit may receive a click.
The fixed trial sends the wheel at the center without first moving the
pointer. This keeps hover effects out of the opening comparison.

The usual probe budget is 15 seconds. If the recorded opening changes
substantially after the early sample, the fixed trial schedules all three
visits from the last stable sample, with a deadline for the opening check.
It verifies the same landmarks before it measures the page, saves the frame
and sends the wheel. This path allows up to 30 seconds with the same visit
and input limits. An opening that cannot fit remains unverified.

Check `profiles.desktop.wheelReveal` in `coverage`. The active scene changes
from Morning to Evening without document travel. The same change must remain
measurable with moving particles. The inert scene, particles alone, and
automatic color change must stay unverified. A dialog or a new document
after input invalidates the result. The probe must block a reload before
the server receives another document request. A modal or opaque cover at
arrival must prevent input. The fixed trial treats large foreground images
and gradients as potential covers even if hit tests reach the controls.
It can admit an empty decorative layer with a single repeating local blob
image if at least 99.9% of its pixels are fully transparent. An unreadable
image cannot qualify.
The probe hides DOM text with a temporary highlight and then assigns a
fresh color to the same text ranges. At least 16 pixels in one landmark
must change when hidden and show that color when marked. This excludes
motion behind the text and generated text on an opaque loader.

Default capture and `--full` record both wheel trials in `desktop-opening-wheel.webm`
and `desktop-opening-repeat.webm`. Limited mode without a wheel grant and an
attempt to add wheel permission on resume must not start a trial. A measured first transition
does not establish native scroll, a complete journey, or video coverage.

## Decision table

These are expected decisions for the synthetic controls in [CAP-23](https://github.com/14tinchov/antislop-web/issues/198).
They apply independently at 1440×900, 768×1024, and 390×844. The wheel
experiment tests a browser event at each size. It does not establish touch
support or permission to interact with a site.

| Observation | Decision |
| --- | --- |
| Ordinary content stabilizes with no cover. | Ordinary. Keep the existing capture path. |
| An unrelated resource fails while the same content stabilizes. | Ordinary. Record the failure separately. This control says nothing about missing artwork. |
| The fixed twins match before input. Both return HTTP 200 and expose controls. | Ambiguous. Retain the opening for private review only. Another identical frame cannot distinguish the twins. |
| The same local scene change follows the wheel on two fresh visits. The idle visit stays still. Each visit keeps its document, viewport, and scroll position. | Confirmed wheel response for that fixture and size only. This does not prove a complete journey. |
| The inert twin receives the wheel but keeps the original scene. | Ambiguous opening. No demonstrated response. |
| The scene changes during idle too. | Ambient motion. A pixel difference alone cannot confirm a gesture. |
| A loader persists or an unrelated dialog blocks the scene. | Blocked. Stop without activating a control. |
| A cover fades without input. | Wait for stable content. Treat the reveal as automatic. |
| A portrait opening offers a sound choice. | Record the choice privately. Leave both options untouched. |

## Consumers

[CAP-24](https://github.com/14tinchov/antislop-web/issues/200) needs the
ambiguous pair to check private frame retention. [VIS-15](https://github.com/14tinchov/antislop-web/issues/204)
must exclude those frames from measured citations.
[MOT-11](https://github.com/14tinchov/antislop-web/issues/202) needs the idle
visit and both wheel trials. [CAP-25](https://github.com/14tinchov/antislop-web/issues/203)
needs a separate grant for a specific silent target.
[VER-11](https://github.com/14tinchov/antislop-web/issues/206) needs the inert
twin to reject false claims of motion.
