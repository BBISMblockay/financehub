## 2026-12-31: The canvas keeps its phone layout, upright or turned

Behind a workspace switch, `entities.meta.canvas_phone = 'on'`, off everywhere on merge. No database,
permission, AI or server change: `v2/canvas-phone.css` and `v2/canvas-phone.js`, both scoped to
`html.silo-phone`, which is set only with the switch on and the page laid out for a phone.

- Ask stays at the bottom of every canvas screen and sits on the keyboard, one row of header stays at
  the top, and the notch and home line are kept clear (`viewport-fit=cover`).
- A touch screen under 700 tall and wider than 760 keeps the phone layout, with the bar as a strip at
  the side. The script answers the stylesheets' own width conditions as if the page were 760 wide,
  and puts them back when it is turned back.
- A tracker's rows are cards; one opens to every column. The table's other presses are under More and
  press the originals. Notices and a board's filters are one line until pressed.
- Reviews use the full width with their send in view; presses are 44 by 44 and fields 16px.

`v2/tests/browser/canvas-phone.test.js` walks eight screens at five sizes with touch, the keyboard and
turning, and compares the desktop picture for picture. It is a browser set to a phone's size: a real
phone's keyboard, notch and Safari bar are not proven by it. Way back: remove the switch.
