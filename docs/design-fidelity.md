# High fidelity by default

Keep supported design decisions unless the business brief overrides them.
Distinguish an intentional override from an extraction error.

| Dimension | Preserve | Do not infer from |
| --- | --- | --- |
| Layout | Section order, grids, axes, margins, overlaps and empty space | Element counts alone |
| Typography and color | Values by role, rendered face where known, size, tracking, weight and line height | A CSS family list alone or incidental image colors |
| Art direction | Framing, crop, lighting, perspective and visual weight with new assets | A media box alone |
| Responsive behavior | Reordering, visibility, scale, cropping and stacking across observed widths | Two widths as proof of an exact breakpoint |
| Entry | Visible order, easing when identifiable, timing and stagger | A declared CSS duration |
| Scroll | Position relative to the viewport and document, pinned intervals, progress and return | Ordinary document displacement |
| Interaction | Trigger, visible change, reversal, focus, hover and touch where applicable | DOM presence or a library marker |

For a measured `#F2EFE8` background, preserve that value in both prompt paths.
For a measured title of 72 px on desktop and 32 px on mobile, keep both values.
Never ask the generator to invent the composition or vary the palette by default.
Replace source branding, text and assets. If a font is unavailable, report the
substitution and check the resulting wrapping and hierarchy.

Trace the first mismatch through capture, measurement, interpretation, prompt,
generation, rendering and verification. If the brief is correct but the prompt
changes the layout, fix composition before adding another sensor.
