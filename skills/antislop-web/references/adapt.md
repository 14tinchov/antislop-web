# Apply a business brief

For text adaptation alone, use the supplied prompt and brief. For a page
that preserves a reference, follow [Adapt or build](../SKILL.md#adapt-or-build)
before adapting content. In the isolated builder, follow
[Build the page](../SKILL.md#build-the-page) instead. Never use placeholders
or business overrides to replace missing design evidence.

Before adaptation, translate the design into English if needed. Keep the
source identity and all business examples out of the reusable prompt.
Preserve visual roles, responsive constraints, scene order, and uncertainty.
Never turn an unverified trigger into a requirement.

Start each generation request from the same portable design. Apply only
the current business brief. Keep separate private SHA-256 digests of the exact
prompt bytes and the exact bytes of each request.

Identify the audience, offer, primary action and assets the user can use.
Ask for missing facts that would change the content. Never invent business
facts. Replace the reference brand, text and media with the user's content
or clearly labeled placeholders.

For an opening video, check that the listed clip is present and approved.
Use a poster and a still for reduced motion. If no clip is supplied, request
one or use a substitute the brief permits. Report the requested medium and
the substitute separately. Do not synthesize a clip. Check visible playback
over time, even when the video fills the expected area.

For each profile, preserve the observed section order and function and the
sequence of states and transitions. Fit the content to the measured layout,
spacing, colors, typographic hierarchy and role sizes. Measurements take
precedence over conflicting inferences. Flag gaps in the evidence or brief.

Include every item the brief requires. Repeat observed groups before adding sections and
omit unused slots. Keep mandatory copy verbatim. Wrap text before changing
the layout or typography.

Apply explicit design changes only to the property and scope the user names.
If the design still cannot meet an explicit functional or content
requirement, make the smallest change that meets it.

In the revised prompt, record each deviation separately from the evidence.
Include the property, scope, profile, original value, effective value and
reason. For example: "Mobile headline height grew from 80px to 120px to fit
three lines of mandatory copy. Desktop stays unchanged." Leave the saved
prompt, specification and evidence unchanged.

For adaptation, return the revised prompt and stop. For implementation,
use the requested stack or the project's existing stack. Check the result
at each measured viewport. Report what you checked and what remains
unverified. Building a page does not authorize deployment.
