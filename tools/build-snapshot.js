// 把整站打包成一个单独的 HTML：数据、照片、地图、ECharts 全部内嵌
// 用法：node tools/build-snapshot.js [数据目录] [输出文件] [日期] [--raw-photo]
//   --raw-photo  不压缩照片，直接内嵌原图（文件会大很多）

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

const RAW_PHOTOS = process.argv.includes('--raw-photo');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const snapshotDate = args[2] || '2026-11-16';
const dataDir = path.resolve(args[0] || path.join(ROOT, '..', '备份-2026-11-16'));
// 文件名必须是纯英文：部分手机浏览器遇到中文文件名会白屏
const outFile = path.resolve(args[1] || path.join(ROOT, '..', `campus-map-${snapshotDate}.html`));

const TMP_PHOTOS = path.join(__dirname, 'tmp', 'snapshot-photos');

const MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

const readText = (f) => fs.readFileSync(f, 'utf8');
const readJSON = (f) => JSON.parse(readText(f));
const scriptSafe = (s) => s.replace(/<\/(script)/gi, '<\\/$1');
const escHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// ---------- 1. 数据 ----------
const entries = readJSON(path.join(dataDir, 'data.json'));
if (!Array.isArray(entries)) throw new Error('data.json 不是数组');

// ---------- 2. 照片 ----------
const uploadsDir = path.join(dataDir, 'uploads');
const photoNames = [...new Set(entries.flatMap((e) => e.photos || []))];
const missing = photoNames.filter((n) => !fs.existsSync(path.join(uploadsDir, n)));

// 手机浏览器打开 18MB 单页会卡死，先缩到长边 1200、质量 82 再内嵌
function compressPhotos(names) {
  fs.rmSync(TMP_PHOTOS, { recursive: true, force: true });
  fs.mkdirSync(TMP_PHOTOS, { recursive: true });

  const ps = `
Add-Type -AssemblyName System.Drawing
$src = ${psQuote(uploadsDir)}
$dst = ${psQuote(TMP_PHOTOS)}
$max = 1200
$q = 82
$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$list = ${psQuote(names.join('|'))} -split '\\|'
foreach ($name in $list) {
  try {
    $img = [System.Drawing.Image]::FromFile((Join-Path $src $name))
    $long = [double]$img.Width
    if ($img.Height -gt $img.Width) { $long = [double]$img.Height }
    $scale = 1.0
    if ($long -gt $max) { $scale = $max / $long }
    $w = [int][Math]::Round([double]$img.Width * $scale)
    $h = [int][Math]::Round([double]$img.Height * $scale)
    if ($w -lt 1) { $w = 1 }
    if ($h -lt 1) { $h = 1 }
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($img, 0, 0, $w, $h)
    $p = New-Object System.Drawing.Imaging.EncoderParameters 1
    $p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$q)
    $bmp.Save((Join-Path $dst $name), $enc, $p)
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
  } catch { Write-Output ('FAILED ' + $name) }
}`;

  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('FAILED '))
    .map((l) => l.slice(7));
}

let failedCompress = [];
if (!RAW_PHOTOS) {
  const jpgs = photoNames.filter((n) => /\.jpe?g$/i.test(n) && fs.existsSync(path.join(uploadsDir, n)));
  if (jpgs.length) failedCompress = compressPhotos(jpgs);
}

const photos = {};
let embeddedBytes = 0;
for (const name of photoNames) {
  const small = path.join(TMP_PHOTOS, name);
  const file = fs.existsSync(small) ? small : path.join(uploadsDir, name);
  if (!fs.existsSync(file)) continue;
  const mime = MIME[path.extname(name).slice(1).toLowerCase()] || 'image/jpeg';
  const b64 = fs.readFileSync(file).toString('base64');
  embeddedBytes += b64.length;
  photos[name] = `data:${mime};base64,${b64}`;
}

// ---------- 3. 地图、城市、各省 ----------
const asia = readJSON(path.join(PUBLIC, 'data', 'asia.json'));
const cities = readJSON(path.join(PUBLIC, 'data', 'cities.json'));
const provinces = {};
const provDir = path.join(PUBLIC, 'data', 'provinces');
for (const name of fs.readdirSync(provDir)) {
  if (!name.endsWith('.json')) continue;
  provinces[name.replace(/\.json$/, '')] = readJSON(path.join(provDir, name));
}

// ---------- 4. 前端源码 ----------
const PHOTO_FROM = 'img.src = photoUrl(p);';
const PHOTO_TO = 'img.src = window.__photo ? window.__photo(p) : photoUrl(p);';

let app = readText(path.join(PUBLIC, 'app.js'));
if (!app.includes(PHOTO_FROM)) throw new Error('app.js 里没找到照片地址那一行，打包中止');
app = app.split(PHOTO_FROM).join(PHOTO_TO);

const css = readText(path.join(PUBLIC, 'style.css'));
const echarts = readText(path.join(PUBLIC, 'vendor-echarts.js'));
let html = readText(path.join(PUBLIC, 'index.html'));

// ---------- 5. 拼装 ----------
// < 全部转成 <：JSON 里等价，但 HTML 解析器不会把它误当成标签
const payload = JSON.stringify({ date: snapshotDate, entries, photos, asia, cities, provinces }).replace(
  /</g,
  '\\u003c'
);

const SHIM = `(function () {
  var S;
  try {
    S = JSON.parse(document.getElementById('snapshot-data').textContent);
  } catch (err) {
    document.body.innerHTML =
      '<pre style="padding:20px;font:14px/1.7 monospace;color:#96291e;white-space:pre-wrap">数据块读取失败：' +
      err + '</pre>';
    return;
  }
  window.__SNAPSHOT__ = S;
  window.__photo = function (name) { return S.photos[name] || ''; };

  function showError(text) {
    try {
      var box = document.getElementById('snap-error');
      if (!box) {
        box = document.createElement('div');
        box.id = 'snap-error';
        box.className = 'snap-error';
        document.body.appendChild(box);
      }
      box.textContent = String(text).slice(0, 800);
    } catch (e) {}
  }
  window.__snapError = showError;

  window.addEventListener('error', function (ev) {
    showError('脚本出错：' + (ev.message || ev.type) + (ev.lineno ? '（第 ' + ev.lineno + ' 行）' : ''));
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev.reason;
    showError('数据处理出错：' + ((r && r.message) || r));
  });

  // 不用 Response 构造器：部分手机浏览器里它不可用，会让整页空掉
  function reply(body, status) {
    var code = status || 200;
    return {
      ok: code >= 200 && code < 300,
      status: code,
      statusText: '',
      headers: { get: function () { return 'application/json'; } },
      json: function () { return Promise.resolve(body); },
      text: function () { return Promise.resolve(JSON.stringify(body)); },
    };
  }

  var BLOCKED = '这是离线保存版，只能浏览，不能提交或点赞';

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var method = ((init && init.method) || 'GET').toUpperCase();
    if (method !== 'GET') return Promise.resolve(reply({ error: BLOCKED }, 403));

    var clean = url.split('?')[0].replace(/^\\.\\//, '').replace(/^\\//, '');
    if (clean === 'api/entries') return Promise.resolve(reply(S.entries));
    if (clean === 'data/asia.json') return Promise.resolve(reply(S.asia));
    if (clean === 'data/cities.json') return Promise.resolve(reply(S.cities));
    var m = clean.match(/^data\\/provinces\\/(\\d+)\\.json$/);
    if (m && S.provinces[m[1]]) return Promise.resolve(reply(S.provinces[m[1]]));
    return Promise.resolve(reply({ error: '离线版没有这个文件：' + url }, 404));
  };

  // 12 秒还没出列表就把原因显示出来，方便贴给开发者看
  setTimeout(function () {
    if (!document.querySelector('#entriesList .entry')) {
      showError(
        '过了 12 秒还没显示同学列表（数据共 ' + S.entries.length +
        ' 条）。可能是这个浏览器不允许本地网页运行脚本，换电脑上的 Chrome / Edge 打开试试。'
      );
    }
  }, 12000);
})();`;

const OVERRIDE = `(function () {
  var S = window.__SNAPSHOT__;
  window.openForm = function () {
    if (typeof toast === 'function') toast('这是离线保存版，不能新增坐标');
  };
  var title = document.querySelector('.list-title');
  if (title && title.parentNode) {
    var note = document.createElement('p');
    note.className = 'snapshot-note';
    note.textContent =
      '离线保存版 · 收录 ' + S.entries.length + ' 位同学（' + S.date + ' 的数据）。可搜索、可测距，不能提交或点赞。';
    title.parentNode.insertBefore(note, title);
  }
})();`;

const NOSCRIPT_LIST = entries
  .map((e) => {
    const place = [e.province, e.city].filter(Boolean).join(' · ');
    return (
      '<li><strong>' +
      escHtml(e.name) +
      '</strong> · ' +
      escHtml(e.university || '') +
      (place ? ' · ' + escHtml(place) : '') +
      (e.story ? '<br><span class="ns-story">' + escHtml(e.story) + '</span>' : '') +
      '</li>'
    );
  })
  .join('');

const NOSCRIPT =
  `<noscript><div class="ns-panel"><h1>我们的大学地图 · ${snapshotDate}</h1>` +
  '<p>这个浏览器没有运行网页脚本，只能看文字版。用电脑上的 Chrome / Edge 双击这个文件，就能看到地图和照片。</p>' +
  `<ol>${NOSCRIPT_LIST}</ol></div></noscript>`;

const EXTRA_CSS = `
.snapshot-note {
  margin: 12px 0 0;
  padding: 8px 12px;
  background: rgba(185, 58, 44, 0.07);
  border-left: 3px solid var(--seal);
  border-radius: 0 6px 6px 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--ink-2);
}

.snap-error {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 9999;
  padding: 10px 14px;
  background: #3a1f1a;
  color: #ffd9d2;
  font: 12px/1.7 monospace;
  white-space: pre-wrap;
}

.ns-panel {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  overflow: auto;
  z-index: 10000;
  padding: 24px 20px 60px;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--sans);
  line-height: 1.8;
}
.ns-panel h1 { font-family: var(--serif); font-size: 20px; margin: 0 0 8px; }
.ns-panel p { margin: 0 0 16px; font-size: 13px; color: var(--ink-2); }
.ns-panel ol { margin: 0; padding-left: 20px; font-size: 14px; }
.ns-panel li { margin-bottom: 12px; }
.ns-story { font-size: 13px; color: var(--ink-2); }`;

const steps = [
  ['<body>', `<body>\n${NOSCRIPT}`],
  ['<link rel="stylesheet" href="style.css">', `<style>${css}${EXTRA_CSS}\n</style>`],
  [
    '<script src="/vendor/echarts.js"></script>',
    `<script id="snapshot-data" type="application/json">${payload}</script>\n` +
      `<script>${SHIM}</script>\n` +
      `<script>${scriptSafe(echarts)}</script>`,
  ],
  [
    '<script src="app.js"></script>',
    `<script>${scriptSafe(app)}</script>\n<script>${OVERRIDE}</script>`,
  ],
];

for (const [from, to] of steps) {
  if (!html.includes(from)) throw new Error(`index.html 里没找到：${from}`);
  html = html.replace(from, to);
}
html = html.replace(
  '<title>我们的大学地图</title>',
  `<title>我们的大学地图 · ${snapshotDate} 离线保存版</title>`
);

fs.writeFileSync(outFile, html);

// ---------- 6. 汇报 ----------
const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
console.log('输出文件：' + outFile);
console.log('文件大小：' + mb(Buffer.byteLength(html)));
console.log(
  '收录：' + entries.length + ' 位同学 / ' +
  new Set(entries.map((e) => e.city)).size + ' 个城市 / ' +
  entries.reduce((n, e) => n + (e.comments || []).length, 0) + ' 条留言'
);
console.log(
  '照片：内嵌 ' + Object.keys(photos).length + ' 张，' + mb(embeddedBytes) +
  '，缺失 ' + missing.length + ' 张' + (RAW_PHOTOS ? '（原图）' : '（长边 1200）')
);
if (missing.length) console.log('缺失清单：' + missing.join(', '));
if (failedCompress.length) console.log('压缩失败（用原图代替）：' + failedCompress.join(', '));
console.log('地图：asia.json + ' + Object.keys(provinces).length + ' 个省/州 + cities.json');
