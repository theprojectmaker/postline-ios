// Draws assets/icon.png: the Gmail "M" envelope logo (blue left edge, green right edge, red centre, dark-red and yellow corners) on white,
// like the Gmail iOS icon. Run: node scripts/make-icon.cjs
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const N = 1024, SS = 3;
const SCALE = 640 / 42; // the logo is 42 units wide in a 48-unit box; make it ~62% of the icon
const X = (x) => 512 + (x - 24) * SCALE, Y = (y) => 512 + (y - 24) * SCALE;

const cubic = (p0, c1, c2, p1, n = 28) => {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0], u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1]]);
  }
  return out;
};
const SHAPES = [
  { c: [66, 133, 244], pts: [[3, 16.2], [6.614, 17.91], [13, 23.7], [13, 40], [6, 40], ...cubic([6, 40], [4.343, 40], [3, 38.657], [3, 37]), [3, 16.2]] },          // blue, left edge
  { c: [52, 168, 83], pts: [[45, 16.2], [40, 18.95], [35, 23.7], [35, 40], [42, 40], ...cubic([42, 40], [43.657, 40], [45, 38.657], [45, 37]), [45, 16.2]] },        // green, right edge
  { c: [234, 67, 53], pts: [[35, 11.2], [24, 19.45], [13, 11.2], [12, 17], [13, 23.7], [24, 31.95], [35, 23.7], [36, 17]] },                                          // red, the M
  { c: [197, 34, 31], pts: [[3, 12.298], [3, 16.2], [13, 23.7], [13, 11.2], [9.876, 8.859], ...cubic([9.876, 8.859], [9.132, 8.301], [8.228, 8], [7.298, 8]), ...cubic([7.298, 8], [4.924, 8], [3, 9.924], [3, 12.298])] },   // dark red, top-left
  { c: [251, 188, 4], pts: [[45, 12.298], [45, 16.2], [35, 23.7], [35, 11.2], [38.124, 8.859], ...cubic([38.124, 8.859], [38.868, 8.301], [39.772, 8], [40.702, 8]), ...cubic([40.702, 8], [43.076, 8], [45, 9.924], [45, 12.298])] },  // yellow, top-right
].map((s) => {
  const pts = s.pts.map(([x, y]) => [X(x), Y(y)]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { c: s.c, pts, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
});
const inside = (pts, x, y) => { // even-odd point in polygon
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

const png = new PNG({ width: N, height: N });
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  let r = 0, g = 0, b = 0;
  for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
    const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
    let col = [255, 255, 255];
    for (const s of SHAPES) if (px >= s.x0 && px <= s.x1 && py >= s.y0 && py <= s.y1 && inside(s.pts, px, py)) col = s.c;
    r += col[0]; g += col[1]; b += col[2];
  }
  const i = (y * N + x) * 4, k = SS * SS;
  png.data[i] = Math.round(r / k); png.data[i + 1] = Math.round(g / k); png.data[i + 2] = Math.round(b / k); png.data[i + 3] = 255;
}
const out = path.join(__dirname, '..', 'assets', 'icon.png');
fs.writeFileSync(out, PNG.sync.write(png));
console.log('wrote', out);
