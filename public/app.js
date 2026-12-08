const $ = (sel) => document.querySelector(sel);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 点赞去重靠这个浏览器本地 id；换浏览器或清缓存会被当成新的人
const VOTER = (() => {
  const KEY = 'map-voter';
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return saved;
  } catch {}
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    localStorage.setItem(KEY, id);
  } catch {}
  return id;
})();

// 离线单文件版没有服务器，房间功能整个不出现
const OFFLINE = Boolean(window.__SNAPSHOT__);
const ROOM_KEY = 'map-room';
let pendingRoom = null;

const LEAF = new Set(['110000', '120000', '310000', '500000', '810000', '820000', '710000']);

const MALAYSIA = '马来西亚';
// 整张图的范围：西到中国西部，东到印尼东部，南到爪哇
const ASIA_VIEW = { center: [107.3, 21.6], zoom: 1 };
// 手机屏幕窄，放大一点刚好铺满；桌面上再大一点，把左右空白填掉
const asiaZoom = () => (window.matchMedia('(max-width: 900px)').matches ? 1.15 : 1.2);

// 海南省的边界数据包含南海诸岛，显示时聚焦主岛
const HAINAN_VIEW = {
  adcode: '460000',
  boundingCoords: [[108.3, 20.6], [111.5, 17.8]],
  center: [109.9, 19.2],
};

const state = {
  entries: [],
  provinces: [],
  malaysia: new Set(),
  contextRegions: [],
  cities: {},
  positions: new Map(),
  chart: null,
  view: { level: 'country', province: null, adcode: null, center: null },
  clicked: null,
  photos: [],
  term: '',
  mapCache: new Map(),
  measure: { active: false, ids: [] },
  room: null,
  loadSeq: 0,
};

const form = $('#entryForm');
const provinceSelect = $('#provinceSelect');
const citySelect = $('#citySelect');
const photoInput = $('#photoInput');
const previews = $('#previews');
const submitBtn = $('#submitBtn');
const locationLabel = $('#locationLabel');

init();

async function init() {
  bindEvents();
  bindRoomEvents();
  if (!OFFLINE) {
    const saved = readRoomSession();
    if (saved) state.room = saved;
  }
  try {
    await Promise.all([loadEntries(), loadMap(), loadCities()]);
  } catch (err) {
    console.error(err);
    toast('地图数据加载失败，请刷新页面重试');
    return;
  }
  render();
  syncRoomBanner();
}

/* ---------------- 数据 ---------------- */

async function loadEntries() {
  const seq = ++state.loadSeq;
  const wasRoom = Boolean(state.room);
  let res = await apiFetch('/api/entries', { headers: { 'x-voter-id': VOTER } });
  // 令牌过期或被改了密码：自动退回公开地图，别把人卡在空页面上
  if (res.status === 401 && wasRoom) {
    res = await apiFetch('/api/entries', { headers: { 'x-voter-id': VOTER } });
  }
  if (!res.ok) throw new Error('读取数据失败');
  const data = await res.json();
  if (seq !== state.loadSeq) return;
  if (state.room && res.headers.get('x-data-scope') === 'public') {
    throw new Error('房间上下文丢失，请重新进入房间');
  }
  state.entries = data;
}

async function loadCities() {
  const res = await fetch('data/cities.json');
  if (!res.ok) throw new Error('读取城市数据失败');
  state.cities = await res.json();
}

async function loadMap() {
  const res = await fetch('data/asia.json');
  if (!res.ok) throw new Error('读取地图失败');
  const geo = await res.json();

  state.provinces = geo.features
    .filter((f) => f.properties && f.properties.adcode)
    .map((f) => {
      const p = f.properties;
      return { name: p.name, adcode: String(p.adcode), center: p.centroid || p.center };
    });

  state.malaysia = new Set(
    geo.features.filter((f) => f.properties && f.properties.my).map((f) => f.properties.name)
  );

  // 周边的国家只是背景，画得淡一些，也不承载数据
  state.contextRegions = geo.features
    .filter((f) => f.properties && f.properties.context)
    .map((f) => ({
      name: f.properties.name,
      itemStyle: { areaColor: '#f1efe6', borderColor: '#d9d7cb', borderWidth: 0.6 },
    }));

  echarts.registerMap('asia', geo);

  state.chart = echarts.init($('#chart'), null, { renderer: 'canvas' });
  state.chart.setOption(optionFor('asia', ASIA_VIEW.center, asiaZoom()));

  state.chart.on('click', onChartClick);
  new ResizeObserver(() => state.chart.resize()).observe($('#chart'));

  for (const p of state.provinces) {
    const opt = document.createElement('option');
    opt.value = p.name;
    opt.textContent = p.name;
    provinceSelect.appendChild(opt);
  }

  const myOpt = document.createElement('option');
  myOpt.value = MALAYSIA;
  myOpt.textContent = MALAYSIA;
  provinceSelect.appendChild(myOpt);
}

function optionFor(mapName, center, zoom) {
  return {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'item',
      backgroundColor: '#f9f8f2',
      borderColor: '#c3d0c2',
      borderWidth: 1,
      padding: [9, 13],
      textStyle: { color: '#1d332d', fontSize: 13, fontFamily: 'sans-serif' },
      extraCssText: 'border-radius:8px;box-shadow:0 14px 30px -18px rgba(29,51,45,.55);',
      formatter: (p) => {
        if (p.componentType === 'series') {
          return `<strong>${esc(p.data.name)}</strong><br><span style="color:#4a6159">${esc(
            p.data.university
          )}</span>`;
        }
        const count = areaCount(p.name);
        if (!count) return esc(p.name || '');
        return `${esc(p.name)}<br><span style="color:#4a6159">${count} 位同学在这里</span>`;
      },
    },
    geo: {
      map: mapName,
      regions: mapName === 'asia' ? state.contextRegions : [],
      // 这张图从中国一直画到爪哇，南北跨度大；0.9 约等于这一带的纬度比例，看着不别扭
      aspectScale: mapName === 'asia' ? 0.9 : undefined,
      roam: true,
      zoom,
      center,
      scaleLimit: { min: 0.8, max: 8 },
      itemStyle: {
        areaColor: '#dce7d7',
        borderColor: '#b0c4ac',
        borderWidth: 1,
      },
      emphasis: {
        itemStyle: { areaColor: '#c6dac0', borderColor: '#b93a2c', borderWidth: 1.2 },
        label: { show: true, color: '#1d332d', fontSize: 12 },
      },
      select: { disabled: true },
      label: { show: false },
    },
    series: [
      {
        name: '同学',
        type: 'scatter',
        coordinateSystem: 'geo',
        symbol: 'circle',
        symbolSize: 13,
        itemStyle: {
          color: '#b93a2c',
          borderColor: '#f9f8f2',
          borderWidth: 2,
          shadowBlur: 10,
          shadowColor: 'rgba(29,51,45,.35)',
          shadowOffsetY: 2,
        },
        emphasis: { scale: 1.8 },
        z: 5,
        data: [],
      },
      {
        id: 'measure',
        name: '测距',
        type: 'lines',
        coordinateSystem: 'geo',
        silent: true,
        z: 4,
        lineStyle: { color: '#b93a2c', width: 2, opacity: 0.9, type: 'dashed', curveness: 0 },
        label: {
          show: true,
          position: 'middle',
          formatter: (p) => p.data.kmText || '',
          color: '#fdf6ec',
          backgroundColor: '#b93a2c',
          borderColor: '#f9f8f2',
          borderWidth: 1,
          borderRadius: 999,
          padding: [4, 9],
          fontSize: 12,
          fontWeight: 600,
        },
        data: [],
      },
    ],
  };
}

function applyMap(mapName, center, zoom, extra = {}) {
  state.chart.clear();
  const option = optionFor(mapName, center, zoom);
  Object.assign(option.geo, extra);
  state.chart.setOption(option);
}

function areaCount(name) {
  if (!name) return 0;
  if (state.view.level === 'country') {
    if (state.malaysia.has(name)) {
      return state.entries.filter((e) => e.province === MALAYSIA && e.city === name).length;
    }
    return state.entries.filter((e) => e.province === name).length;
  }
  return state.entries.filter((e) => e.province === state.view.province && e.city === name).length;
}

/* ---------------- 两级地图 ---------------- */

async function onChartClick(p) {
  if (state.measure.active) {
    if (p.componentType === 'series' && p.data && p.data.entryId) measurePick(p.data.entryId);
    else toast('测距模式：点两个红点，或点右侧同学');
    return;
  }
  if (p.componentType === 'series') {
    const id = p.data && p.data.entryId;
    if (id) openDetail(id);
    return;
  }
  if (p.componentType !== 'geo' || !p.name) return;

  const ev = p.event || {};
  const coord = state.chart.convertFromPixel({ geoIndex: 0 }, [ev.offsetX, ev.offsetY]);
  if (!coord) return;

  if (state.view.level === 'country') {
    if (state.malaysia.has(p.name)) {
      openForm({ province: MALAYSIA, city: p.name, lng: coord[0], lat: coord[1] });
      return;
    }
    const meta = state.provinces.find((x) => x.name === p.name);
    if (!meta) {
      // 周边的国家只是画个大概位置，不能在上面提交
      toast('周边的国家只作示意，暂时只收录中国和马来西亚');
      return;
    }
    if (LEAF.has(meta.adcode)) {
      openForm({ province: meta.name, city: meta.name, lng: coord[0], lat: coord[1] });
    } else {
      await drillTo(meta);
    }
    return;
  }

  openForm({ province: state.view.province, city: p.name, lng: coord[0], lat: coord[1] });
}

async function drillTo(meta) {
  try {
    const geo = await getProvinceGeo(meta.adcode);
    if (!geo) {
      toast('这个省份的城市地图暂时不可用');
      return;
    }
    echarts.registerMap('p-' + meta.adcode, geo);
    state.view = { level: 'province', province: meta.name, adcode: meta.adcode, center: meta.center };
    const isHainan = meta.adcode === HAINAN_VIEW.adcode;
    applyMap(
      'p-' + meta.adcode,
      isHainan ? HAINAN_VIEW.center : meta.center,
      1,
      isHainan ? { boundingCoords: HAINAN_VIEW.boundingCoords } : {}
    );
    $('#backBtn').hidden = false;
    $('#resetView').hidden = true;
    updateHint();
    renderMarkers();
  } catch (err) {
    console.error(err);
    toast('省份地图加载失败，请重试');
  }
}

async function getProvinceGeo(adcode) {
  if (state.mapCache.has(adcode)) return state.mapCache.get(adcode);
  const res = await fetch(`data/provinces/${adcode}.json`);
  if (!res.ok) return null;
  const geo = await res.json();
  if (!geo || !geo.features) return null;
  state.mapCache.set(adcode, geo);
  return geo;
}

function backToCountry() {
  state.view = { level: 'country', province: null, adcode: null, center: null };
  applyMap('asia', ASIA_VIEW.center, asiaZoom());
  $('#backBtn').hidden = true;
  $('#resetView').hidden = true;
  updateHint();
  renderMarkers();
}

function updateHint() {
  if (state.measure.active) {
    $('#mapHint').textContent = '点两个红点，或从右侧点两个人';
    return;
  }
  $('#mapHint').textContent =
    state.view.level === 'country'
      ? '点一下你所在的省份或州，再点城市'
      : `在${state.view.province}里，点一下你所在的城市`;
}

/* ---------------- 渲染 ---------------- */

function render() {
  computePositions();
  renderStats();
  updateMeasureUI();
  renderList();
  renderMarkers();
}

function computePositions() {
  const placed = [];
  const map = new Map();
  const sorted = [...state.entries].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  for (const e of sorted) {
    const baseLng = Number(e.lng);
    const baseLat = Number(e.lat);
    if (!Number.isFinite(baseLng) || !Number.isFinite(baseLat)) continue;
    let lng = baseLng;
    let lat = baseLat;
    let tries = 0;
    while (placed.some((p) => Math.abs(p.lng - lng) < 0.45 && Math.abs(p.lat - lat) < 0.4) && tries < 80) {
      tries += 1;
      const angle = tries * 2.39996;
      const radius = 0.32 + Math.floor(tries / 6) * 0.22;
      lng = baseLng + Math.cos(angle) * radius;
      lat = baseLat + Math.sin(angle) * radius;
    }
    placed.push({ lng, lat });
    map.set(e.id, [lng, lat]);
  }
  state.positions = map;
}

/* ---------------- 两人测距 ---------------- */

// 球面大圆距离。用「经纬度差 × 111km」当平面算，高纬度会偏大 30% 以上
function haversineKm(lng1, lat1, lng2, lat2) {
  const R = 6371.0088;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function formatKm(km) {
  if (km < 0.1) return '0 公里';
  const digits = km >= 1000 ? 0 : 1;
  return (
    km.toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }) + ' 公里'
  );
}

function placeOf(e) {
  return [e.province, e.city].filter(Boolean).join(' · ');
}

// 连线端点用 state.positions（同城的人会被错开，线才贴住红点）；
// 公里数必须用原始 lng/lat —— 错位只是显示手段，不能参与测距
function measureLineData() {
  if (!state.measure.active || state.measure.ids.length !== 2) return [];
  const [a, b] = state.measure.ids.map((id) => state.entries.find((e) => e.id === id));
  if (!a || !b) return [];
  const pa = state.positions.get(a.id);
  const pb = state.positions.get(b.id);
  if (!pa || !pb) return [];
  const km = haversineKm(Number(a.lng), Number(a.lat), Number(b.lng), Number(b.lat));
  return [{ coords: [pa, pb], kmText: formatKm(km) }];
}

function toggleMeasure() {
  if (!state.measure.active && state.entries.length < 2) {
    toast('至少要有两位同学才能测距');
    return;
  }
  state.measure.active = !state.measure.active;
  state.measure.ids = [];
  updateMeasureUI();
  updateHint();
  renderMarkers();
}

function measurePick(id) {
  const ids = state.measure.ids;
  const i = ids.indexOf(id);
  if (i >= 0) ids.splice(i, 1);
  else if (ids.length < 2) ids.push(id);
  else ids[1] = id;
  updateMeasureUI();
  renderMarkers();
}

function updateMeasureUI() {
  const on = state.measure.active;
  $('#measureBar').hidden = !on;

  const btn = $('#measureBtn');
  btn.textContent = on ? '退出测距' : '测距';
  btn.setAttribute('aria-pressed', String(on));

  state.measure.ids = state.measure.ids.filter((id) => state.entries.some((e) => e.id === id));

  document.querySelectorAll('#entriesList .entry').forEach((li) => {
    li.classList.toggle('is-measured', state.measure.ids.includes(li.dataset.id));
  });

  if (!on) return;

  const [a, b] = state.measure.ids.map((id) => state.entries.find((e) => e.id === id));
  const text = $('#measureText');
  text.textContent = '';

  if (!a) {
    text.textContent = '点右侧同学或地图上的红点，选第一个';
  } else if (!b) {
    const s = document.createElement('strong');
    s.textContent = a.name;
    text.append('已选 ', s, `（${placeOf(a)}），再点第二个`);
  } else {
    const sa = document.createElement('strong');
    sa.textContent = a.name;
    const sb = document.createElement('strong');
    sb.textContent = b.name;
    const km = document.createElement('span');
    km.className = 'km';
    km.textContent = formatKm(
      haversineKm(Number(a.lng), Number(a.lat), Number(b.lng), Number(b.lat))
    );
    text.append(sa, `（${placeOf(a)}） ↔ `, sb, `（${placeOf(b)}）`, document.createElement('br'), km);
  }
}

function renderStats() {
  $('#statPeople').textContent = state.entries.length;
  $('#statCity').textContent = new Set(
    state.entries.filter((e) => e.city).map((e) => `${e.province}|${e.city}`)
  ).size;
}

function searchFiltered() {
  const term = state.term.trim().toLowerCase();
  if (!term) return state.entries;
  return state.entries.filter((e) =>
    [e.name, e.university, e.city, e.campus, e.province].some((v) => (v || '').toLowerCase().includes(term))
  );
}

function renderList() {
  const list = $('#entriesList');
  list.textContent = '';
  const filtered = searchFiltered().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  for (const e of filtered) {
    const li = document.createElement('li');
    li.className = 'entry';
    li.dataset.id = e.id;
    li.classList.toggle('is-measured', state.measure.ids.includes(e.id));
    li.tabIndex = 0;
    li.setAttribute('role', 'button');

    const dot = document.createElement('span');
    dot.className = 'entry-dot';

    const main = document.createElement('div');
    main.className = 'entry-main';

    const name = document.createElement('span');
    name.className = 'entry-name';
    name.textContent = e.name;

    const uni = document.createElement('span');
    uni.className = 'entry-uni';
    uni.textContent = e.university;

    const place = document.createElement('span');
    place.className = 'entry-place';
    place.textContent = [e.province, e.city].filter(Boolean).join(' · ');

    main.append(name, uni, place);
    li.append(dot, main);

    const open = () => (state.measure.active ? measurePick(e.id) : openEntry(e));
    li.addEventListener('click', open);
    li.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        open();
      }
    });

    list.appendChild(li);
  }

  $('#emptyState').hidden = state.entries.length > 0;
  $('#noResult').hidden = !(state.entries.length > 0 && filtered.length === 0);
}

// 全国视图显示所有人（含马来西亚），下钻到省里就只显示该省的人
function visibleEntries() {
  const listed = searchFiltered();
  if (state.view.level === 'country') return listed;
  return listed.filter((e) => e.province === state.view.province);
}

function renderMarkers() {
  if (!state.chart) return;
  const data = visibleEntries()
    .map((e) => {
      const pos = state.positions.get(e.id);
      if (!pos) return null;
      const pick = state.measure.ids.indexOf(e.id);
      return {
        value: pos,
        entryId: e.id,
        name: e.name,
        university: e.university,
        province: e.province,
        city: e.city,
        symbolSize: pick === -1 ? 13 : 20,
        itemStyle:
          pick === 0
            ? { color: '#1d332d', borderColor: '#f9f8f2', borderWidth: 3 }
            : pick === 1
              ? { color: '#b93a2c', borderColor: '#1d332d', borderWidth: 3 }
              : undefined,
      };
    })
    .filter(Boolean);
  state.chart.setOption({ series: [{ data }, { data: measureLineData() }] });
}

/* ---------------- 私密房间 ---------------- */

// 房间请求只在 URL 是 /api/ 时带令牌；地图 JSON 和照片走别的路子
async function apiFetch(url, init = {}) {
  const headers = Object.assign({}, init.headers || {});
  const inRoom = Boolean(state.room) && url.indexOf('/api/') === 0;
  if (inRoom) headers['x-room-token'] = state.room.token;
  const res = await fetch(url, Object.assign({}, init, { headers }));
  if (res.status === 401 && inRoom) handleRoomExpired();
  return res;
}

function photoUrl(name) {
  if (!state.room) return `/uploads/${encodeURIComponent(name)}`;
  return (
    `/rooms/${state.room.id}/uploads/${encodeURIComponent(name)}` +
    `?t=${encodeURIComponent(state.room.token)}`
  );
}

function readRoomSession() {
  try {
    const raw = sessionStorage.getItem(ROOM_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.token === 'string') {
      return { id: v.id, name: v.name, token: v.token };
    }
  } catch {}
  return null;
}

function saveRoomSession(room) {
  state.room = { id: room.id, name: room.name, token: room.token };
  try {
    sessionStorage.setItem(ROOM_KEY, JSON.stringify(state.room));
  } catch {}
}

function clearRoomSession() {
  state.room = null;
  try {
    sessionStorage.removeItem(ROOM_KEY);
  } catch {}
}

function handleRoomExpired() {
  if (!state.room) return;
  clearRoomSession();
  state.entries = [];
  state.measure.ids = [];
  syncRoomBanner();
  if (state.chart) render();
  toast('房间凭证失效了，已回到公开地图');
}

async function enterRoom(room) {
  closeRoomPanel();
  closeDetail();
  closeLightbox();
  saveRoomSession(room);
  state.measure.ids = [];
  state.term = '';
  $('#searchInput').value = '';
  await loadEntries();
  render();
  syncRoomBanner();
  toast(`已进入房间：${room.name}`);
}

async function leaveRoom() {
  closeDetail();
  closeLightbox();
  clearRoomSession();
  state.entries = [];
  state.measure.ids = [];
  state.term = '';
  $('#searchInput').value = '';
  render();
  syncRoomBanner();
  try {
    await loadEntries();
    render();
    toast('已回到公开地图');
  } catch (err) {
    toast('回到公开地图失败，请刷新页面');
  }
}

function syncRoomBanner() {
  const banner = $('#roomBanner');
  const btn = $('#roomBtn');
  if (!banner || !btn) return;
  const on = Boolean(state.room);
  banner.hidden = !on;
  btn.hidden = OFFLINE || on;
  $('.list-title').textContent = on ? '房间里的坐标' : '大家的坐标';
  if (on) $('#roomBannerText').textContent = `私密房间：${state.room.name}`;
}

function openRoomPanel() {
  if (state.room) {
    toast(`已经在「${state.room.name}」里了，先退出才能换房间`);
    return;
  }
  showRoomScreen('list');
  $('#roomOverlay').hidden = false;
  syncBodyLock();
  loadRoomList();
}

function closeRoomPanel() {
  const overlay = $('#roomOverlay');
  if (!overlay) return;
  overlay.hidden = true;
  syncBodyLock();
}

function showRoomScreen(which, room) {
  $('#roomListScreen').hidden = which !== 'list';
  $('#roomUnlockScreen').hidden = which !== 'unlock';
  $('#roomCreateScreen').hidden = which !== 'create';
  pendingRoom = which === 'unlock' ? room : null;

  if (which === 'unlock' && room) {
    $('#roomTarget').textContent = `要进入：${room.name}`;
    $('#roomPassInput').value = '';
    setTimeout(() => $('#roomPassInput').focus(), 40);
  }
  if (which === 'create') {
    $('#roomNameInput').value = '';
    $('#roomPassNew').value = '';
    $('#roomAdminInput').value = '';
    setTimeout(() => $('#roomNameInput').focus(), 40);
  }
}

// 房间名一律用 textContent，房主填什么都只当文字显示
async function loadRoomList() {
  const list = $('#roomList');
  const empty = $('#roomEmpty');
  list.textContent = '';
  empty.hidden = true;
  empty.textContent = '还没有房间。只有房主能新建。';

  let rooms;
  try {
    const res = await fetch('/api/rooms');
    if (!res.ok) throw new Error();
    rooms = await res.json();
  } catch {
    empty.hidden = false;
    empty.textContent = '房间列表加载失败，请刷新页面重试。';
    return;
  }

  if (!Array.isArray(rooms) || !rooms.length) {
    empty.hidden = false;
    return;
  }

  for (const room of rooms) {
    const li = document.createElement('li');
    li.className = 'room-item';

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'room-open';
    open.textContent = room.name;
    open.addEventListener('click', () => showRoomScreen('unlock', room));

    const ops = document.createElement('span');
    ops.className = 'room-ops';
    for (const [op, label] of [['rename', '改名'], ['pass', '改密码'], ['del', '删除']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.op = op;
      b.textContent = label;
      b.addEventListener('click', () => roomAdminAction(op, room));
      ops.appendChild(b);
    }

    li.append(open, ops);
    list.appendChild(li);
  }
}

async function roomAdminAction(op, room) {
  const code = $('#ownerCode').value;
  if (!code) return toast('先在「房主管理」里填建房密码');

  if (op === 'rename') {
    const name = prompt(`「${room.name}」改叫什么？`, room.name);
    if (name === null) return;
    await roomAdminRequest('PATCH', room, { name }, code, '名字改好了');
    return;
  }
  if (op === 'pass') {
    const password = prompt(`给「${room.name}」设置新密码（至少 6 位）：`);
    if (password === null) return;
    await roomAdminRequest('PATCH', room, { password }, code, '密码已更新，房间里的同学要重新输入新密码');
    return;
  }
  if (op === 'del') {
    if (!confirm(`删除房间「${room.name}」和里面全部内容？不可恢复。`)) return;
    await roomAdminRequest('DELETE', room, null, code, '房间已删除');
  }
}

async function roomAdminRequest(method, room, body, code, done) {
  try {
    const res = await fetch(`/api/rooms/${room.id}`, {
      method,
      headers: Object.assign({ 'x-room-admin': code }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '操作失败');
    toast(done);
    await loadRoomList();
  } catch (err) {
    toast(err.message || '操作失败');
  }
}

async function onRoomUnlock(ev) {
  ev.preventDefault();
  if (!pendingRoom) return;
  const password = $('#roomPassInput').value;
  if (!password) return toast('请输入房间密码');

  const btn = $('#roomUnlockBtn');
  btn.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${pendingRoom.id}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '进不去');
    await enterRoom(data);
  } catch (err) {
    toast(err.message || '进不去');
  } finally {
    btn.disabled = false;
  }
}

async function onRoomCreate(ev) {
  ev.preventDefault();
  const name = $('#roomNameInput').value.trim();
  const password = $('#roomPassNew').value;
  const code = $('#roomAdminInput').value;
  if (!name) return toast('请填写房间名称');
  if (password.length < 6) return toast('房间密码至少 6 位');
  if (!code) return toast('请填写建房密码');

  const btn = $('#roomCreateBtn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-room-admin': code },
      body: JSON.stringify({ name, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '创建失败');
    await enterRoom(data);
  } catch (err) {
    toast(err.message || '创建失败');
  } finally {
    btn.disabled = false;
  }
}

function bindRoomEvents() {
  const btn = $('#roomBtn');
  if (!btn) return;
  if (OFFLINE) {
    btn.hidden = true;
    return;
  }
  btn.addEventListener('click', openRoomPanel);
  $('#roomClose').addEventListener('click', closeRoomPanel);
  $('#roomOverlay').addEventListener('click', (ev) => {
    if (ev.target === $('#roomOverlay')) closeRoomPanel();
  });
  $('#roomLeave').addEventListener('click', leaveRoom);
  $('#roomCreateToggle').addEventListener('click', () => showRoomScreen('create'));
  $('#roomToList').addEventListener('click', () => showRoomScreen('list'));
  $('#roomCreateBack').addEventListener('click', () => showRoomScreen('list'));
  $('#roomUnlockScreen').addEventListener('submit', onRoomUnlock);
  $('#roomCreateScreen').addEventListener('submit', onRoomCreate);
}

function syncBodyLock() {
  const open = ['#lightbox', '#detailOverlay', '#formOverlay', '#roomOverlay'].some((sel) => {
    const el = $(sel);
    return el && !el.hidden;
  });
  document.body.style.overflow = open ? 'hidden' : '';
}

/* ---------------- 表单 ---------------- */

function openForm(opts = {}) {
  form.reset();
  state.photos = [];
  state.clicked =
    opts.lng != null ? { province: opts.province, city: opts.city, lng: opts.lng, lat: opts.lat } : null;

  provinceSelect.value = opts.province || '';
  fillCities(opts.province || '', opts.city || '');
  renderPreviews();
  updateLocationLabel();

  $('#formOverlay').hidden = false;
  syncBodyLock();
  setTimeout(() => form.querySelector('[name="name"]').focus(), 40);
}

function closeForm() {
  $('#formOverlay').hidden = true;
  syncBodyLock();
}

function fillCities(province, selected) {
  citySelect.textContent = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = province ? '请选择城市' : '先选省份';
  citySelect.appendChild(placeholder);

  const list = state.cities[province] || [];
  for (const c of list) {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = c.name;
    citySelect.appendChild(opt);
  }

  citySelect.disabled = !province || list.length === 0;
  if (selected) citySelect.value = selected;
  else if (list.length === 1) citySelect.value = list[0].name;
}

function resolveCoords(province, city) {
  if (!province || !city) return null;
  if (state.clicked && state.clicked.province === province && state.clicked.city === city) {
    return [state.clicked.lng, state.clicked.lat];
  }
  const cityMeta = (state.cities[province] || []).find((c) => c.name === city);
  if (cityMeta && cityMeta.center) return [cityMeta.center[0], cityMeta.center[1]];
  const p = state.provinces.find((x) => x.name === province);
  return p && p.center ? [p.center[0], p.center[1]] : null;
}

function updateLocationLabel() {
  const province = provinceSelect.value;
  const city = citySelect.value;
  if (!province) {
    locationLabel.textContent = '还没有选择位置';
    locationLabel.classList.remove('is-set');
    return;
  }
  if (!city) {
    locationLabel.textContent = `位置：${province} · 请选择城市`;
    locationLabel.classList.add('is-set');
    return;
  }
  const exact =
    state.clicked && state.clicked.province === province && state.clicked.city === city;
  locationLabel.textContent = exact
    ? `位置：${province} · ${city} · 已在地图上点选`
    : `位置：${province} · ${city}（默认显示在城市中心，可在地图上点选更准确）`;
  locationLabel.classList.add('is-set');
}

async function onSubmit(ev) {
  ev.preventDefault();
  const data = new FormData(form);
  const name = String(data.get('name') || '').trim();
  const university = String(data.get('university') || '').trim();
  const province = String(data.get('province') || '');
  const city = String(data.get('city') || '');

  if (!name) return toast('请填写你的名字');
  if (!university) return toast('请填写大学名称');
  if (!province) return toast('请选择所在省份');
  if (!city) return toast('请选择所在城市');
  const coords = resolveCoords(province, city);
  if (!coords) return toast('地图位置无效，请重新点选');

  submitBtn.disabled = true;
  submitBtn.textContent = '寄出中…';
  try {
    const res = await apiFetch('/api/entries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        university,
        city,
        campus: String(data.get('campus') || ''),
        province,
        story: String(data.get('story') || ''),
        lng: coords[0],
        lat: coords[1],
        photos: state.photos,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || '提交失败，请稍后再试');
    closeForm();
    await loadEntries();
    render();
    toast('已留下你的坐标，谢谢分享');
    openDetail(body.id);
  } catch (err) {
    toast(err.message || '提交失败，请稍后再试');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '寄出';
  }
}

/* ---------------- 照片 ---------------- */

async function compressImage(file) {
  const bitmap = await loadBitmap(file);
  const MAX = 1600;
  const scale = Math.min(1, MAX / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

function loadBitmap(file) {
  if ('createImageBitmap' in window) {
    return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

async function onPhotosChosen(ev) {
  const files = [...(ev.target.files || [])];
  ev.target.value = '';
  for (const file of files) {
    if (state.photos.length >= 3) {
      toast('最多只能放 3 张照片');
      break;
    }
    if (!file.type.startsWith('image/')) {
      toast('只能上传图片文件');
      continue;
    }
    try {
      state.photos.push(await compressImage(file));
    } catch {
      toast('这张图片读取失败，换一张试试');
    }
  }
  renderPreviews();
}

function renderPreviews() {
  previews.textContent = '';
  state.photos.forEach((src, i) => {
    const box = document.createElement('div');
    box.className = 'preview';

    const img = document.createElement('img');
    img.src = src;
    img.alt = `照片 ${i + 1}`;

    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.setAttribute('aria-label', `移除照片 ${i + 1}`);
    del.addEventListener('click', () => {
      state.photos.splice(i, 1);
      renderPreviews();
    });

    box.append(img, del);
    previews.appendChild(box);
  });
  document.querySelector('.photo-add').hidden = state.photos.length >= 3;
}

/* ---------------- 点赞 ---------------- */

function makeLikeButton(count, liked, onToggle) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'like-btn';

  const heart = document.createElement('span');
  heart.className = 'like-heart';
  heart.setAttribute('aria-hidden', 'true');

  const num = document.createElement('span');
  num.className = 'like-count';

  btn.append(heart, num);
  refreshLike(btn, count, liked);
  btn.addEventListener('click', () => onToggle(btn));
  return btn;
}

function refreshLike(btn, likes, liked) {
  btn.classList.toggle('is-liked', Boolean(liked));
  btn.querySelector('.like-heart').textContent = liked ? '♥' : '♡';
  btn.querySelector('.like-count').textContent = likes;
  btn.setAttribute('aria-pressed', String(Boolean(liked)));
  btn.setAttribute('aria-label', `${liked ? '取消点赞' : '点赞'}，目前 ${likes} 个赞`);
}

async function postLike(url) {
  const res = await apiFetch(url, { method: 'POST', headers: { 'x-voter-id': VOTER } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || '点赞失败');
  return body;
}

async function toggleEntryLike(entry, btn) {
  btn.disabled = true;
  try {
    const body = await postLike(`/api/entries/${entry.id}/like`);
    entry.likes = body.likes;
    entry.liked = body.liked;
    refreshLike(btn, body.likes, body.liked);
  } catch (err) {
    toast(err.message || '点赞失败');
  } finally {
    btn.disabled = false;
  }
}

async function toggleCommentLike(entry, comment, btn) {
  btn.disabled = true;
  try {
    const body = await postLike(`/api/entries/${entry.id}/comments/${comment.id}/like`);
    comment.likes = body.likes;
    comment.liked = body.liked;
    refreshLike(btn, body.likes, body.liked);
  } catch (err) {
    toast(err.message || '点赞失败');
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- 详情 ---------------- */

function openDetail(id) {
  const entry = state.entries.find((e) => e.id === id);
  if (!entry) return;
  const card = $('#detailCard');
  card.textContent = '';

  const close = document.createElement('button');
  close.className = 'close';
  close.type = 'button';
  close.setAttribute('aria-label', '关闭');
  close.textContent = '×';
  close.addEventListener('click', closeDetail);

  const name = document.createElement('h2');
  name.className = 'detail-name';
  name.textContent = entry.name;

  const uni = document.createElement('p');
  uni.className = 'detail-uni';
  uni.textContent = entry.university;

  const meta = document.createElement('p');
  meta.className = 'detail-meta';
  const date = entry.createdAt ? new Date(entry.createdAt).toLocaleDateString('zh-CN') : '';
  meta.textContent = [entry.province, entry.city, entry.campus, date].filter(Boolean).join(' · ');

  const story = document.createElement('p');
  story.className = 'detail-story';
  story.textContent = entry.story || '';

  const likeRow = document.createElement('div');
  likeRow.className = 'detail-like';
  likeRow.appendChild(
    makeLikeButton(entry.likes || 0, entry.liked, (btn) => toggleEntryLike(entry, btn))
  );

  card.append(close, name, uni, meta, likeRow, story);

  if (entry.photos && entry.photos.length) {
    const grid = document.createElement('div');
    grid.className = 'detail-photos';
    entry.photos.forEach((p, i) => {
      const img = document.createElement('img');
      img.src = photoUrl(p);
      img.alt = `${entry.name} 分享的照片 ${i + 1}`;
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(img.src));
      grid.appendChild(img);
    });
    card.appendChild(grid);
  }

  const comments = document.createElement('div');
  comments.className = 'detail-comments';
  card.appendChild(comments);
  renderComments(entry, comments);

  const admin = document.createElement('div');
  admin.className = 'detail-admin';
  const del = document.createElement('button');
  del.type = 'button';
  del.textContent = '删除这条记录';
  del.addEventListener('click', () => deleteEntry(entry));
  admin.appendChild(del);
  card.appendChild(admin);

  $('#detailOverlay').hidden = false;
  syncBodyLock();
  close.focus();
}

function closeDetail() {
  $('#detailOverlay').hidden = true;
  syncBodyLock();
}

async function deleteEntry(entry) {
  const inRoom = Boolean(state.room);
  const code = prompt(inRoom ? '删除后不可恢复，请输入建房口令：' : '删除后不可恢复，请输入管理口令：');
  if (code === null) return;
  try {
    const res = await apiFetch(`/api/entries/${entry.id}`, {
      method: 'DELETE',
      headers: inRoom ? { 'x-room-admin': code } : { 'x-admin-code': code },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || '删除失败');
    closeDetail();
    await loadEntries();
    render();
    toast('已删除');
  } catch (err) {
    toast(err.message || '删除失败');
  }
}

/* ---------------- 评论 ---------------- */

function fmtCommentTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString('zh-CN');
}

function renderComments(entry, box) {
  const list = entry.comments || [];
  box.textContent = '';

  const title = document.createElement('p');
  title.className = 'comment-title';
  title.textContent = list.length ? `留言 · ${list.length} 条` : '留言';
  box.appendChild(title);

  if (list.length) {
    const wrap = document.createElement('div');
    wrap.className = 'comment-list';
    list.forEach((c) => {
      const item = document.createElement('div');
      item.className = 'comment';

      const text = document.createElement('p');
      text.className = 'comment-text';
      text.textContent = c.text;

      const foot = document.createElement('div');
      foot.className = 'comment-meta';

      const who = document.createElement('span');
      who.textContent = '匿名同学';
      const when = document.createElement('span');
      when.textContent = fmtCommentTime(c.createdAt);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'comment-del';
      del.textContent = '×';
      del.setAttribute('aria-label', '删除这条留言');
      del.addEventListener('click', () => deleteComment(entry, c, box));

      const like = makeLikeButton(c.likes || 0, c.liked, (btn) => toggleCommentLike(entry, c, btn));
      like.classList.add('like-btn-sm');

      foot.append(who, when, like, del);
      item.append(text, foot);
      wrap.appendChild(item);
    });
    box.appendChild(wrap);
  }

  const composer = document.createElement('form');
  composer.className = 'comment-form';

  const input = document.createElement('textarea');
  input.rows = 2;
  input.maxLength = 200;
  input.placeholder = '说点什么…';
  input.setAttribute('aria-label', '写留言');

  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'btn btn-primary';
  send.textContent = '发送';

  composer.append(input, send);
  composer.addEventListener('submit', (ev) => {
    ev.preventDefault();
    sendComment(entry, input, send, box);
  });
  box.appendChild(composer);
}

async function sendComment(entry, input, btn, box) {
  const text = input.value.trim();
  if (!text) return;
  btn.disabled = true;
  try {
    const res = await apiFetch(`/api/entries/${entry.id}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voter-id': VOTER },
      body: JSON.stringify({ text }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || '发送失败');
    if (!Array.isArray(entry.comments)) entry.comments = [];
    entry.comments.push(body);
    renderComments(entry, box);
    toast('留言成功');
  } catch (err) {
    btn.disabled = false;
    toast(err.message || '发送失败');
  }
}

async function deleteComment(entry, comment, box) {
  const inRoom = Boolean(state.room);
  const code = prompt(inRoom ? '删除后不可恢复，请输入建房口令：' : '删除后不可恢复，请输入管理口令：');
  if (code === null) return;
  try {
    const res = await apiFetch(`/api/entries/${entry.id}/comments/${comment.id}`, {
      method: 'DELETE',
      headers: inRoom ? { 'x-room-admin': code } : { 'x-admin-code': code },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || '删除失败');
    entry.comments = (entry.comments || []).filter((c) => c.id !== comment.id);
    renderComments(entry, box);
    toast('已删除');
  } catch (err) {
    toast(err.message || '删除失败');
  }
}

/* ---------------- 交互 ---------------- */

function focusEntry(entry) {
  const pos = state.positions.get(entry.id);
  if (!pos || !state.chart) return;
  if (state.view.level === 'province' && state.view.province !== entry.province) backToCountry();
  state.chart.setOption({ geo: { center: pos, zoom: 3 } });
  $('#resetView').hidden = false;
}

// 点侧栏里的一条记录：定位到它所在的位置并打开详情
function openEntry(entry) {
  focusEntry(entry);
  openDetail(entry.id);
}

function resetView() {
  if (!state.chart) return;
  if (state.view.level === 'province') {
    state.chart.setOption({ geo: { center: state.view.center, zoom: 1 } });
  } else {
    state.chart.setOption({ geo: { center: ASIA_VIEW.center, zoom: asiaZoom() } });
  }
  $('#resetView').hidden = true;
}

function openLightbox(src) {
  $('#lightboxImg').src = src;
  $('#lightbox').hidden = false;
  syncBodyLock();
}

function closeLightbox() {
  $('#lightbox').hidden = true;
  $('#lightboxImg').src = '';
  syncBodyLock();
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function bindEvents() {
  $('#addBtn').addEventListener('click', () => {
    openForm(state.view.level === 'province' ? { province: state.view.province } : {});
  });
  $('#backBtn').addEventListener('click', backToCountry);
  form.addEventListener('submit', onSubmit);
  provinceSelect.addEventListener('change', () => {
    fillCities(provinceSelect.value, '');
    updateLocationLabel();
  });
  citySelect.addEventListener('change', updateLocationLabel);
  photoInput.addEventListener('change', onPhotosChosen);
  $('#searchInput').addEventListener('input', (ev) => {
    state.term = ev.target.value;
    renderList();
    renderMarkers();
  });
  $('#resetView').addEventListener('click', resetView);
  $('#measureBtn').addEventListener('click', toggleMeasure);
  $('#measureExit').addEventListener('click', toggleMeasure);
  $('#lightbox').addEventListener('click', closeLightbox);

  document.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', closeForm));
  $('#formOverlay').addEventListener('click', (ev) => {
    if (ev.target === $('#formOverlay')) closeForm();
  });
  $('#detailOverlay').addEventListener('click', (ev) => {
    if (ev.target === $('#detailOverlay')) closeDetail();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const roomOverlay = $('#roomOverlay');
    if (roomOverlay && !roomOverlay.hidden) return closeRoomPanel();
    if (!$('#lightbox').hidden) return closeLightbox();
    if (!$('#detailOverlay').hidden) return closeDetail();
    if (!$('#formOverlay').hidden) return closeForm();
    if (state.measure.active) return toggleMeasure();
  });
}
