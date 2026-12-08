// 把马来西亚统计局开放的州级 GeoJSON 精简、译名后输出到 public/data/malaysia.json
// 用法：node tools/build-malaysia.js tools/tmp/my.json
// 数据源：https://github.com/dosm-malaysia/data-open （datasets/geodata/administrative_1_state.geojson）

const fs = require('fs');
const path = require('path');

const SRC = process.argv[2];
if (!SRC) {
  console.error('用法：node tools/build-malaysia.js <源文件.geojson>');
  process.exit(1);
}

const NAMES = {
  Johor: '柔佛',
  Kedah: '吉打',
  Kelantan: '吉兰丹',
  Melaka: '马六甲',
  'Negeri Sembilan': '森美兰',
  Pahang: '彭亨',
  Perak: '霹雳',
  Perlis: '玻璃市',
  'Pulau Pinang': '槟城',
  Sabah: '沙巴',
  Sarawak: '砂拉越',
  Selangor: '雪兰莪',
  Terengganu: '登嘉楼',
  'W.P. Kuala Lumpur': '吉隆坡',
  'W.P. Labuan': '纳闽',
  'W.P. Putrajaya': '布城',
};

const TOL = 0.01; // 约 1km，国级视图下看不出来
const MIN_RING_AREA = 0.0005; // 丢掉面积很小的碎岛

const round = (n) => Math.round(n * 1e4) / 1e4;

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(a / 2);
}

function perpDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
  const cx = a[0] + Math.max(0, Math.min(1, t)) * dx;
  const cy = a[1] + Math.max(0, Math.min(1, t)) * dy;
  return Math.hypot(p[0] - cx, p[1] - cy);
}

function simplify(points, tol) {
  if (points.length < 3) return points;
  let maxD = -1;
  let idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDistance(points[i], points[0], points[points.length - 1]);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= tol) return [points[0], points[points.length - 1]];
  const left = simplify(points.slice(0, idx + 1), tol);
  const right = simplify(points.slice(idx), tol);
  return left.slice(0, -1).concat(right);
}

function cleanRing(ring) {
  const simplified = simplify(ring, TOL).map(([x, y]) => [round(x), round(y)]);
  const out = [];
  for (const p of simplified) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (out.length >= 3 && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) {
    out.push(out[0]);
  }
  return out;
}

function bboxCenter(ring) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [round((minX + maxX) / 2), round((minY + maxY) / 2)];
}

const src = JSON.parse(fs.readFileSync(SRC, 'utf8'));

const features = [];
for (const f of src.features) {
  const en = f.properties.state;
  const polygons = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates)
    .map((poly) => poly.map(cleanRing).filter((r, i) => i === 0 || ringArea(r) > MIN_RING_AREA))
    .filter((poly) => poly[0] && poly[0].length >= 4);

  if (!polygons.length) {
    console.warn('跳过（没有有效多边形）:', en);
    continue;
  }

  const biggest = polygons
    .map((poly) => ({ poly, area: ringArea(poly[0]) }))
    .sort((a, b) => b.area - a.area)[0].poly;

  features.push({
    type: 'Feature',
    properties: {
      name: NAMES[en] || en,
      en,
      cp: bboxCenter(biggest[0]),
    },
    geometry: { type: 'MultiPolygon', coordinates: polygons },
  });
}

features.sort((a, b) => a.properties.name.localeCompare(b.properties.name, 'zh'));

const out = { type: 'FeatureCollection', features };
const dest = path.join(__dirname, '..', 'public', 'data', 'malaysia.json');
fs.writeFileSync(dest, JSON.stringify(out));

const size = fs.statSync(dest).size;
console.log(`写出 ${dest}：${features.length} 个州，${(size / 1024).toFixed(0)} KB`);
console.log('');
console.log('cities.json 用这一段：');
console.log(
  JSON.stringify(
    {
      马来西亚: features.map((f) => ({ name: f.properties.name, center: f.properties.cp })),
    },
    null,
    0
  )
);
