# Data boundaries

This is a semantic contract. GEN-01 owns the serialized schema and compatibility
checks. The existing extractor formats below are migration inputs, not a claim
that every file is available in the new checkout.

| Data | Producer and consumer | Boundary |
| --- | --- | --- |
| `evidence.json.gz`, images and `style.json` | Capture and measurement to analysis | Private. Track version, run, browser, viewport, state, inputs and coverage. |
| Analysis packet and findings | Local selection to host and back | Private. Bind claims to role, profile, phase and valid evidence IDs. Reject mismatched citations. |
| `brief.json` and `prompt.md` | Basic extraction or enriched composition to user | Check for source text, URLs, asset references and private paths before sharing. |
| `portable-spec.json` | Validated composition to adaptation | Versioned design properties with roles, units, responsive variants and supported motion. Keep source citations in a separate private record. |
| Business brief | User to adaptation | Keep requirements, authorized assets and deliberate overrides separate from measured design. |
| Plan, comparisons and review | Reference and candidate to reviewer | Private. Record expected behavior, tolerances, observations and verdicts independently of generation. |

`measured` means directly observed. `inferred` marks interpretation.
`unverified` means evidence is missing or conflicting. `not-applicable`
means the phase falls outside this run's scope. Neither of the latter two
establishes the absence of an effect.

For example, a measured mobile heading size of 32 CSS pixels belongs to the
mobile heading role. Its screenshot path stays private. A conflicting estimate
of 40 pixels stays in the audit record. A user-requested 40-pixel override
belongs to the adaptation, not to the extracted specification.

## Subject continuity

An art reviewer can identify the same primary subject in two ordered scenes
and describe the emphasis in each pose. Both scenes must come from one visit
in the same capture and profile. A shared resource URL or a visible canvas
cannot establish identity. The reviewer must inspect both images.

Keep the scene citations and visit evidence in the private analysis.
The reusable design carries the ordered poses and their emphasis by profile.
Missing evidence leaves continuity unknown. Two poses do not establish the
path between them, the trigger, or the return.

Preserve compatible inputs during migration. Do not relabel a scene capture
or scroll recording as a standard extraction. Unknown versions require a clear
error. A partial prompt must identify its missing coverage.
