// 从全国地图与各省地图数据生成「省份 → 城市」索引：node tools/build-cities.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'public', 'data');
const LEAF = new Set(['110000', '120000', '310000', '500000', '810000', '820000', '710000']);

const national = JSON.parse(fs.readFileSync(path.join(DATA, 'china.json'), 'utf8'));
const out = {};

for (const f of national.features) {
  const p = f.properties;
  if (!p || !p.name || !p.adcode) continue;
  const provinceCenter = p.centroid || p.center;

  if (LEAF.has(p.adcode)) {
    out[p.name] = [{ name: p.name, center: provinceCenter }];
    continue;
  }

  const file = path.join(DATA, 'provinces', `${p.adcode}.json`);
  if (!fs.existsSync(file)) {
    out[p.name] = [{ name: p.name, center: provinceCenter }];
    continue;
  }

  const geo = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cities = [];
  for (const cf of geo.features) {
    const cp = cf.properties;
    if (!cp || !cp.name) continue;
    const center = cp.centroid || cp.center;
    if (!center) continue;
    cities.push({ name: cp.name, center });
  }
  out[p.name] = cities.length ? cities : [{ name: p.name, center: provinceCenter }];
}

fs.writeFileSync(path.join(DATA, 'cities.json'), JSON.stringify(out), 'utf8');
const count = Object.values(out).reduce((n, list) => n + list.length, 0);
console.log(`生成完成：${Object.keys(out).length} 个省份，${count} 个城市`);
