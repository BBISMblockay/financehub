/* Are two screenshots the same picture?
 *
 * The same page drawn twice is not always the same bytes. On a busy machine the
 * soft edge of a corner or a shadow comes out a shade or two apart (36 of 1.3
 * million pixels, by 2 of 255), and a repaint somewhere else can leave a couple
 * of edge pixels up to 12 apart. Nobody can see that, and nothing on the page
 * changed. One letter of a line is 75 pixels, by 242.
 *
 * So a pair is the same picture when few pixels differ at all, only a handful by
 * more than a few shades, and none by much. A word, a place or a color that
 * changed breaks the last two; a faint tint covers an area, and breaks the first.
 */
const PIXELS = 200, SHADES = 3, HANDFUL = 8, MUCH = 24;

/** Compared in a page of its own, which is what can read a PNG here. */
async function samePicture(page, a, b) {
  if (a === b) return { same: true, why: '', marks: null };
  const d = await page.evaluate(async ([one, two, shades]) => {
    const read = async (s) => {
      const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
      const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0);
      return { c, x, d: x.getImageData(0, 0, i.width, i.height) };
    };
    const A = await read(one), B = await read(two), w = A.c.width, h = A.c.height;
    if (w !== B.c.width || h !== B.c.height) return { size: `${w}x${h} and ${B.c.width}x${B.c.height}` };
    let differ = 0, most = 0, far = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    const p = A.d.data, q = B.d.data, marks = A.x.createImageData(w, h);
    for (let i = 0; i < p.length; i += 4) {
      const by = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]), Math.abs(p[i + 3] - q[i + 3]));
      marks.data[i] = by ? 220 : 255; marks.data[i + 1] = marks.data[i + 2] = by ? 0 : 255; marks.data[i + 3] = 255;
      if (!by) continue;
      differ++; most = Math.max(most, by); if (by > shades) far++;
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    A.x.putImageData(marks, 0, 0);
    return { differ, most, far, at: `${x0},${y0} to ${x1},${y1}`, marks: A.c.toDataURL('image/png').split(',')[1] };
  }, [a, b, SHADES]);
  if (d.size) return { same: false, why: 'sizes ' + d.size, marks: null };
  return { same: d.differ <= PIXELS && d.far <= HANDFUL && d.most <= MUCH, why: d.differ ? `${d.differ} pixels differ, ${d.far} by more than ${SHADES} and none by more than ${d.most} of 255, within ${d.at}` : '', marks: d.marks };
}

/** The same picture with `n` pixels, spread over it, `by` shades off. */
const withNoise = (page, a, n, by) => page.evaluate(async ([s, count, off]) => {
  const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
  const x = c.getContext('2d'); x.drawImage(i, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height), step = Math.floor(c.width * c.height / count);
  for (let k = 0; k < count; k++) { const at = k * step * 4 + 1; d.data[at] += d.data[at] > 127 ? -off : off; }
  x.putImageData(d, 0, 0);
  return c.toDataURL('image/png').split(',')[1];
}, [a, n, by]);

module.exports = { samePicture, withNoise };
