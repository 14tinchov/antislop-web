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
