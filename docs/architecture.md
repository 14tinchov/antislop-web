# Architecture and decisions

These are product decisions for v0.0.1. Check merged changes for implementation
status. Module names, command syntax and the final package layout remain open
until the owning issues establish them.

| Stage | Owner | Observable result |
| --- | --- | --- |
| Inspect and capture | Local browser engine | Private observations by profile, state and input, including coverage gaps |
| Measure | Deterministic tools | Values, units and citations with uncertainty |
| Interpret | Host agent, when available | Role-specific findings from selected evidence |
| Validate and compose | Local engine | Reusable specification and prompt without source material |
| Adapt and implement | Host agent | Original business content and a working page in the requested stack |
| Verify | Independent checks and human reviewer | Per-profile results against criteria defined before generation |

## Why these boundaries matter

1. **One public entry skill.** Load specialist instructions on demand. The
   host can choose relevant roles without asking users to learn internal commands.
   Keep development skills separate from the installed product.
2. **Local measurements first.** Node, Playwright Chromium and image analysis
   produce a basic prompt without inference. Reuse valid evidence and bound
   recovery attempts. A model should not estimate a value the browser measured.
3. **Use the host's model.** Pass selected evidence to OpenCode or Claude Code.
   Validate returned findings locally. A dedicated OpenCode runner may remain
   optional for automation. Requiring it everywhere would force Claude users
   to configure a second agent.
4. **Separate extraction from adaptation.** Keep exact supported values in the
   [portable contract](contracts.md). Applying a new brief must not require
   recapture or silently alter the source specification.
5. **Evaluate independently.** Build acceptance anchors from the reference
   before generation. Withhold them from the generator to avoid testing its
   ability to repeat answers. See [verification](testing.md).
6. **Distribute by allowlist.** Import reviewed code and synthetic examples
   without private history. Keep a single maintained product engine after
   migration. A clean installation must not depend on internal services,
   sibling repositories, a research environment or personal configuration.

When an issue changes a boundary, record what changed, why, who accepted it
and which observable check protects it. Keep proposals distinct from decisions.
