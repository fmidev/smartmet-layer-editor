# Press canvas: hover shows what a click would select

**Intent.** Pointing at the press page shows, before clicking, exactly what a click would select, so the user
does not have to guess between a group, a layer inside it or one copy of a repeat.

**Approaches.** (1) Reuse the click's own resolution (`hitOfMarks` + `pickTarget`, the station rule of Direct)
on pointer move and outline the result with the selection's measuring code — picked: the hover can never disagree
with the click. (2) CSS `:hover` on the marked SVG elements — rejected: it highlights the element under the
pointer, not the group or layer a click selects, and cannot cover all copies of a repeat.

**Design (approved 2026-11-28).**
- Same target as a click with the current tool: whole groups with Select, the layer with Direct, a pointgrid
  station with Direct; only items inside an entered group; nothing for locked items or empty page.
- All elements of the target are outlined: every copy of a layer inside a repeat.
- Look: a light accent tint with a thin solid accent line (the selection is a dashed line), no handles, and a
  small label `<qid> · <kind>` at the outline's top-left corner.
- No hover while dragging, over an item already selected, or once the pointer leaves the page.
- Recomputed only when the target under the pointer changes.
- The canvas help gets a row for it. Pointing at a row of the layer list tints its item on the page (whatever the tool), and the row of the hovered item is tinted (added on request the same day).

**Left to the builder.** The label's size (constant on screen at any zoom), the test hook (`data-hover` on the
page host, since jsdom has no SVG geometry).
