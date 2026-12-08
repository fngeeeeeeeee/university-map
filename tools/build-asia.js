// 把中国省级、马来西亚州级、以及夹在中间的东南亚国家拼成一张图：public/data/asia.json
// 用法：node tools/build-asia.js
// 数据来源：
//   中国    public/data/china.json
//   马来西亚 public/data/malaysia.json（由 tools/build-malaysia.js 生成）
//   周边国家 tools/tmp/countries.json（Natural Earth 1:110m admin-0）

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC_CN = path.join(ROOT, 'public', 'data', 'china.json');
const SRC_MY = path.join(ROOT, 'public', 'data', 'malaysia.json');
const SRC_WORLD = path.join(ROOT, 'tools', 'tmp', 'countries.json');
const OUT = path.join(ROOT, 'public', 'data', 'asia.json');

// 只取夹在中国和马来西亚之间的国家，画个大致轮廓，不承载数据
const CONTEXT = {
  Vietnam: '越南',
  Laos: '老挝',
  Cambodia: '柬埔寨',
  Thailand: '泰国',
  Myanmar: '缅甸',
  Philippines: '菲律宾',
  Indonesia: '印度尼西亚',
  Brunei: '文莱',
};

// 三份数据精度不同，各用各的容差（单位：度，0.1° 约 11km）
const TOL = { cn: 0.05, my: 0.02, world: 0.08 };
const MIN_RING = { cn: 0.004, my: 0.0005, world: 0.06 };

const roundTo = (n, digits) => {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
};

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

function simplify(points, tol, depth = 0) {
  if (points.length < 3 || depth > 60) return points;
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
  const left = simplify(points.slice(0, idx + 1), tol, depth + 1);
  const right = simplify(points.slice(idx), tol, depth + 1);
  return left.slice(0, -1).concat(right);
}

function cleanRing(ring, tol, digits) {
  const out = [];
  for (const [x, y] of simplify(ring, tol)) {
    const p = [roundTo(x, digits), roundTo(y, digits)];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (out.length >= 3 && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) {
    out.push(out[0]);
  }
  return out;
}

// rings 里第一个是外环，其余是洞，洞不能按面积过滤
function cleanPolygon(poly, tol, digits, minRing) {
  const rings = poly.map((r) => cleanRing(r, tol, digits));
  const keep = rings.filter((r, i) => r.length >= 4 && (i === 0 ? ringArea(r) > minRing : true));
  return keep.length && keep[0].length >= 4 ? keep : null;
}

function cleanGeometry(geometry, tol, digits, minRing) {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const out = polys.map((p) => cleanPolygon(p, tol, digits, minRing)).filter(Boolean);
  if (!out.length) return null;
  return { type: 'MultiPolygon', coordinates: out };
}

function bboxOf(features) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const f of features) {
    for (const poly of f.geometry.coordinates) {
      for (const [x, y] of poly[0]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return [minX, minY, maxX, maxY].map((n) => roundTo(n, 2));
}

const features = [];

// 中国各省：点一下能下钻到省内城市
const cn = JSON.parse(fs.readFileSync(SRC_CN, 'utf8'));
let cnCount = 0;
for (const f of cn.features) {
  const p = f.properties;
  const geometry = cleanGeometry(f.geometry, TOL.cn, 3, MIN_RING.cn);
  if (!geometry) continue;
  features.push({
    type: 'Feature',
    properties: {
      adcode: p.adcode,
      name: p.name,
      center: p.center,
      centroid: p.centroid,
    },
    geometry,
  });
  cnCount += 1;
}

// 马来西亚各州：点一下直接填表
const my = JSON.parse(fs.readFileSync(SRC_MY, 'utf8'));
let myCount = 0;
for (const f of my.features) {
  const p = f.properties;
  const geometry = cleanGeometry(f.geometry, TOL.my, 3, MIN_RING.my);
  if (!geometry) continue;
  features.push({
    type: 'Feature',
    properties: { name: p.name, en: p.en, cp: p.cp, my: true },
    geometry,
  });
  myCount += 1;
}

// 中间的国家：只做轮廓，不可提交
const world = JSON.parse(fs.readFileSync(SRC_WORLD, 'utf8'));
let contextCount = 0;
for (const f of world.features) {
  const key = f.properties.ADMIN;
  if (!CONTEXT[key]) continue;
  const geometry = cleanGeometry(f.geometry, TOL.world, 2, MIN_RING.world);
  if (!geometry) continue;
  features.push({
    type: 'Feature',
    properties: { name: CONTEXT[key], context: true },
    geometry,
  });
  contextCount += 1;
}

const out = { type: 'FeatureCollection', features };
fs.writeFileSync(OUT, JSON.stringify(out));

const size = fs.statSync(OUT).size;
const bbox = bboxOf(features);
console.log(`写出 ${OUT}`);
console.log(`  ${cnCount} 个省级 + ${myCount} 个州 + ${contextCount} 个国家，${(size / 1024).toFixed(0)} KB`);
console.log(`  范围 lng ${bbox[0]}~${bbox[2]}，lat ${bbox[1]}~${bbox[3]}`);
console.log(`  中心 [${roundTo((bbox[0] + bbox[2]) / 2, 1)}, ${roundTo((bbox[1] + bbox[3]) / 2, 1)}]`);
