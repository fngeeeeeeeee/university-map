<img src="docs/banner.svg" alt="我们的大学地图" width="100%">

<div align="center">

**毕业后，我们把坐标留在了哪里**

一张可以点的地图：点省份、点城市、留下名字和照片，看看高中同学都散落到哪儿去了。

[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-3f6a55?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Express](https://img.shields.io/badge/express-5.x-4a6159?style=flat-square&logo=express&logoColor=white)](https://expressjs.com)
[![No Build](https://img.shields.io/badge/build-%E6%97%A0%E6%9E%84%E5%BB%BA%E6%AD%A5%E9%AA%A4-b93a2c?style=flat-square)](#-设计笔记)
[![License](https://img.shields.io/badge/license-MIT-b93a2c?style=flat-square)](LICENSE)
[![PRs](https://img.shields.io/badge/PRs-welcome-3f6a55?style=flat-square)](#)

<img src="docs/preview.png" alt="界面预览：一张从中国画到马来西亚的地图，右侧是同学列表" width="100%">

<sub>截图里的名字和学校都是虚构的示例数据</sub>

</div>

---

<a id="what"></a>

## 🗺️ 这是什么

「我们的大学地图」是一个**单页 + 一个 Node 后端**的班级分布图。它起源于一件很小的事：高中毕业以后，大家分散到全国各地的大学，没人说得清谁去了哪儿。

于是有了这张图 ——

- 打开就是**一张整体地图**，从中国一直画到马来西亚，周边国家只作淡淡的背景；
- 点自己的省份 → 点城市 → 填名字、学校、想说的一句话，最多还能带 3 张照片；
- 所有坐标变成地图上的小红点，右侧列表可以搜索、可以点开看明信片；
- 想量一量「我和他隔多远」？打开**测距**，点两个人，图上连一条虚线，标出**真实直线距离**；
- 有些话不好公开说？开一个**私密房间**，给同学一个密码，里面的坐标和照片不会出现在公开地图上。

> 它不依赖任何框架、没有构建步骤、没有数据库 —— `git clone` → `npm install` → `node server.js` 就跑起来了。
> 你也可以把它改成**你自己的班级 / 社团 / 公司 / 车友群**的分布图，见 [改成你自己的地图站](#customize)。

---

<a id="features"></a>

## ✨ 功能

| | 功能 | 说明 |
|---|---|---|
| 🧭 | **一张合图** | 中国 34 个省级行政区 + 马来西亚 16 个州/直辖区 + 8 个周边国家轮廓，共 113 KB（gzip 后 34 KB） |
| 🔍 | **两级下钻** | 点省 → 省内城市；点马来西亚的州 → 直接弹表单并自动填好州名 |
| 🖼️ | **明信片投稿** | 姓名 / 大学 / 城市 / 校区 / 一段话 / 最多 3 张照片，前端自动压缩后上传 |
| 💬 | **匿名留言 + ♥** | 每条分享下都能留言、点赞，同一浏览器再点一次即取消；按 IP 限流防刷 |
| 📏 | **两人测距** | 任选两位同学，图上连线标注真实直线距离（Haversine 球面公式，非平面近似） |
| 🔐 | **私密房间** | 房间密码走 `scrypt` 加盐哈希，登录后发 HMAC 签名令牌（30 天）；每个房间的数据、照片彼此隔离 |
| 🗜️ | **内置 gzip** | 用 Node 自带 `zlib` 手写压缩中间件，不加任何依赖；ECharts 从 1.03 MB 压到 335 KB |
| 🧹 | **零依赖膨胀** | 生产依赖只有 `express` 一个；地图库、GeoJSON 全部本地文件，不走 CDN |
| 📱 | **移动端可用** | 手机、微信内置浏览器都能打开、能拍照上传 |

---

<a id="quickstart"></a>

## 🚀 快速开始

```bash
git clone https://github.com/fngeeeeeeeee/university-map.git
cd university-map
npm install
node server.js
```

打开 <http://localhost:3000> 就能看到空地图 —— **点一下任意省份，做第一个留下名字的人**。

首次启动会自动生成三样东西（都已写进 `.gitignore`，不会进仓库）：

| 生成物 | 作用 |
|---|---|
| `data.json` | 公开地图的全部记录（初始为 `[]`） |
| `uploads/` | 公开地图的照片 |
| `room-secret.txt` / `room-admin-code.txt` | 令牌签名密钥 / 建房口令，`0600` 权限，随机生成 |

> **Windows 小提示**：如果 PowerShell 禁止执行 `.ps1`（`npm start` 报 `UnauthorizedAccess`），改用 `npm.cmd start` 或直接 `node server.js`。

环境要求：**Node.js ≥ 20**（用到 `fs.rm`、`crypto.scrypt` 等），无其他系统依赖。

---

<a id="structure"></a>

## 📁 目录结构

```text
university-map/
├── server.js                  Express 服务：记录 / 留言 / 点赞 / 房间 API + gzip 中间件（约 620 行）
├── package.json               唯一生产依赖：express 5
├── public/
│   ├── index.html             页面结构（顶栏、地图、侧栏、三个弹层）
│   ├── style.css              样式：淡青绿纸底 + 朱红印章，颜色变量集中在 :root
│   ├── app.js                 全部前端逻辑：渲染、下钻、表单、测距、房间、点赞
│   ├── vendor-echarts.js      ECharts 5 本地副本（不用 CDN，内网也能跑）
│   └── data/
│       ├── asia.json          前端唯一加载的地图：中国省级 + 马来西亚州 + 周边国家轮廓
│       ├── provinces/*.json   27 份省级地级市 GeoJSON（下钻用）
│       ├── cities.json        省份 → 城市索引（下拉框用）
│       ├── china.json         中国省级原始数据（只是构建素材，前端不加载）
│       └── malaysia.json      马来西亚州级数据（只是构建素材，前端不加载）
├── tools/
│   ├── build-asia.js          由上面三份数据合成 public/data/asia.json
│   ├── build-malaysia.js      由马来西亚统计局 GeoJSON 生成 malaysia.json
│   ├── build-cities.js        重新生成 cities.json
│   ├── build-snapshot.js      把整站（含照片）导出成一个离线可看的 .html
│   ├── room-test.js           房间接口的端到端测试脚本
│   └── tmp/countries.json     Natural Earth 1:110m 国界（asia.json 的构建素材）
└── docs/
    ├── banner.svg             README 顶部横幅
    ├── 部署清单.md             从零租一台服务器到上线的完整步骤
    └── 维护笔记.md             设计取舍、性能实测、踩过的坑
```

---

<a id="config"></a>

## ⚙️ 配置

全部通过环境变量覆盖，**不需要改代码**：

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | `3000` | 监听端口 |
| `ADMIN_CODE` | `admin123` | 删除公开记录 / 留言的口令（请求头 `x-admin-code`）。**上线前务必改掉** |
| `ROOM_SECRET` | 首次启动随机生成 | 房间令牌的 HMAC 密钥，存在 `room-secret.txt` |
| `ROOM_ADMIN_CODE` | 首次启动随机生成 | 建房 / 改名 / 改密码 / 删房间的口令，存在 `room-admin-code.txt` |

```bash
# macOS / Linux
ADMIN_CODE='换一个长口令' PORT=8080 node server.js

# Windows PowerShell
$env:ADMIN_CODE='换一个长口令'; $env:PORT=8080; node server.js
```

`server.js` 里还能顺手调的常量：

| 常量 | 默认 | 含义 |
|---|---|---|
| `MAX_PHOTOS` | `3` | 每条记录最多几张照片 |
| `MAX_PHOTO_BYTES` | `6 MB` | 单张照片解码后上限 |
| `TOKEN_TTL_SEC` | `30 天` | 房间令牌有效期 |
| 留言长度 | `200` 字 | `str(b.text, 200)` |
| 纬度校验 | `lng 73~136 / lat 0~54` | 地图范围，换地区时要跟着改 |

---

<a id="customize"></a>

## 🎨 改成你自己的地图站

不需要动后端，改这几个地方就完全是你的站了：

**1. 文案与标题**

| 位置 | 改什么 |
|---|---|
| `public/index.html:6` | `<title>` |
| `public/index.html:14` | `<h1>我们的大学地图</h1>` |
| `public/index.html:15` | `.tagline` 副标题 |
| `public/index.html:7` | `favicon` —— 内联 SVG 里的朱红印章字（`%3Ctext ... %3E%E5%90%8C` 这一段是 URL 编码的「同」） |

**2. 配色**

`public/style.css:1-17` 的 `:root` 里集中了所有颜色，改三个就换风格：

```css
--paper: #edf1e9;   /* 纸底 */
--seal: #b93a2c;    /* 印章红：按钮、红点、选中态 */
--map-land: #dce7d7;/* 陆地绿 */
```

**3. 地图范围**

- 想加/减周边国家：`tools/build-asia.js:18-27` 的 `CONTEXT` 常量（英文国名 → 中文名），改完 `node tools/build-asia.js`；
- 初始缩放：`public/app.js:33` 的 `asiaZoom()`（手机 1.15 / 桌面 1.2）；
- 纬度比例：`public/app.js:184` 的 `aspectScale: 0.9`（南北跨度大的图必须设，否则中国会被拉得又细又长）。

**4. 换一张完全不同的地图**

`asia.json` 就是个标准 GeoJSON `FeatureCollection`，每个 feature 的 `properties` 里：

| 字段 | 含义 |
|---|---|
| `name` | 显示名（省份 / 州） |
| `adcode` | 中国行政区划码，用来下钻到 `provinces/<adcode>.json` |
| `center` | 标签与下钻中心点 `[lng, lat]` |
| `my: true` | 马来西亚的州，点击时自动填好省份名 |
| `context: true` | 只作背景的国家，点了只弹提示、不收数据 |

所以理论上**任何地区的 GeoJSON** 都能换上：只要凑出这几条属性，改 `app.js` 里的 `applyMap(...)` 和 `ASIA_VIEW.center` 即可。

**5. 投稿门槛**

目前公开地图**没有任何门槛**（谁拿到链接都能填），删除靠口令。想做「只有本班能填」，可在 `server.js` 的 `POST /api/entries` 前加一个邀请码头校验，或直接用私密房间模式。

---

<a id="data"></a>

## 💾 数据与备份

整个站的状态就三样：`data.json`、`uploads/`、`rooms/` + `rooms.json`。**没有数据库**。

- `data.json` 是数组，每条记录：`id / name / university / city / campus / province / story / lng / lat / photos[] / createdAt / comments[] / likedBy[]`；
- 留言与点赞直接嵌在对应记录里，**老数据缺字段也能正常显示**，不需要迁移；
- 写入走「临时文件 + `rename`」，进程被杀不会写坏；读坏了会自动备份成 `data.json.broken-<时间戳>` 再以空数组启动，不会静默丢数据；
- `name / university / story` 等用户输入在前端一律用 `textContent` 渲染，不拼 HTML。

备份就一行 cron（放在服务器上跑）：

```bash
0 3 * * * cd /path/to/university-map && tar czf ~/backup/map-$(date +\%F).tar.gz data.json uploads rooms rooms.json
```

换机器/搬家：把 `data.json`、`uploads/`、`rooms/`、`rooms.json`、`room-secret.txt`、`room-admin-code.txt` 一起带走即可，代码不用改。

---

<a id="api"></a>

## 🔌 API

所有接口都在同一个 `express` 实例上，公开地图与私密房间**共用同一组 `/api/entries`**，靠请求头区分：

| 请求头 | 作用 |
|---|---|
| `x-room-token` | 不传 = 公开数据；传了但不合法 → 一律 `401`，**绝不回退**到公开数据 |
| `x-admin-code` | 删公开记录 / 留言 |
| `x-room-admin` | 建房、改名、改密码、删房、删房间里的记录 |
| `x-voter-id` | 浏览器本地生成的匿名 id，用于点赞去重（服务端不存任何身份信息） |

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/entries` | 列出记录（`likedBy` 不下发，只给 `likes` 和 `liked`） |
| `POST` | `/api/entries` | 新增记录，照片以 base64 data URI 提交 |
| `DELETE` | `/api/entries/:id` | 删除记录（需口令） |
| `POST` | `/api/entries/:id/comments` | 匿名留言（≤200 字，同 IP 每分钟 5 条） |
| `DELETE` | `/api/entries/:id/comments/:commentId` | 删留言（需口令） |
| `POST` | `/api/entries/:id/like` | 点赞 / 取消（同 IP 每分钟 60 次） |
| `POST` | `/api/entries/:id/comments/:commentId/like` | 给留言点赞 |
| `GET` | `/api/rooms` | 房间列表（只暴露 `id / name / createdAt`） |
| `POST` | `/api/rooms` | 建房（`x-room-admin`），密码 6–128 位，返回 30 天令牌 |
| `POST` | `/api/rooms/:id/unlock` | 输密码换令牌（同 IP + 同房间 10 分钟 10 次） |
| `PATCH` | `/api/rooms/:id` | 改名 / 改密码（改密码会让旧令牌全部失效） |
| `DELETE` | `/api/rooms/:id` | 删房间连同它的照片 |
| `GET` | `/rooms/:id/uploads/:file?t=<token>` | 房间照片，必须带有效令牌 |

跑一遍房间接口的端到端测试（需先起一个干净实例）：

```bash
set ADMIN_CODE=你的口令          # PowerShell
npm run test:rooms
```

---

<a id="rebuild"></a>

## 🧱 重建地图数据

`public/data/asia.json` 是构建产物，仓库里已经带好了，**平时不用动**。只有换数据源或改精度时才跑：

```bash
node tools/build-asia.js                          # 合成 asia.json（读 china.json + malaysia.json + tools/tmp/countries.json）
node tools/build-malaysia.js tools/tmp/my.json    # 由 DOSM 州级 GeoJSON 重新生成 malaysia.json
node tools/build-cities.js                        # 重新生成 cities.json
```

数据来源：

| 文件 | 来源 |
|---|---|
| `china.json`、`provinces/*.json` | [DataV.GeoAtlas](https://datav.aliyun.com/portal/school/atlas/area_selector) 行政区划边界 |
| `tools/tmp/countries.json` | [Natural Earth](https://www.naturalearthdata.com/) 1:110m admin-0 |
| `tools/tmp/my.json` | [dosm-malaysia/data-open](https://github.com/dosm-malaysia/data-open) 州级 GeoJSON |

`build-asia.js` 里有三档容差（`TOL` / `MIN_RING`），因为三份数据精度不同：中国 0.05°、马来西亚 0.02°、世界 0.08°，并对小岛做了面积过滤，否则爪哇和菲律宾会被切成几百个碎块。

---

<a id="design-notes"></a>

## 🧠 设计笔记

给想改代码的人，也给自己留个备忘。

**为什么不用框架 / 不加构建步骤**
一个人的小站，`<script type="module">` 能解决的事不值得引入 webpack。代价是所有渲染都得自己写，收益是改一行刷新就生效，服务器上 `git pull && pm2 restart` 就完了。

**gzip 是用 `zlib` 手写的**
没有 `compression` 依赖。中间件劫持 `res.write/res.end` 收集缓冲区，非文本类型、小于 1 KB、已有 `Content-Encoding` 的响应直接放行；照片路径 `/uploads/`、`/rooms/*/uploads/` 提前 `next()`，否则大图会整张读进内存。实测：

| 资源 | 原始 | gzip 后 |
|---|---|---|
| `vendor-echarts.js` | 1,030,855 B | 335,021 B |
| `data/asia.json` | 113,654 B | 33,974 B |
| `data/cities.json` | 21,596 B | 7,081 B |
| `app.js` + `style.css` | 46,332 B | 12,995 B |

**测距必须用球面公式**
拿「经度差 × 111 km」当平面算，高纬度会偏大 30% 以上：乌鲁木齐 → 长春真实约 2,996 km，平面算法能给到 4,000+ km。所以用 Haversine（R = 6371.0088 km）。另外线端点取的是**错开后的显示坐标**（同城同学会重叠），而公里数取原始 `lng/lat` —— 错位只是显示手段，不参与计算。

**ECharts 的 `lines` 系列常驻**
ECharts 的 series 按索引合并，动态增删 series 会导致状态错乱。所以测距线、指引线全部在 `optionFor()` 里常驻（空数组），`chart.clear()` 之后由 `renderMarkers()` 重新填充。

**房间令牌是自己签的**
`HMAC-SHA256(room.id + tokenVersion + 过期时间)`，改密码时 `tokenVersion += 1`，旧令牌立刻全部失效。密钥只在服务器本地文件里，**不进仓库**。密码用 `scrypt` 加盐哈希，比对用 `timingSafeEqual`。

**一个容易踩的坑**
`scrypt` 是异步的，算哈希期间密码可能已经被改掉，所以 `unlock` 里在 `await` 之后重新查了一次 `tokenVersion`，不一致就返回 `409` 让用户重输。

---

<a id="deploy"></a>

## 🚀 部署

完整步骤见 **[docs/部署清单.md](docs/部署清单.md)**（从领一台服务器、装 Node 20、开防火墙端口，到 pm2 常驻和每日备份）。

最短版本：

```bash
git clone https://github.com/fngeeeeeeeee/university-map.git
cd university-map && npm install --omit=dev
ADMIN_CODE='换一个长口令' pm2 start server.js --name map
pm2 save && pm2 startup
```

**注意**：更新代码时只拉代码，**不要覆盖 `data.json`、`uploads/`、`rooms/`、`rooms.json`** —— 那才是别人填进来的东西。

---

<a id="faq"></a>

## ❓ 常见问题

**`npm start` 报 `UnauthorizedAccess`（Windows）**
PowerShell 的脚本执行策略拦住了 `npm.ps1`。用 `npm.cmd start` 或 `node server.js`。

**端口被占用**
`EADDRINUSE` → 换个端口：`PORT=3001 node server.js`。

**照片传不上去**
检查 `uploads/` 是否存在且可写（启动时会自动 `mkdir -p`）；单张解码后上限 6 MB，超了前端会提示。

**忘记建房口令了**
`cat room-admin-code.txt`。真丢了就删掉这个文件再重启，会生成新口令；**已建好的房间照常能进**。

**`rooms.json` 坏了**
服务会直接退出并打印原因（不敢猜谁能进哪个房间），同时留一份 `rooms.json.broken-<时间戳>`。手工修好再启动即可。

**地图上点不动 / 白屏**
先看控制台有没有 `asia.json` 404；确认你是用 `node server.js` 起的服务，而不是直接双击 `index.html`（后者 `file://` 下取不到 `/data/`）。

---

<a id="thanks"></a>

## 🙏 致谢

- 地图渲染 [Apache ECharts](https://echarts.apache.org/) 5
- 中国行政区划边界 [DataV.GeoAtlas](https://datav.aliyun.com/portal/school/atlas/area_selector)
- 世界国界 [Natural Earth](https://www.naturalearthdata.com/)（public domain）
- 马来西亚州界 [Open Data Portal Malaysia / DOSM](https://github.com/dosm-malaysia/data-open)
- 距离公式 [Haversine formula](https://en.wikipedia.org/wiki/Haversine_formula)

## 📄 许可证

[MIT](LICENSE) —— 随便用、随便改，希望它能帮你把一群人重新连到一张图上。
