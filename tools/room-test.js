// 房间接口端到端测试：先在项目目录起一个干净实例，再跑本脚本。
//   1) PORT=3100 ADMIN_CODE=口令 node server.js
//   2) ADMIN_CODE=口令 node tools/room-test.js
// 令牌密钥、建房口令都从项目目录里的 room-*.txt 读，不需要改脚本。

const fs = require('fs');
const path = require('path');

const B = process.env.TEST_BASE || 'http://127.0.0.1:3100';
const ROOT = path.join(__dirname, '..');
const ADMIN = fs.readFileSync(path.join(ROOT, 'room-admin-code.txt'), 'utf8').trim();
const DELETE_CODE = process.env.ADMIN_CODE;
if (!DELETE_CODE) {
  console.error('请先设置 ADMIN_CODE 环境变量（要和启动实例时用的一致）');
  process.exit(1);
}
let pass = 0;
let fail = 0;

function ok(cond, name, extra) {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  -> ' + JSON.stringify(extra) : ''));
  }
}

async function call(method, url, { body, headers } = {}) {
  const h = Object.assign({}, headers || {});
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(B + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json, headers: res.headers };
}

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

(async () => {
  // 清掉上一次中断留下的临时公开记录
  const pre = await call('GET', '/api/entries');
  for (const s of (pre.json || []).filter((e) => e.name === '临时公开记录')) {
    await call('DELETE', `/api/entries/${s.id}`, { headers: { 'x-admin-code': DELETE_CODE } });
  }

  console.log('— 公开站基线');
  const base = await call('GET', '/api/entries');
  ok(base.status === 200 && Array.isArray(base.json), '公开列表可读');
  const baseCount = base.json.length;
  ok(base.headers.get('cache-control') === 'no-store', 'API 关闭缓存');

  console.log('— 建房口令');
  let r = await call('POST', '/api/rooms', { body: { name: '一班', password: 'room123456' } });
  ok(r.status === 403, '无建房口令 → 403', r);
  r = await call('POST', '/api/rooms', {
    body: { name: '一班', password: 'room123456' },
    headers: { 'x-room-admin': 'wrong' },
  });
  ok(r.status === 403, '错建房口令 → 403', r);
  r = await call('POST', '/api/rooms', {
    body: { name: '<img src=x onerror=alert(1)>', password: '123' },
    headers: { 'x-room-admin': ADMIN },
  });
  ok(r.status === 400, '密码太短 → 400', r);

  const created = await call('POST', '/api/rooms', {
    body: { name: '<img src=x onerror=alert(1)>', password: 'room123456' },
    headers: { 'x-room-admin': ADMIN },
  });
  ok(created.status === 201 && created.json.token, '建房成功并拿到令牌', created);
  const A = created.json;
  const AID = A.id;
  const ATOK = A.token;

  console.log('— 房间清单不泄漏');
  const list = await call('GET', '/api/rooms');
  const one = list.json.find((x) => x.id === AID);
  ok(one && one.name === '<img src=x onerror=alert(1)>', '清单里有房间名（原样文本）', list.json);
  ok(one && !('hash' in one) && !('salt' in one) && !('tokenVersion' in one), '清单不含哈希/盐/版本');
  const onDisk = JSON.parse(fs.readFileSync(ROOT + '/rooms.json', 'utf8'));
  ok(JSON.stringify(onDisk).includes('room123456') === false, 'rooms.json 里没有明文密码');
  ok(fs.existsSync(`${ROOT}/rooms/${AID}/data.json`), '房间数据文件已建');
  ok(fs.existsSync(`${ROOT}/rooms/${AID}/uploads`), '房间照片目录已建');
  ok((await call('GET', '/rooms.json')).status === 404, '/rooms.json 取不到');
  ok((await call('GET', '/room-admin-code.txt')).status === 404, '/room-admin-code.txt 取不到');
  ok((await call('GET', '/room-secret.txt')).status === 404, '/room-secret.txt 取不到');
  ok((await call('GET', `/rooms/${AID}/data.json`)).status === 404, '房间数据文件不可直达');

  console.log('— 解锁');
  r = await call('POST', `/api/rooms/${AID}/unlock`, { body: { password: 'nope-nope' } });
  ok(r.status === 401, '错密码 → 401', r);
  r = await call('POST', `/api/rooms/${AID}/unlock`, { body: { password: 'room123456' } });
  ok(r.status === 200 && r.json.token === ATOK, '对密码 → 同一令牌', r);

  console.log('— 隔离与令牌');
  const pub = await call('GET', '/api/entries');
  ok(pub.json.length === baseCount, '不带令牌仍是公开数据');
  ok(pub.headers.get('x-data-scope') === 'public', 'X-Data-Scope: public');
  const inA = await call('GET', '/api/entries', { headers: { 'x-room-token': ATOK } });
  ok(inA.status === 200 && inA.json.length === 0, '房间初始为空', inA);
  ok(inA.headers.get('x-data-scope') === 'room', 'X-Data-Scope: room');
  const forged = ATOK.slice(0, -2) + (ATOK.endsWith('aa') ? 'bb' : 'aa');
  r = await call('GET', '/api/entries', { headers: { 'x-room-token': forged } });
  ok(r.status === 401 && r.json.code === 'ROOM_LOCKED', '伪造令牌 → 401', r);
  r = await call('GET', '/api/entries', { headers: { 'x-room-token': '' } });
  ok(r.status === 401, '空令牌 → 401（不回退公开）', r);
  r = await call('GET', '/api/entries', { headers: { 'x-room-token': 'a.b.c.d' } });
  ok(r.status === 401, '乱写令牌 → 401', r);

  console.log('— 房间内发帖');
  const post = await call('POST', '/api/entries', {
    headers: { 'x-room-token': ATOK, 'x-voter-id': 'tester01' },
    body: {
      name: '房间里的人',
      university: '测试大学',
      province: '广东省',
      city: '广州市',
      campus: '',
      story: '只该出现在房间里',
      lng: 113.3,
      lat: 23.1,
      photos: [PNG],
    },
  });
  ok(post.status === 200 && post.json.photos.length === 1, '房间内发帖成功', post);
  const EID = post.json.id;
  const PHOTO = post.json.photos[0];
  ok(fs.existsSync(`${ROOT}/rooms/${AID}/uploads/${PHOTO}`), '照片落在房间自己的目录');
  ok(!fs.existsSync(`${ROOT}/uploads/${PHOTO}`), '照片没有落进公开目录');
  const pub2 = await call('GET', '/api/entries');
  ok(pub2.json.length === baseCount && !pub2.json.some((e) => e.id === EID), '公开列表看不到房间记录');
  const inA2 = await call('GET', '/api/entries', { headers: { 'x-room-token': ATOK } });
  ok(inA2.json.length === 1 && inA2.json[0].id === EID, '房间里能看到自己的记录');

  console.log('— 留言与点赞');
  const c = await call('POST', `/api/entries/${EID}/comments`, {
    headers: { 'x-room-token': ATOK, 'x-voter-id': 'tester01' },
    body: { text: '房间里的留言' },
  });
  ok(c.status === 200 && c.json.id, '房间内留言成功', c);
  const l = await call('POST', `/api/entries/${EID}/like`, {
    headers: { 'x-room-token': ATOK, 'x-voter-id': 'tester01' },
  });
  ok(l.status === 200 && l.json.likes === 1 && l.json.liked === true, '房间内点赞成功', l);

  console.log('— 删除权限');
  r = await call('DELETE', `/api/entries/${EID}`, { headers: { 'x-room-token': ATOK } });
  ok(r.status === 403, '只有房间令牌不能删 → 403', r);
  r = await call('DELETE', `/api/entries/${EID}`, { headers: { 'x-room-token': ATOK, 'x-admin-code': DELETE_CODE } });
  ok(r.status === 403, '公开口令删房间内容 → 403', r);
  r = await call('DELETE', `/api/entries/${EID}/comments/${c.json.id}`, {
    headers: { 'x-room-token': ATOK, 'x-room-admin': ADMIN },
  });
  ok(r.status === 200, '建房口令删房间留言 → 成功', r);
  r = await call('DELETE', `/api/entries/${EID}`, { headers: { 'x-room-token': ATOK, 'x-room-admin': ADMIN } });
  ok(r.status === 200, '建房口令删房间记录 → 成功', r);
  const afterDel = await call('GET', '/api/entries', { headers: { 'x-room-token': ATOK } });
  ok(afterDel.json.length === 0, '房间里已清空');

  console.log('— 公开站删除不受影响');
  // 只删本脚本自己新建的公开记录，绝不动原有数据
  const pubPost = await call('POST', '/api/entries', {
    body: { name: '临时公开记录', university: '测试大学', province: '广东省', city: '广州市', lng: 113, lat: 23 },
  });
  ok(pubPost.status === 200, '公开站仍然可以发帖', pubPost);
  const PID = pubPost.json.id;
  r = await call('DELETE', `/api/entries/${PID}`, { headers: { 'x-admin-code': 'wrong' } });
  ok(r.status === 403, '公开删除：错口令 403');
  r = await call('DELETE', `/api/entries/${PID}`, { headers: { 'x-admin-code': DELETE_CODE } });
  ok(r.status === 200, '公开删除：管理口令可用');
  const restored = await call('GET', '/api/entries');
  ok(restored.json.length === baseCount, '公开数据条目数回到原样');

  console.log('— 房间照片路由');
  const post2 = await call('POST', '/api/entries', {
    headers: { 'x-room-token': ATOK },
    body: { name: 'x', university: 'y', province: '广东省', city: '广州市', lng: 113, lat: 23, photos: [PNG] },
  });
  const P2 = post2.json.photos[0];
  const E2 = post2.json.id;
  let ph = await fetch(`${B}/rooms/${AID}/uploads/${P2}`);
  ok(ph.status === 401, '照片无令牌 → 401');
  ph = await fetch(`${B}/rooms/${AID}/uploads/${P2}?t=${encodeURIComponent(ATOK)}`);
  ok(ph.status === 200 && ph.headers.get('cache-control') === 'private, no-store', '照片带令牌 → 200 且不缓存', {
    s: ph.status,
    c: ph.headers.get('cache-control'),
  });
  ph = await fetch(`${B}/rooms/${AID}/uploads/${P2}?t=a&t=b`);
  ok(ph.status === 401, '重复 t 参数 → 401');
  ph = await fetch(`${B}/rooms/${AID}/uploads/..%2fdata.json?t=${encodeURIComponent(ATOK)}`);
  ok(ph.status === 404, '..%2f 穿越 → 404', ph.status);
  ph = await fetch(`${B}/rooms/${AID}/uploads/..%5Cdata.json?t=${encodeURIComponent(ATOK)}`);
  ok(ph.status === 404, '..%5C 穿越 → 404', ph.status);
  ph = await fetch(`${B}/rooms/${AID}/uploads/${P2}?t=${encodeURIComponent(ATOK)}`, {
    headers: { 'accept-encoding': 'gzip' },
  });
  ok(ph.status === 200 && ph.headers.get('content-encoding') !== 'gzip', '带 gzip 请求头时照片不被压缩');

  console.log('— 改密码作废旧令牌');
  r = await call('PATCH', `/api/rooms/${AID}`, { body: { password: 'newpass123' } });
  ok(r.status === 403, '改密码需要建房口令');
  r = await call('PATCH', `/api/rooms/${AID}`, {
    headers: { 'x-room-admin': ADMIN },
    body: { password: 'newpass123' },
  });
  ok(r.status === 200 && r.json.tokenVersion === 2, '改密码成功，版本 +1', r);
  r = await call('GET', '/api/entries', { headers: { 'x-room-token': ATOK } });
  ok(r.status === 401, '旧令牌立即失效', r);
  r = await call('POST', `/api/rooms/${AID}/unlock`, { body: { password: 'room123456' } });
  ok(r.status === 401, '旧密码不再可用', r);
  const re = await call('POST', `/api/rooms/${AID}/unlock`, { body: { password: 'newpass123' } });
  ok(re.status === 200 && re.json.token !== ATOK, '新密码换到新令牌', re);
  const ATOK2 = re.json.token;

  console.log('— 跨房间');
  const b1 = await call('POST', '/api/rooms', {
    headers: { 'x-room-admin': ADMIN },
    body: { name: '二班', password: 'other123456' },
  });
  const BID = b1.json.id;
  ph = await fetch(`${B}/rooms/${AID}/uploads/${P2}?t=${encodeURIComponent(b1.json.token)}`);
  ok(ph.status === 401, 'B 房间令牌看 A 房间照片 → 401');
  ph = await fetch(`${B}/rooms/${BID}/uploads/${P2}?t=${encodeURIComponent(ATOK2)}`);
  ok(ph.status === 401, 'A 房间令牌配 B 房间路径 → 401');
  r = await call('GET', '/api/entries', { headers: { 'x-room-token': b1.json.token } });
  ok(r.status === 200 && r.json.length === 0, 'B 房间看不到 A 的数据');

  console.log('— 删房间');
  r = await call('DELETE', `/api/rooms/${AID}`, { headers: { 'x-room-admin': ADMIN } });
  ok(r.status === 200, '删房间成功');
  r = await call('GET', '/api/entries', { headers: { 'x-room-token': ATOK2 } });
  ok(r.status === 401, '已删房间的令牌 → 401');
  const left = await call('GET', '/api/rooms');
  ok(!left.json.some((x) => x.id === AID), '清单里没有该房间');
  await new Promise((s) => setTimeout(s, 400));
  ok(!fs.existsSync(`${ROOT}/rooms/${AID}`), '房间目录已删除');

  console.log('— 解锁限流');
  let limited = false;
  for (let i = 0; i < 12; i++) {
    const x = await call('POST', `/api/rooms/${BID}/unlock`, { body: { password: 'wrong' + i } });
    if (x.status === 429) limited = true;
  }
  ok(limited, '连续输错 10 次后被限流 429');

  await call('DELETE', `/api/rooms/${BID}`, { headers: { 'x-room-admin': ADMIN } });

  console.log('');
  console.log(`  通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})();
