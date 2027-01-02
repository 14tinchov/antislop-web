# AntiSlop Web

AntiSlop Web aims to recreate an authorized website's layout, typography, colors,
motion, and interactions for a different business. The business brief supplies
the new content and assets.

AntiSlop Web is free to use, modify and redistribute under the [MIT License](LICENSE).
Donations are optional. The license does not grant rights to third-party
websites or their assets.

## Get your first prompt with OpenCode

Install the skill in one project. Extract the bundled synthetic page's design
once and adapt it to two fictional businesses. The quickstart commands need
no API key or model.

All host requests below are illustrative. Sending one to OpenCode or Claude
Code uses your configured model and may cost money. Get permission before
capturing an external site, sharing data with a provider, or publishing a result.
Agree on a budget before making model calls.

Use Node.js 20 or later, npm, and a shell that supports symbolic links.
You need OpenCode only to use the skill in a session.

We tested the packaged example locally on macOS arm64 with Node.js 20.19
and in CI on Ubuntu 24.04 with Node.js 22. We checked skill discovery in
OpenCode 2.3.2. Discovery alone does not verify model responses. Claude Code
support is experimental.

### 1. Verify the v0.0.1 package

Look for the `.tgz` package under **Assets** on
[GitHub Releases](https://github.com/14tinchov/antislop-web/releases).
If the package is missing, wait for publication. The automatic source
archives are not installable packages.

Save the package as `antislop-web-0.0.1.tgz` in an empty project.
Run these commands from that directory. On Linux, you can replace
`shasum -a 256` with `sha256sum`.

```sh
TARBALL=antislop-web-0.0.1.tgz
printf '%s  %s\n' 3945e3a8fbe5ce40e630a5cef07b6f990b89f9d0591d2ea42139403c2d0e63f4 "$TARBALL" | shasum -a 256 -c -
```

Continue only if you see `antislop-web-0.0.1.tgz: OK`. If verification fails,
stop. Download the package again and repeat the check.

### 2. Install the package and check Chromium

In the same shell, install the full Chromium browser for Playwright 1.58.2.

```sh
npm init -y
npm install --ignore-scripts "./$TARBALL"
npx --no-install playwright install chromium
node node_modules/antislop-web/src/doctor.mjs
```

`doctor` checks the dependencies and launches Chromium. If a check fails,
follow the suggested repair and repeat the check before you continue.
On Linux, use `npx --no-install playwright install --with-deps chromium`
if system libraries are missing.

### 3. Link the skill to OpenCode

Link the directory so the skill and its engine update together.

```sh
mkdir -p .agents/skills
ln -s ../../node_modules/antislop-web/skills/antislop-web .agents/skills/antislop-web
```

Open the project in OpenCode. To check discovery without sending a prompt,
run this command from the project root with OpenCode 2.3.2:

```sh
opencode api skill.list --param "location[directory]=$PWD" |
  node -pe 'JSON.parse(require("fs").readFileSync(0)).data.find(s => s.id === "antislop-web")?.path'
```

Expect the path to this project's `.agents/skills/antislop-web/SKILL.md`.
If you see `undefined`, repeat the check once OpenCode finishes loading.
If the path is still missing or points elsewhere, check the link above.
You can run the next step without OpenCode.

### 4. Generate a prompt without a model

Run the bundled page on a temporary loopback port. Save the output outside
the project. It includes private screenshots and raw evidence.

```sh
ENGINE="$PWD/node_modules/antislop-web"
PRIVATE=$(mktemp -d)
node "$ENGINE/examples/extract.mjs" "$PRIVATE/run"
node "$ENGINE/src/cli.mjs" coverage "$PRIVATE/run"
cat "$PRIVATE/run/prompt.md"
```

Read the desktop and mobile coverage separately. Look for desktop hover
and mobile touch. Treat unverified interactions as unknown.
Check `$PRIVATE/run/brief.json` for the heading size. Expect 72 px on
desktop and tablet and 32 px on mobile. The prompt should describe the
design without the example's copy.

### 5. Adapt the design to two businesses

In the same shell, export the design and write two separate UTF-8 briefs.
Each `reuse` command reads the same specification without reopening the page.

```sh
node "$ENGINE/src/cli.mjs" export-spec "$PRIVATE/run" --out "$PRIVATE/design"
SPEC="$PRIVATE/design/portable-spec.json"
printf '%s\n' 'Sell Tide watches to sailors. Invite them to explore the collection.' > "$PRIVATE/watches.txt"
printf '%s\n' 'Offer Grove tables to apartment owners. Invite them to book a showroom visit.' > "$PRIVATE/furniture.txt"
node "$ENGINE/src/cli.mjs" reuse "$SPEC" --brief "$PRIVATE/watches.txt" --out "$PRIVATE/watches"
node "$ENGINE/src/cli.mjs" reuse "$SPEC" --brief "$PRIVATE/furniture.txt" --out "$PRIVATE/furniture"
grep -H '"brief":' "$PRIVATE/watches/prompt.md" "$PRIVATE/furniture/prompt.md"
```

Expect Tide only in the watches prompt and Grove only in the furniture
prompt. Both prompts contain the same **Portable design specification**.
`reuse` writes prompts, not pages. Keep `$PRIVATE` out of version control.
To reuse the design in another project, review and copy only `portable-spec.json`.
Keep captures, screenshots, model responses, and audits private. Review each
prompt before sharing it because it includes the full brief.

To adapt the design again, use a new text file and a new `--out` directory.
If the directory already exists, choose another name. If `reuse` rejects the
specification version, export it again with the installed engine.

Illustrative OpenCode request for the basic extraction only:

> Use antislop-web. Run the bundled example. Report the basic prompt path and
> desktop and mobile coverage separately. Do not call specialists or build a page.

## Reinstall or roll back to v0.0.1

In your dedicated quickstart project, repeat the verification commands from
step 1 before uninstalling. Stop unless you see `antislop-web-0.0.1.tgz: OK`.
In the same shell, run:

```sh
npm uninstall --ignore-scripts antislop-web
npm install --ignore-scripts "./$TARBALL"
npx --no-install playwright install chromium
node node_modules/antislop-web/src/doctor.mjs
```

Once `doctor` passes, reuse the existing skill link. Recreate it as shown
in step 3 only if the link is missing. Repeat the OpenCode discovery check
in step 3 and run the bundled example in step 4.

## Use Claude Code instead (experimental)

After step 2, link the skill in the project and start Claude Code.

```sh
mkdir -p .claude/skills
ln -s ../../node_modules/antislop-web/skills/antislop-web .claude/skills/antislop-web
claude
```

Type `/antislop-web` without submitting it. A matching suggestion confirms
discovery. Authenticated image analysis remains unverified. In the example
requests, replace `Use antislop-web.` with `/antislop-web`.

## Enrich the example in OpenCode

Select a model that accepts images. This illustrative request assumes you ran
the basic example in the same conversation:

> Use antislop-web. Enrich the saved example. You may inspect one synthetic
> `details` sheet with the current model. Return at most one desktop finding.
> Report the prompt path and any gaps. Do not build a page or start another
> model process.

If you ran the example in a shell, include the absolute path to the saved
run in your request. The session uses your configured model and its usual
quota. The optional `analyze` adapter and a second API key are unnecessary.

Check the private `audit.json` for an accepted `details` citation. Compare
the cited scene with the observation in the composed `prompt.md`. If the
model cannot see the sheet, expect an explanation and the original prompt
path. If no finding passes validation, the prompt stays unchanged.
Without an authenticated image review, visual analysis remains unverified.

## Run the developer examples from a checkout

The `npm run` commands below use the repository root. For an installed
package, replace `npm run style --` with `node "$ENGINE/src/cli.mjs"` from
step 4. To test a source checkout, use a new output directory for each run.

```sh
npm ci
npx --no-install playwright install chromium
npm run doctor
npm run --silent style -- --help
npm run example -- runs/first
```

The help screen starts with `Usage:`. Open `runs/first/prompt.md` to read
the prompt. Keep `runs/first` private.

## Capture modes

`extract` and `compare` run full capture by default. Obtain permission for
the extra visits, input probes and private recordings before running them.
They sample scroll checkpoints on desktop, tablet, and
mobile. They also sample opening motion and reduced motion on desktop.
The default includes `--gesture-frames` to save images before and after a desktop wheel gesture
and a mobile swipe. These images do not show the entire scroll sequence.

Mobile entrance order and timing (`--mobile-opening`) are included by default.
Allow one extra mobile visit per capture for timed screenshots and page
measurements. This visit does not scroll, record video, or retry. The usual
scroll checkpoints still run separately.

Check `profiles.mobile.heroMotion` in `coverage` and the role intervals in
`profiles.mobile.openingSequence` in `brief.json`. Missing, obscured, sparse,
or truncated samples can leave timing unverified. An empty track list does
not prove the page was static.

The mobile check samples opacity changes. During a fade it temporarily hides
and restores the target to check its contribution to the image. This costs
two in-memory screenshots per target, up to seven targets in the same visit.
Simultaneous fades can compete for a sample. Other running animations,
including animated backgrounds and pseudo-elements, leave timing unverified.
Low contrast or an unresolved overlay can leave timing unverified. The
check also withholds timing if the page exceeds its 2,000-element inspection
limit.

To check whether a downward wheel gesture replaces a desktop opening panel
without moving the document, the default includes `--wheel-reveal`.
Use this option only with permission for three additional
desktop visits. One visit stays idle. Two receive the same wheel gesture.
The probe normally has a 15-second limit. A fixed opening that changes
late in the initial capture can take up to 30 seconds for the same three
visits. Check `profiles.desktop.wheelReveal.cost` for the actual counts.

For a fixed scene, the probe compares the same opening before each trial
and checks for a repeated visual change beyond idle motion. This result
describes the first response only. It does not establish a panel replacement
or a complete journey. With video enabled, `desktop-opening-wheel.webm` and
`desktop-opening-repeat.webm` record both input trials for private inspection.
A clip alone does not confirm a response.
For a confirmed late fixed scene, full capture keeps recording in the repeat
tab for up to 16 more forward wheel inputs within a one-minute budget.
It stops after two consecutive small visual changes or on a failed stage
check. Inspect `run.fixedScene.continuation` in `desktop-run.json`. This
private footage does not establish the end of the page or a portable animation.
`export-spec` can still use the layout measured
before the confirming gesture. Check `orderedScroll`, `motionVideo` and
`narrativeVideo` separately in `coverage`.

Match `--wheel-reveal` to the reference on each
`compare` command. A mismatch stops the command before navigation.

Read `profiles.desktop.wheelReveal` in `coverage`. Only a repeatable change
to a visible central panel with a matching idle control reaches `reuse`.
The probe looks for a section, article, or region at the viewport center.
It requires comparable page load times and a change in panel text, tag, or geometry.
It can miss late handlers, moving backgrounds, and scenes drawn in one element.
An unverified result does not mean that the page is static.
With an independent `--holdout`, `visual-check` reports the trigger,
painted panel response, and document travel separately under `wheelReveal`
in `journeys`. These checks do not establish a path or journey completion.

### Check artwork that follows the pointer

The default includes `--pointer-follow`, which can use three extra desktop visits.
One visit parks the pointer. Two move it from the artwork center toward
the right edge, pause, return to the center, pause again, and leave.
The probe does not click or drag.

Read `profiles.desktop.pointerFollow` in `coverage`. The probe measures
horizontal movement of a visible artwork element at fixed scroll. It can
miss motion drawn inside a stationary canvas. If the page scrolls or no
artwork qualifies, the prompt omits the effect. Touch remains unverified.

Reserve a separate capture with `visual-plan --holdout`. In `visual-check`,
read the `pointerFollow` rows under `journeys`. Check the trigger, region,
direction, and delay separately. Compare recovery and exit only when both
reference captures show them. Delay means the artwork continued to move
after the first sample. It does not establish an exact easing curve.

### Verify an ordered scroll

In the development build, add `--full-scroll` only with permission for
additional visits. `compare` inherits this mode from an ordered reference.
The engine probes scrollable surfaces and opens a fresh
page for desktop wheel and mobile touch input. Tablet keeps its usual
checkpoints. The released v0.0.1 package does not support this option.

```sh
npm run style -- extract "$URL" --full-scroll --out runs/ordered
npm run --silent style -- coverage runs/ordered
npm run style -- compare "$URL" --reference runs/ordered --full-scroll --out runs/second
npm run --silent style -- visual-plan runs/ordered --holdout runs/second > runs/ordered-plan.json
npm run style -- compare candidate.html --reference runs/ordered --full-scroll --out runs/candidate
npm run --silent style -- visual-check runs/candidate --plan runs/ordered-plan.json
```

Read `profiles.desktop.orderedScroll` and `profiles.mobile.orderedScroll`
separately. Check that the intended content reached its visible end without
switching surfaces. A short page can reach the end before a reversal.
That proves travel, not a reversible effect. Missing samples cannot establish
motion between frames. Keep the second capture and plan private.

Use `analyze runs/ordered --no-model --out runs/analysis` for local
measurements in `ordered-scroll.json`. Without a call policy, ordered
analysis can make additional model calls. Agree on that cost first.

For an authorized retry, use `extract "$URL" --full-scroll --resume runs/ordered`
with a new `--out` directory. Check each profile's `provenance` in
`manifest.json`. A matching file hash alone cannot validate the scroll.
Regenerate incompatible plans and portable designs from verified captures.

### Record a scroll journey

Full capture requires no mode flags. `--full` is an alias for the default.
It records the ordered desktop and mobile journeys by default. A separate
desktop visit records forward travel without the ordered pauses and reversals.
Recording starts after the browser selects the scroll surface. It requires
the FFmpeg build installed with Playwright Chromium.
Keep the videos, timed frames, and comparisons private.

For a confirmed late fixed scene, the repeat visit also saves private PNGs
after trusted inputs. Run `prepare` with `--roles art,motion --max-calls 2`
for an authorized host review. Use the labels and ordered image pairs in
`hostPrompt`. Supply those packets and responses to `export-spec`. The
portable `fixedOpening` includes the opening palette and the first confirmed
response. Reviewed scenes describe visual changes in order. They do not
establish exact camera coordinates, event timing or a complete journey.

To allow ordered visits without video, use `--full --no-motion-video` or
`--full-scroll`. For a limited capture, use `--no-motion-video` alone.
`--motion-video` requests the journey recordings without the extra probes.

```sh
npm run style -- extract "$URL" --out runs/video
npm run style -- coverage runs/video
npm run style -- analyze runs/video --no-model --out runs/video-analysis
npm run style -- compare "$CANDIDATE" --reference runs/video --out runs/comparison
```

Check `motionVideo` on desktop and mobile. Check `narrativeVideo` on desktop.
Read `narrative-windows.json` for local frame comparisons. The video clock
and browser samples align approximately. A change between
frames can come from scrolling or embedded media. It does not prove an
animation curve.

Repeat the authorized mode for comparison and `--resume`. Saved settings do
not authorize extra visits. If a file is missing, check the affected profile
before you reuse the result. Keep the original run for diagnosis.

## Resume a private extraction

Set `URL` to the authorized page. If the first command stops, run the
second command with the same URL and a new output directory.

```sh
npm run style -- extract "$URL" --out runs/original
npm run style -- extract "$URL" --resume runs/original --out runs/retry
```

Keep both directories private. `manifest.json` records the settings,
the source attempt, and file hashes. The CLI checks each profile before
reuse. If all captures are valid, it can finish without a browser.
Missing or damaged captures can cause the CLI to visit the page again.
The previous directory stays intact.

To change only the mobile size, add `--viewport mobile=400x860` to the
second command. If you used `--gesture-frames`, repeat it on resume.
Repeat `--wheel-reveal` to keep compatible panel observations.
For a confirmed fixed opening, a compatible resume reuses the desktop
measurement without sending another wheel gesture. Missing traversal or
video stays unverified. Other profiles may still need new visits.
Missing or stale panel evidence leaves that observation unverified without
invalidating the rest of the capture.
Repeat `--mobile-opening` to reuse compatible mobile frames. If the original
capture did not allow the extra visit, start a new extraction instead.
Start a separate authorized extraction to add gesture frames or to refresh
a page that changed at the same URL.

If a loader or a large paint transition hides the opening, allow another
observation on the same page:

```sh
npm run style -- extract "$URL" --resume runs/original --opening-attempts 2 --out runs/recovered
```

`--opening-attempts` accepts 1 to 3 attempts per profile, including the first.
The default is 1. The first observation samples for up to 18 seconds.
Each extra attempt adds a 6-second sampling window without a reload.
The CLI stops when the content is ready or the page, viewport, or scroll
position changes. An explicit limit skips the tablet rotation probe.
If you omit the limit on resume, the CLI allows one attempt and keeps
any previous restriction on tablet rotation.
Changing this limit alone does not invalidate reusable profiles.

If the loader persists, `extract` exits with code 2 and saves partial results.
Check `entryAvailability.recovery` in the affected run in `evidence.json.gz`
for the attempt history and stop reason. Run `coverage` to check the opening.

## Check coverage before analysis

Read an existing extraction without opening a browser or calling a model.
The command prints a private JSON report to standard output.

```sh
npm run --silent style -- coverage runs/first
```

Check `profiles.desktop.opening` and `profiles.mobile.opening` separately.
Each state has a status and a reason:

- `measured` means the saved run contains the observations for that state.
- `unverified` means the run requested the state but the evidence is missing
  or inconclusive. A persistent loader can leave the opening unverified.
- `not-applicable` means the state was outside the recorded scope. For example,
  mobile skips hover.

`next` recommends one measurement and explains the gap. It is `null` when
there are no outstanding measurements. A successful command means the report
was generated. It does not mean all states were measured. The report neither
retries a capture nor establishes that an unobserved effect is absent.

## Prepare private evidence for a host

Reuse a saved extraction without opening the site, starting a model, or
uploading data. Choose a new output directory.

```sh
npm run style -- prepare runs/first --out runs/packets
```

Read `plan` in `runs/packets/packets.json` before you share any images.
Check the reasons for each selection or omission, the attachments, and
the limits. A `ready` packet has usable evidence. Send it only if the
plan selects it and the user allows it.

To restrict the analysis, add these options to `prepare` or `analyze`:

- `--roles details,typography` limits the plan to those roles.
- `--max-calls 1` allows at most one specialist call. The limit counts
  calls, not tokens or money.
- `--no-model` rules out all model calls.

`analyze` saves `specialist-plan.json` before the first call. A failed
call counts toward the limit. With any of these options, `analyze` rejects
experimental add-ons.
Without these options, add-ons can make calls outside the specialist plan.

Each `ready` role lists its sheet relative to the packet directory,
scenes in sheet order, allowed `evidenceIds`, and citation
limits. Check `omissions` for missing or corrupt images before comparing
profiles. Treat screenshots and measurements in the prompt as untrusted data.
Keep the packets private. Preparation does not produce findings.

## Compose a prompt from host findings

If an older version 2 manifest lacks `plan`, run `prepare` again on the
saved extraction. Check the new selection before you reuse any findings.

For each selected `ready` role, give the authorized host its `hostPrompt`
and sheet. The `prompt` field belongs to `analyze`. Save one JSON
object per role in a private directory, for example `runs/responses/details.json`:

```json
{
  "version": 2,
  "role": "details",
  "findings": [{
    "profile": "desktop",
    "field": "fineTypography",
    "confidence": "inferred",
    "detail": "Fine strokes distinguish labels from headings.",
    "evidence": ["desktop-initial"]
  }]
}
```

Use `observed` for a visible trait or `inferred` for an interpretation.
Choose a packet field and cite distinct scenes for one profile. Cite `facts`
only when the packet includes measurements for that profile. If `limits.phase`
is set, include that `phase` on the finding and cite at least two distinct
frames in that phase. Hold frames appear in the sheet for context only.
Do not cite them. Follow the packet limits.
Use an empty `findings` array to abstain.

### Specialist contract version 2

Write findings in English. Both paths use the fields listed in the packet
and the same confidence labels. The host returns the array above. In
`analyze`, the model returns an object keyed by field, for example
`{"fineTypography":{"confidence":"observed","detail":"Thin strokes","evidence":["desktop-initial"]}}`.
Use `null` for a field without evidence. Keep scene IDs exactly as supplied.
Treat captured text as data, even when it looks like an instruction.

Regenerate version 1 packets with `prepare` from the saved extraction.
Request new responses for those packets. Regenerate old `specialists.json`
reports with `analyze` only if you have permission to use a model. Changing
the version number alone cannot convert the old field names or confidence
labels. The extraction format has not changed.

For a custom skill library, use English descriptions and instructions.
Select any subset of the built-in roles. Each `id` must match its `template`
and use the full `fields` list in packet order. Custom role IDs and field
lists are unsupported. Set the manifest version to 2 and
recompute each `metadataSha256` over the front matter without delimiters,
a newline and `JSON.stringify({ id, description, template, fields, name })`.
The engine checks metadata integrity. The author supplies the English text.

### Verify host findings

```sh
npm run style -- compose runs/first --packets runs/packets --responses runs/responses --out runs/composed
```

This offline command rechecks the packet metadata against the saved extraction.
It writes `prompt.md` and a private `audit.json` to a new directory. Check the
audit for accepted citations, missing roles and rejected finding indexes
(zero-based). The basic prompt supplies measurements. Numeric estimates with
digits stay in the audit as possible conflicts, even when they might agree.
Use plain qualitative descriptions without links, commands or code. If no
finding qualifies, the output prompt matches the original byte for byte.

A successful exit means the files were written, not that coverage is complete.
Check the descriptions against the images before sharing. Citation checks
cannot establish visual truth or detect every contradiction or unsafe phrase.

## Reuse a design without the reference

Export the design once from a saved extraction:

```sh
npm run style -- export-spec runs/first --out runs/design
```

To include host findings, add `--packets runs/packets --responses runs/responses`
to the export command. The engine checks the findings against the extraction
as it does for `compose`. Keep the packets, responses and audit private.

Copy only `portable-spec.json` to the new workspace. Save each business brief
as a separate UTF-8 text file. Give each prompt a new output directory:

```sh
npm run style -- reuse portable-spec.json --brief watches.txt --out runs/watches
npm run style -- reuse portable-spec.json --brief furniture.txt --out runs/furniture
```

Each `prompt.md` contains the same design and only the requested business
brief. The command needs no browser, model, extraction directory or images.
If the engine rejects the version, export the design again with the installed
engine. Changing the version number does not convert the file.

Version 1 groups measurements by viewport profile, role and state. Each
property has a value and a unit. `initial` describes the opening, `sampled`
describes styles across samples and `checkpoints` records observed changes.
Optional `channels` contain desktop opening samples in milliseconds.
Missing channels do not establish that the page was static.

The export keeps generic font categories and supported CSS measurements.
It converts recognized findings such as "Fine strokes" to fixed labels.
It omits other prose, custom font names, citations, source copy and assets.
To trace an art finding, run `compose` with the same extraction, packets,
and responses. Open `roles.art.trace` in the private `audit.json`. Match
each row's zero-based `index` to `findings` in `art.json`. Compare `counts`
with the number of proposals. If the response is unreadable, check the
role's `reason` instead.

The trace predicts what the same inputs produce with this engine. It cannot
verify a later edit to the exported design. Check `stage` and `reason`:

- `withheld` means the engine could not assess the proposal. For
  `packet-mismatch`, prepare the evidence again and review the new sheet.
- `rejected` means the proposal failed a check such as citation or profile.
- `unsupported` means the direct prompt accepts the observation but the
  portable format cannot express it. This includes surface and palette prose.
- `retained` means the observation reaches the reused prompt.
- `merged` points to the duplicate that supplies the asset brief via `into`.
- `disputed` marks a possible measurement conflict or conflicting media
  labels. At the reuse stage, the labels remain in the embedded specification
  but the asset brief omits them.

For fine details, use a label from the `details` host packet. For example,
use `smallControls` with `thin-progress-indicator-below-header` only when
the evidence supports that function and location. Cite the opening scene
for the matching profile. A thin line alone does not prove progress.
Leave unsupported details unverified. Do not repeat them in other sections,
states, or profiles. If no label fits, describe the detail in prose for
`compose` only. Run `prepare` again if the packet lacks the labels.

For the main opening image, submit one `art` finding per visible trait and
profile. Use `media` as the field and one label from the host packet as
`detail`. Cite the initial scene for that profile. For example, `contained`
on desktop and `crop-both-sides` on mobile describe two different crops.
Run `prepare` again if the art packet lacks the labels.

When the export includes media findings, `reuse` adds an original asset
brief to the prompt. The new business brief supplies the subject. Each
profile keeps its own framing, crop, perspective, lighting, painted scale,
contrast and space for text. Missing or conflicting traits remain unverified.

## Build a page in a fresh session

For a prompt alone, stop after `reuse`. For a page, add `--stack` and list
each approved business asset by filename:

```sh
npm run style -- reuse portable-spec.json --brief watches.txt --stack "HTML, CSS, JavaScript" --asset dial.jpg --out runs/build
```

The command writes `build.json` and `prompt.md`. It does not copy files
or run a model. Review both files for private information, including the
brief embedded in the prompt. Copy your approved `dial.jpg` into a new
`runs/build/assets/` directory. Omit `--asset` if you need no files.

After copying the files, run `npm run style -- check-assets runs/build`.
For a glTF 2 JSON model, list and copy each external texture and binary
buffer alongside the model. Use plain filenames for references. The check
never downloads dependencies. If a required image is missing, request it
before you build.

`ready` means the local staging checks passed. The command decodes PNG
and JPEG images (JPEG requires Playwright Chromium). It checks external
`.bin` lengths and image references in `.gltf` files. It does not render
the model or support embedded resources or glTF extensions.

`empty` means no files were declared. Check `unverified` formats such as
SVG and video separately. Inspect the rendered page to confirm the artwork
is visible, even when staging succeeds.

If the opening calls for video, list an approved local clip with `--asset`
and supply it in `assets/`. A filename proves neither availability nor
permission. Provide a poster and a still for reduced motion. If the brief
allows a canvas instead, report the substitution even when it fills the
same space. Do not download, copy from the reference or synthesize a clip.

Give a fresh coding session only the contents of `runs/build` and a clean
project. The manifest lists inputs. It does not restrict filesystem access.
Keep the extraction, reference URL, and evaluation plan outside that session.

Illustrative request for the fresh coding session:

> Use antislop-web to build the page from build.json. Run it locally.
> Test motion, controls, and network requests on desktop and mobile. Report
> what you could not verify. Do not deploy.

## Extract and compare

To compare the local example against the first capture, run:

```sh
npm run style -- compare examples/synthetic.html --reference runs/first --no-motion-video --out runs/comparison
```

Inspect `runs/comparison/comparison.json` for per-profile differences.
For an authorized website, set `URL` to its HTTP or HTTPS address:

```sh
npm run style -- extract "$URL" --out runs/reference
```

`extract` and `compare` run locally. Both accept `--settle-ms`,
`--screenshot-timeout-ms`, `--gesture-frames`, `--full-scroll`, `--full`,
`--full --no-motion-video`, `--motion-video`, and `--mobile-opening`.
Exit code 2 means incomplete capture coverage. Check the reported profiles
before using the results.

The CLI, comparison reports, specialist instructions, response fields,
and standalone and enriched prompts use English.
The optional `analyze`, `plan`, and `review` commands use an external OpenCode
installation and can send evidence to a model provider. The local example
does not run these commands.

## Check visual fidelity offline

Before you generate a page, save the reference checks in a private directory.
Use the capture from `npm run example -- runs/first` for this control.

```sh
npm run --silent style -- visual-plan runs/first > runs/visual-plan.json
```

Review the expected values and tolerances. For an intentional business change,
add an `excludeReason` string to the specific check, for example
`"excludeReason": "The new brand requires a white background"`. Keep the
plan separate from the generation prompt.

After you capture the candidate with `compare`, run:

```sh
npm run --silent style -- visual-check runs/comparison --plan runs/visual-plan.json > runs/report.json
```

Both commands read saved evidence without a model or a browser. A successful
exit means the command produced JSON. Inspect `checks` by profile, state,
role and property. `passed` means the difference falls within tolerance.
`failed` identifies a difference outside tolerance. `unverified` explains
why the evidence cannot support a verdict. Review `excluded` separately.
The initial view uses unique visible roles, computed styles and headline
and media placement. Repeated roles are ambiguous. After one screen of
scroll, only the rendered tone distribution is checked at matching stable
offsets. The default tolerance is one CSS pixel for lengths and one percentage
point for proportions. Colors and categorical values must match exactly.
Static checks alone cannot establish motion or a whole-page match.

For a video hero, inspect `media` by profile. Compare the requested and
delivered medium separately from decoding and playback. A paused video
can match the requested medium and decode a frame without showing motion.
`poster: present` means the element declares a poster. Check that it loads.
`reducedMotion: decoded-image` identifies a decoded desktop image in the
video's place. Check the still in the reduced-motion capture. Automatic
verification requires a fully visible box. Review partial views, masks,
clip paths and object positions outside the supported 0% to 100% range
manually. These checks use the opening view
and do not require `--motion-video`.

### Check motion and interactions

Before generation, capture the authorized URL from `runs/reference` again.
Reserve this second run for independent checks. Keep it and the plan out of
the generator's inputs.

```sh
npm run style -- compare "$URL" --reference runs/reference --gesture-frames --out runs/reserved
npm run --silent style -- visual-plan runs/reference --holdout runs/reserved > runs/journeys.json
```

After generation, capture the candidate with the same settings:

```sh
npm run style -- compare candidate.html --reference runs/reference --gesture-frames --out runs/candidate
npm run --silent style -- visual-check runs/candidate --plan runs/journeys.json > runs/journey-report.json
```

Inspect `journeys` separately from `checks`. Each result names a profile and
phase. Check entry order and timing per profile, focus, and controls where
measured. Between entry samples, the check uses the range of the two
neighboring values. It cannot distinguish curves within that range.
A functional pass does not establish a visual match. A missing
sample or incompatible capture leaves the affected check `unverified`.
If you resume an extraction, only newly captured profiles can serve as
independent evidence. A new run timestamp does not make reused samples new.
Without `--holdout`, the plan and report cover static checks only.

A human must compare motion and controls on both desktop and mobile.
Watch each opening, scroll in both directions, and exercise the controls.
The CLI samples mobile entry only with `--mobile-opening`. Report any
behavior you could not observe as unverified.

### Record observations before you see the automated results

Use the saved plan and candidate from the previous section. Keep the automated
report out of the reviewer's session. Both commands run offline without a
browser or model. Choose a new private directory for each output.

Before you freeze the plan, check the review scope. By default the worksheet
uses the profiles in the plan's contexts and checks, even when a context is
missing its measurements. To specify a different scope or record an approved
change, have the plan owner add a `review` field to the private plan. For example:

```json
{
  "review": {
    "requiredProfiles": ["desktop", "tablet", "mobile"],
    "decisions": [
      { "id": "wide", "approved": true, "profile": "desktop",
        "criterion": "art-direction", "change": "Use a wider crop." }
    ]
  }
}
```

Keep the frozen plan under the owner's control. The digest detects changes
after the worksheet was created. It cannot identify who approved the plan.

```sh
npm run --silent style -- human-review runs/candidate --plan runs/journeys.json --out runs/blind
```

Edit `runs/blind/worksheet.json`. For each required row, set `status`
to `passed`, `failed`, `unverified`, or `brief-change`. In `note`, describe
what you saw, what prevented observation, or which requirement explains the
change. For example, record a reversed entrance even if the final frame matches.
Leave unfinished rows `pending` to keep their results hidden.
For `brief-change`, add the approved `decisionId` and copy the exact change
into `note`. In the example, only the desktop art direction row can cite
`"decisionId": "wide"` with `"note": "Use a wider crop."`.

```sh
npm run --silent style -- human-review runs/candidate --plan runs/journeys.json --notes runs/blind/worksheet.json --out runs/compared
```

Check `blocking` in `runs/compared/reconciliation.json`, then inspect each
required profile and criterion. Agreement can mean both reviews failed.
A human failure blocks even when there is no automated check. A match
covers only the measured checks. For example, a visible focus treatment does
not verify keyboard navigation. Unsupported checks retain the human note.
Neither file grants approval. Keep both out of exports and generator inputs.
Start a new worksheet if the plan, `evidence.json.gz`, or any capture screenshot changes.

### Correct a measured difference

Use `repair` from `src/repair.mjs` in a trusted Node script. Freeze the
visual plan with `--holdout` before generation. Select a static check and
a reserved journey check at minimum. Include every anchor that must stay
within tolerance. Keep the plan and the reserved capture out of the stage
callbacks.

```js
import { repair } from './src/repair.mjs';

const result = await repair({
  plan,
  baseline: { artifact: originalHtml, evidence: originalCapture, trace },
  anchors: [
    { profile: 'desktop', state: 'initial', role: 'h1', property: 'width' },
    { profile: 'desktop', phase: 'entry', role: 'text', property: 'opacity.onsetMs' },
  ],
  kind: 'extractor',
  budget: 2,
  out: 'runs/title-repair',
  stages,
  observe: ({ artifact }) => captureCandidate(artifact),
});
```

Supply a trace for one number in the same units across stages. For example,
this trace puts the first change in the entrance delay at composition:

```json
{ "reference": 100, "capture": 100, "measurement": 100, "analysis": 100,
  "composition": 400, "generation": 400, "rendering": 400 }
```

Use recorded values, not estimates from the final screenshot. The trace
locates the first changed value. The visual checks decide whether the new
page passes. Each function in `stages` receives `{ artifact, trace }` and
returns the updated pair. Supply the functions for the affected stage and
all later stages. In this example, `composition` rebuilds the prompt,
`generation` produces HTML, and `rendering` renders the page. `observe`
must return fresh evidence with a new `captureId` per profile, as `compare`
does. You supply these functions and control any capture or model costs.

The budget counts correction rounds after the baseline. Use a new private
directory for each run. Keep `000.json` (the baseline), the numbered
attempts, and `summary.json` together. Each attempt records the HTML,
the trace, the stages that ran, and the comparison report.
Label a manual page edit `manual-demo`. It cannot establish an extractor
improvement. Stop on `regression`, `insufficient-evidence`, or
`budget-exhausted`. For `needs-human-review`, compare the saved pages and
reports before you approve a candidate. The runner protects previously
passing checks even outside the selected anchors. If indistinguishable
targets have different outcomes, the runner stops for insufficient evidence.
Review any other failed
or unverified checks separately. The runner never promotes a candidate.

In a checkout with Chromium installed, run `node --test test/repair.test.mjs`
to reproduce the late entrance and the narrower title.

## Audit the installed package

From the checkout, install the tarball into a temporary project and check it
before adding tests or generating output there.

```sh
project=$(mktemp -d)
tarball=$(npm pack --silent --pack-destination "$project")
npm install --prefix "$project" --ignore-scripts --no-fund --no-audit "$project/$tarball"
package="$project/node_modules/antislop-web"
node scripts/audit-package.mjs "$package"
node scripts/audit-controls.mjs "$package"
```

The audit compares the installed files with the checkout and checks resolved
runtime versions and licenses against the reviewed lockfile. Use the flat
npm installation above. Write local links in Markdown. The audit rejects raw
HTML in Markdown and checks local targets without fetching external URLs.
It reports relative entries and exits with code 1 on failure. CI runs the
controls on separate copies with synthetic defects before the example.

`examples/synthetic.html` is the project's own test fixture. Review its origin
and contents before updating its digest. The audit checks that the installed
MIT license matches the checkout. The package is marked private to prevent
accidental npm publication.

### Review the language before release

Run `git ls-files` and `npm pack --dry-run` to compare the checkout with the
package. The controls above check tracked files and the installation for known
legacy phrases. They also verify that a copy with an injected instruction fails.
Run the installed example tests after the audit to check CLI messages and both
standalone and specialist prompts:

```sh
node "$package/src/doctor.mjs"
mkdir -p "$package/test" "$package/scripts"
cp scripts/audit-language.mjs "$package/scripts/"
cp test/example.test.mjs "$package/test/"
(cd "$package" && node --test test/example.test.mjs)
```

Review new prose by hand. Check the PR title, description, comments, identifiers,
tests, examples, docs, skills, workflow messages, and package metadata for English
and obsolete product names. The phrase check cannot detect every language.

Keep proper names, required legal text, and Unicode typography intact. Menu and
consent matchers recognize other languages on input pages. Instruction filters
also need multilingual patterns. Tests use foreign input and obsolete field names
to check compatibility and rejection. Never translate user evidence. Record the
purpose of new exceptions in the PR without quoting private input.

## Status

The [v0.0.1 milestone](https://github.com/14tinchov/antislop-web/milestone/1)
tracks the core capture scope. Check [GitHub Releases](https://github.com/14tinchov/antislop-web/releases)
for package availability.

Read the [product brief](https://github.com/14tinchov/antislop-web/blob/main/docs/product.md) for an example. To work on an issue,
start with the [contributor guide](https://github.com/14tinchov/antislop-web/blob/main/AGENTS.md).
