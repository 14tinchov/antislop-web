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
