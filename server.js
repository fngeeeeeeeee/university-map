const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'data.json');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const ROOMS_FILE = path.join(ROOT, 'rooms.json');
const ROOMS_DIR = path.join(ROOT, 'rooms');
const SECRET_FILE = path.join(ROOT, 'room-secret.txt');
const ROOM_ADMIN_FILE = path.join(ROOT, 'room-admin-code.txt');
// 管理员口令：删除公开记录时使用。可直接改这里，或启动前设置环境变量 ADMIN_CODE。
const ADMIN_CODE = process.env.ADMIN_CODE || 'admin123';
if (!process.env.ADMIN_CODE) {
  console.warn('  ⚠ 正在使用内置默认管理口令，删记录的口令等于公开的秘密：请用环境变量 ADMIN_CODE 覆盖后再上线。');
}
const MAX_PHOTOS = 3;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const TOKEN_TTL_SEC = 30 * 24 * 3600;

const ROOM_ID_RE = /^[0-9a-f]{16}$/;
const PHOTO_RE = /^[0-9a-f]{12}-\d{1,3}\.(?:jpg|png)$/;

/* ---------------- 数据仓库：公开房间一份，每个私密房间一份 ---------------- */

function createStore(dataFile, uploadDir) {
  fs.mkdirSync(uploadDir, { recursive: true });
  if (!fs.existsSync(dataFile)) fs.writeFileSync(dataFile, '[]');

  let items;
  try {
    items = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    if (!Array.isArray(items)) throw new Error('不是数组');
  } catch (err) {
    const backup = `${dataFile}.broken-${Date.now()}`;
    try {
      fs.copyFileSync(dataFile, backup);
    } catch {}
    console.error(`${dataFile} 读取失败，已备份到 ${backup}`);
    items = [];
  }

  const store = {
    items,
    uploadDir,
    save() {
      const tmp = dataFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(store.items, null, 2), 'utf8');
      fs.renameSync(tmp, dataFile);
    },
  };
  return store;
}

const publicStore = createStore(DATA_FILE, UPLOAD_DIR);
const roomStores = new Map();

function roomStore(id) {
  if (roomStores.has(id)) return roomStores.get(id);
  const dir = path.join(ROOMS_DIR, id);
  const store = createStore(path.join(dir, 'data.json'), path.join(dir, 'uploads'));
  roomStores.set(id, store);
  return store;
}

/* ---------------- 房间清单 ---------------- */

fs.mkdirSync(ROOMS_DIR, { recursive: true });

function readRooms() {
  if (!fs.existsSync(ROOMS_FILE)) {
    fs.writeFileSync(ROOMS_FILE, '[]');
    return [];
  }
  let list;
  try {
    list = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
    if (!Array.isArray(list)) throw new Error('rooms.json 不是数组');
  } catch (err) {
    // 房间清单坏了就没法判断谁能进哪个房间，宁可停下也不要猜
    const backup = `${ROOMS_FILE}.broken-${Date.now()}`;
    try {
      fs.copyFileSync(ROOMS_FILE, backup);
    } catch {}
    console.error(`rooms.json 读取失败，已备份到 ${backup}，请修复后重启`);
    process.exit(1);
  }
  return list
    .filter((r) => r && ROOM_ID_RE.test(r.id) && typeof r.hash === 'string')
    .map((r) => ({ ...r, tokenVersion: Number(r.tokenVersion) || 1 }));
}

let rooms = readRooms();

function saveRooms() {
  const tmp = ROOMS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rooms, null, 2), 'utf8');
  fs.renameSync(tmp, ROOMS_FILE);
}

/* ---------------- 密钥与口令：不进源码，只存在服务器本地 ---------------- */

function readOrCreateSecret(file, bytes) {
  if (fs.existsSync(file)) {
    const value = fs.readFileSync(file, 'utf8').trim();
    if (value) return value;
  }
  const value = crypto.randomBytes(bytes).toString('hex');
  fs.writeFileSync(file, value, { mode: 0o600 });
  return value;
}

const ROOM_SECRET = process.env.ROOM_SECRET || readOrCreateSecret(SECRET_FILE, 32);
const ROOM_ADMIN_CODE = process.env.ROOM_ADMIN_CODE || readOrCreateSecret(ROOM_ADMIN_FILE, 12);

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const roomName = (v) => str(v, 30).replace(/[\u0000-\u001f\u007f]/g, '').trim();

function safeEqual(a, b) {
  const x = Buffer.from(String(a == null ? '' : a), 'utf8');
  const y = Buffer.from(String(b == null ? '' : b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const hashPassword = (password, salt) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 32, (err, key) => (err ? reject(err) : resolve(key)));
  });

function issueToken(room) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC;
  const payload = `${room.id}.${room.tokenVersion}.${exp}`;
  const sig = crypto.createHmac('sha256', ROOM_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const p = token.split('.');
  if (p.length !== 4) return null;
  const [id, ver, exp, sig] = p;
  if (!ROOM_ID_RE.test(id) || !/^\d{1,9}$/.test(ver) || !/^\d{1,12}$/.test(exp)) return null;
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return null;
  const room = rooms.find((r) => r.id === id);
  if (!room || Number(ver) !== room.tokenVersion) return null;
  const want = crypto.createHmac('sha256', ROOM_SECRET).update(`${id}.${ver}.${exp}`).digest('hex');
  return safeEqual(want, sig) ? room : null;
}

// 没有 x-room-token 才是公开数据；带了但不合法一律 401，绝不回退公开
function storeFor(req, res) {
  const token = req.get('x-room-token');
  if (token === undefined) return publicStore;
  const room = verifyToken(token);
  if (!room) {
    res.status(401).json({ error: '房间已锁定，请重新输入密码', code: 'ROOM_LOCKED' });
    return null;
  }
  return roomStore(room.id);
}

function requireStore(req, res, next) {
  const store = storeFor(req, res);
  if (!store) return;
  req.store = store;
  res.set('X-Data-Scope', store === publicStore ? 'public' : 'room');
  next();
}

function canDelete(req, store) {
  return store === publicStore
    ? safeEqual(req.get('x-admin-code'), ADMIN_CODE)
    : safeEqual(req.get('x-room-admin'), ROOM_ADMIN_CODE);
}

// 点赞用浏览器本地生成的匿名 id 来去重，服务端只存 id，不存任何身份信息
const voterOf = (req) => str(req.get('x-voter-id'), 32);

function publicComment(c, voter) {
  const likedBy = Array.isArray(c.likedBy) ? c.likedBy : [];
  return {
    ...c,
    likes: likedBy.length,
    liked: Boolean(voter) && likedBy.includes(voter),
    likedBy: undefined,
  };
}

// 对外不暴露 likedBy 里的匿名 id，只给出数量和"我赞过没有"
function publicEntry(entry, voter) {
  const likedBy = Array.isArray(entry.likedBy) ? entry.likedBy : [];
  return {
    ...entry,
    likes: likedBy.length,
    liked: Boolean(voter) && likedBy.includes(voter),
    likedBy: undefined,
    comments: (Array.isArray(entry.comments) ? entry.comments : []).map((c) => publicComment(c, voter)),
  };
}

function toggleLike(holder, voter) {
  if (!Array.isArray(holder.likedBy)) holder.likedBy = [];
  const i = holder.likedBy.indexOf(voter);
  if (i === -1) holder.likedBy.push(voter);
  else holder.likedBy.splice(i, 1);
  return { likes: holder.likedBy.length, liked: i === -1 };
}

/* ---------------- 压缩 ---------------- */

const COMPRESSIBLE = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/i;
const PHOTO_PATH = /^\/(?:uploads\/|rooms\/[^/]+\/uploads\/)/;

// 把文本类响应 gzip 压缩后再发出去；图片等已经是压缩格式的不碰
app.use((req, res, next) => {
  // 照片不能进这个缓冲：大图会整张读进内存
  if (PHOTO_PATH.test(req.path)) return next();
  if (!/\bgzip\b/i.test(req.headers['accept-encoding'] || '')) return next();

  const chunks = [];
  const rawWrite = res.write;
  const rawEnd = res.end;

  res.write = function (chunk, encoding) {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
    return true;
  };
  res.end = function (chunk, encoding) {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
    const body = Buffer.concat(chunks);
    const type = String(res.getHeader('Content-Type') || '');
    const skip =
      body.length < 1024 ||
      res.statusCode === 204 ||
      res.statusCode === 304 ||
      res.getHeader('Content-Encoding') ||
      !COMPRESSIBLE.test(type);
    res.removeHeader('Content-Length');
    if (skip) {
      if (body.length) res.setHeader('Content-Length', body.length);
      return rawEnd.call(this, body);
    }
    zlib.gzip(body, (err, packed) => {
      if (err || !packed) {
        res.setHeader('Content-Length', body.length);
        return rawEnd.call(this, body);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.append('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', packed.length);
      rawEnd.call(this, packed);
    });
  };
  next();
});

app.use(express.json({ limit: '30mb' }));

// 同一个 URL 会因请求头不同返回不同内容，不能让浏览器或中间层缓存
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.append('Vary', 'x-room-token');
  res.append('Vary', 'x-voter-id');
  next();
});

app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));
app.use('/vendor/echarts.js', (req, res) => {
  res.sendFile(path.join(ROOT, 'public', 'vendor-echarts.js'));
});

/* ---------------- 房间照片 ---------------- */

app.get('/rooms/:id/uploads/:file', (req, res) => {
  const { id, file } = req.params;
  const token = typeof req.query.t === 'string' ? req.query.t : '';
  const room = verifyToken(token);
  if (!ROOM_ID_RE.test(id) || !room || room.id !== id) {
    return res.status(401).json({ error: '房间已锁定' });
  }
  if (!PHOTO_RE.test(file)) return res.status(404).json({ error: '没有找到这张照片' });

  const dir = path.resolve(ROOMS_DIR, id, 'uploads');
  const full = path.resolve(dir, file);
  if (full !== path.join(dir, file) || !fs.existsSync(full)) {
    return res.status(404).json({ error: '没有找到这张照片' });
  }
  res.sendFile(
    full,
    {
      cacheControl: false,
      etag: false,
      lastModified: false,
      headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
    },
    (err) => {
      if (err && !res.headersSent) res.status(404).end();
    }
  );
});

/* ---------------- 房间接口 ---------------- */

app.get('/api/rooms', (req, res) => {
  res.json(rooms.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt })));
});

app.post('/api/rooms', async (req, res) => {
  if (!safeEqual(req.get('x-room-admin'), ROOM_ADMIN_CODE)) {
    return res.status(403).json({ error: '建房口令不对' });
  }
  const b = req.body || {};
  const name = roomName(b.name);
  const password = typeof b.password === 'string' ? b.password : '';
  if (!name) return res.status(400).json({ error: '请填写房间名称' });
  if (password.length < 6 || password.length > 128) {
    return res.status(400).json({ error: '房间密码要 6–128 个字符' });
  }

  let id;
  do {
    id = crypto.randomBytes(8).toString('hex');
  } while (rooms.some((r) => r.id === id));

  const salt = crypto.randomBytes(16);
  const hash = (await hashPassword(password, salt)).toString('hex');
  const dir = path.join(ROOMS_DIR, id);
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  if (!fs.existsSync(path.join(dir, 'data.json'))) fs.writeFileSync(path.join(dir, 'data.json'), '[]');

  const room = {
    id,
    name,
    salt: salt.toString('hex'),
    hash,
    tokenVersion: 1,
    createdAt: new Date().toISOString(),
  };
  rooms.push(room);
  saveRooms();
  roomStore(id);

  res.status(201).json({ id, name, createdAt: room.createdAt, token: issueToken(room) });
});

// 输错密码的频率限制，按 IP + 房间计
function makeAttemptLimiter(windowMs) {
  const hits = new Map();
  return (key, limit) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
}

const unlockAllowed = makeAttemptLimiter(10 * 60 * 1000);

app.post('/api/rooms/:id/unlock', async (req, res) => {
  const room = rooms.find((r) => r.id === String(req.params.id));
  if (!room) return res.status(401).json({ error: '房间密码不对' });
  if (!unlockAllowed(`${req.ip}:${room.id}`, 10)) {
    return res.status(429).json({ error: '试试次数太多了，10 分钟后再试' });
  }

  const b = req.body || {};
  const password = typeof b.password === 'string' ? b.password : '';
  const versionAtStart = room.tokenVersion;
  const got = await hashPassword(password, Buffer.from(room.salt, 'hex'));
  const saved = Buffer.from(room.hash, 'hex');
  const ok = saved.length === got.length && crypto.timingSafeEqual(saved, got);
  if (!ok) return res.status(401).json({ error: '房间密码不对' });

  // scrypt 是异步的，等它算完期间密码可能已被改掉
  const again = rooms.find((r) => r.id === room.id);
  if (!again || again.tokenVersion !== versionAtStart) {
    return res.status(409).json({ error: '房间密码刚被改过，请重新输入' });
  }
  res.json({ id: again.id, name: again.name, createdAt: again.createdAt, token: issueToken(again) });
});

app.patch('/api/rooms/:id', async (req, res) => {
  if (!safeEqual(req.get('x-room-admin'), ROOM_ADMIN_CODE)) {
    return res.status(403).json({ error: '建房口令不对' });
  }
  const room = rooms.find((r) => r.id === String(req.params.id));
  if (!room) return res.status(404).json({ error: '没有找到这个房间' });

  const b = req.body || {};
  if (typeof b.name === 'string') {
    const name = roomName(b.name);
    if (!name) return res.status(400).json({ error: '房间名称不能为空' });
    room.name = name;
  }
  if (typeof b.password === 'string') {
    if (b.password.length < 6 || b.password.length > 128) {
      return res.status(400).json({ error: '房间密码要 6–128 个字符' });
    }
    const salt = crypto.randomBytes(16);
    room.salt = salt.toString('hex');
    room.hash = (await hashPassword(b.password, salt)).toString('hex');
    room.tokenVersion += 1;
  }
  saveRooms();
  res.json({ id: room.id, name: room.name, createdAt: room.createdAt, tokenVersion: room.tokenVersion });
});

app.delete('/api/rooms/:id', (req, res) => {
  if (!safeEqual(req.get('x-room-admin'), ROOM_ADMIN_CODE)) {
    return res.status(403).json({ error: '建房口令不对' });
  }
  const id = String(req.params.id);
  const idx = rooms.findIndex((r) => r.id === id);
  if (idx === -1) return res.status(404).json({ error: '没有找到这个房间' });

  rooms.splice(idx, 1);
  saveRooms();
  roomStores.delete(id);
  fs.rm(path.join(ROOMS_DIR, id), { recursive: true, force: true }, () => {});
  res.json({ ok: true });
});

/* ---------------- 记录、留言、点赞（公开与房间共用同一组路径） ---------------- */

app.use('/api/entries', requireStore);

app.get('/api/entries', (req, res) => {
  const voter = voterOf(req);
  res.json(req.store.items.map((e) => publicEntry(e, voter)));
});

app.post('/api/entries', (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 30);
  const university = str(b.university, 60);
  const city = str(b.city, 30);
  const campus = str(b.campus, 30);
  const province = str(b.province, 20);
  const story = str(b.story, 1000);
  const lng = Number(b.lng);
  const lat = Number(b.lat);

  if (!name) return res.status(400).json({ error: '请填写你的名字' });
  if (!university) return res.status(400).json({ error: '请填写大学名称' });
  if (!province) return res.status(400).json({ error: '请选择你所在的省份' });
  if (!city) return res.status(400).json({ error: '请选择你所在的城市' });
  // 纬度下限放到 0，是为了容纳马来西亚（最南约 0.85°N）
  if (!(lng >= 73 && lng <= 136 && lat >= 0 && lat <= 54)) {
    return res.status(400).json({ error: '地图位置无效，请重新点选' });
  }

  const rawPhotos = Array.isArray(b.photos) ? b.photos.slice(0, MAX_PHOTOS) : [];
  const decoded = [];
  for (const photo of rawPhotos) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(photo);
    if (!m) return res.status(400).json({ error: '照片格式不支持，请换一张' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > MAX_PHOTO_BYTES) return res.status(400).json({ error: '单张照片太大（超过 6MB）' });
    decoded.push({ buf, ext: m[1] === 'png' ? 'png' : 'jpg' });
  }

  const id = crypto.randomBytes(6).toString('hex');
  const photos = decoded.map((p, i) => {
    const filename = `${id}-${i + 1}.${p.ext}`;
    fs.writeFileSync(path.join(req.store.uploadDir, filename), p.buf);
    return filename;
  });

  const entry = {
    id,
    name,
    university,
    city,
    campus,
    province,
    story,
    lng,
    lat,
    photos,
    createdAt: new Date().toISOString(),
  };
  req.store.items.push(entry);
  req.store.save();
  res.json(publicEntry(entry, voterOf(req)));
});

app.delete('/api/entries/:id', (req, res) => {
  if (!canDelete(req, req.store)) {
    return res.status(403).json({ error: '口令不对，删不了' });
  }
  const idx = req.store.items.findIndex((e) => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: '没有找到这条记录' });
  const [removed] = req.store.items.splice(idx, 1);
  req.store.save();
  for (const p of removed.photos || []) {
    // 文件名先过正则：data.json 万一被手改过，也不能拿它去删别的文件
    if (typeof p === 'string' && PHOTO_RE.test(p)) {
      fs.rm(path.join(req.store.uploadDir, p), { force: true }, () => {});
    }
  }
  res.json({ ok: true });
});

// 匿名互动没有任何身份门槛，按 IP 限制频率，避免被刷
function makeLimiter(limit) {
  const hits = new Map();
  return (ip) => {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < 60 * 1000);
    if (recent.length >= limit) {
      hits.set(ip, recent);
      return false;
    }
    recent.push(now);
    hits.set(ip, recent);
    return true;
  };
}

const commentAllowed = makeLimiter(5);
const likeAllowed = makeLimiter(60);

app.post('/api/entries/:id/comments', (req, res) => {
  const entry = req.store.items.find((e) => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: '没有找到这条记录' });

  const text = str((req.body || {}).text, 200);
  if (!text) return res.status(400).json({ error: '评论不能为空' });
  if (!commentAllowed(req.ip)) return res.status(429).json({ error: '发得太快了，慢一点' });

  if (!Array.isArray(entry.comments)) entry.comments = [];
  const comment = {
    id: crypto.randomBytes(4).toString('hex'),
    text,
    createdAt: new Date().toISOString(),
    likedBy: [],
  };
  entry.comments.push(comment);
  req.store.save();
  res.json(publicComment(comment, voterOf(req)));
});

app.delete('/api/entries/:id/comments/:commentId', (req, res) => {
  if (!canDelete(req, req.store)) {
    return res.status(403).json({ error: '口令不对，删不了' });
  }
  const entry = req.store.items.find((e) => e.id === req.params.id);
  const idx = Array.isArray(entry && entry.comments)
    ? entry.comments.findIndex((c) => c.id === req.params.commentId)
    : -1;
  if (idx === -1) return res.status(404).json({ error: '没有找到这条评论' });
  entry.comments.splice(idx, 1);
  req.store.save();
  res.json({ ok: true });
});

app.post('/api/entries/:id/like', (req, res) => {
  const voter = voterOf(req);
  if (!voter) return res.status(400).json({ error: '浏览器标识缺失，刷新页面再试' });
  if (!likeAllowed(req.ip)) return res.status(429).json({ error: '点得太快了，慢一点' });

  const entry = req.store.items.find((e) => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: '没有找到这条记录' });

  const result = toggleLike(entry, voter);
  req.store.save();
  res.json(result);
});

app.post('/api/entries/:id/comments/:commentId/like', (req, res) => {
  const voter = voterOf(req);
  if (!voter) return res.status(400).json({ error: '浏览器标识缺失，刷新页面再试' });
  if (!likeAllowed(req.ip)) return res.status(429).json({ error: '点得太快了，慢一点' });

  const entry = req.store.items.find((e) => e.id === req.params.id);
  const comment = Array.isArray(entry && entry.comments)
    ? entry.comments.find((c) => c.id === req.params.commentId)
    : null;
  if (!comment) return res.status(404).json({ error: '没有找到这条留言' });

  const result = toggleLike(comment, voter);
  req.store.save();
  res.json(result);
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error(err);
  const status = err && err.status >= 400 && err.status < 600 ? err.status : 500;
  res.status(status).json({ error: status === 500 ? '服务器出错了，请稍后再试' : String(err.message || '请求有误') });
});

function lanAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

app.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  网站已启动：');
  console.log(`    本机访问    http://localhost:${PORT}`);
  const ip = lanAddress();
  if (ip) console.log(`    同一WiFi手机 http://${ip}:${PORT}`);
  console.log('');
  console.log(`  私密房间：${rooms.length} 个；建房口令在 ${ROOM_ADMIN_FILE}`);
  console.log('');
  console.log('  按 Ctrl+C 停止');
  console.log('');
});
