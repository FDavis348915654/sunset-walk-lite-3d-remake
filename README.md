# 走到日落 · Three.js 重制版（sunset-walk-lite-3d-remake）

第一人称散步模拟器《走到日落》的 Three.js 重制版：沿着一条林间小路一直走，看太阳慢慢落到山后面。

原版 [**sunset-walk-lite**](https://github.com/FDavis348915654/sunset-walk-lite)（同一作者，v1.6.3，单文件 2D Canvas + 自研 WebGL 深度层）是它的前身；本仓库把同一场日落重制成真正的三维场景：山、水、树、车辙、长椅、路灯和影子都是 Three.js 实时渲染出来的。**世界数学、地形、物件分布、文案、音频合成与联机协议全部沿用**，所以同一条 `z` 坐标上的路、溪、河、湖、长椅和小发现都与原版一一对应。

- 在线试玩：<https://sunset-walk-three.app.workbuddy.host/?sharecode=ZAD6CJP7G4>
- 原版（2D 单文件）：<https://github.com/FDavis348915654/sunset-walk-lite>
- 本仓库（Three.js 重制）：<https://github.com/FDavis348915654/sunset-walk-lite-3d-remake>

![走到日落](docs/screenshots/01-road-sunset.png)

## 快速开始

```bash
node server.js             # 或 npm start，默认 3000 端口（PORT 可覆盖）
# 浏览器打开 http://127.0.0.1:3000
```

- 只需要 Node（≥18，无第三方依赖）。Three.js r170 已经放在 `vendor/three.module.min.js`，**零构建、零外部素材请求**。
- 页面用 ES Module + importmap 加载，所以要走 `http(s)`（`node server.js` 即可）；直接双击 `index.html` 不行。
- 联机：同一个链接 / 同一房间（`?room=房间名`）的人互相可见，单房间上限 60 人；纯静态托管时自动退回单机散步。
- 开发说明、架构、方向约定、踩过的坑和变更历史见 **[docs/开发记录.md](docs/开发记录.md)**。

## 操作

| 动作 | 电脑 | 手机 |
|---|---|---|
| 前进 / 后退 | `W` / `S` 或 `↑` / `↓` | 左下摇杆上下推 |
| 左右平移 | `A` / `D` 或 `←` / `→` | 左下摇杆左右推 |
| 上下左右看 | 按住画面拖动 | 在画面上滑动（横向松手带惯性） |
| 慢慢走 | 按住 `Shift` | — |
| 坐下 / 起身 | `E` / 空格 | 右下「坐一会儿」 |
| 自动走（沿路朝当前面朝的方向） | `F` 或右下「自动走」 | 右下「自动走」 |
| 第一人称 / 俯视角 | `V` 或「视角」 | 右下「视角」 |
| 俯视角点地面走 | 鼠标点击地面 | 点击地面 |
| 暂停 / 继续时间 | `T` | 左上角暂停按钮 |
| 拍照保存 | `P` | 左上角拍照按钮 |
| 音乐开关 | `M` | 左上角音符按钮 |
| 表情 | `G` 或右侧「表情」 | 右侧「表情」 |

## 这一版有什么

- **同一条路、同一场日落**：`pathX / hillsH / groundH / creekX / creekSurf / riverX / riverHalf / riverSurf / zoneAt2 / flowerFieldAt2` 全部从原版移植，天空关键帧 `SKY_K`、太阳高度公式、`phaseName`、`lampLevel`、`BIRDS/LEAVES/FLIES` 参数也一致——走得越远，丘陵、溪谷、河流、湖泊还是原来那些。
- **真正的三维地形**：沿路走廊按「路中心偏移列」生成条带地形（路肩 / 溪谷 / 河岸折线处都有精确列），路面是独立的纹理带（程序化土路贴图：砂砾、磨痕、土斑、落叶），小溪是一条顺流而下的窄水带，右侧是河与湖，水面用自定义 shader 画缓缓顺流漂移的水纹（约 0.8 m/s 的漫步节奏）。
- **植被与道具**：树木、灌木、树苗、草簇、野花 / 花海、芦苇、蕨类、石头按原版确定性随机按 480×480 区块生成，每类一个 `InstancedMesh` 合批，带风吹摆动；长椅（13 个盒体的公园长椅小模型：3 条坐板 + 3 条靠背板 + 扶手 + 金属腿架/立柱/横撑，正面朝路面，只摆在缓坡平地）、路灯（夜里亮灯 + 地面光晕）、路牌都是独立小模型；8 种小发现（野花 / 蘑菇 / 松果 / 羽毛 / 四叶草 / 橡果 / 小石子 / 蒲公英）是落在地面上的低模小物件，只带一圈淡淡的暖色地面光晕。
  生成时会按「物件外廓 + 植物冠幅」剔除相撞的植被（灌木/蕨/花/石/树不会长进长椅、路灯、路牌和小发现里），灌木与石头整丛都不压路面。
- **天空与光**：渐变穹顶 + 太阳（**东升西落**：从身后东侧升起、经南侧天空转到前方西侧落下，一天方位角 360° 连续；圆盘 + 光晕 + 贴地平线的暖色霞光带，沉到远山脊线后面会被挡住）+ 月亮 + 闪烁星星 + 半透明云团 + 飞鸟；跟随 `SKY_K` 的半球光 / 主日光（带阴影，太阳落山后自动关闭）/ 逆光补光 / 月光，雾色与地面远处按 `fogCol` 混合。
- **第一人称与俯视角是同一片世界**：第一人称是透视相机（FOV 沿用原版的竖屏 / 横屏规则、头部轻微起伏、坐下时眼高降到 42）；俯视角是另一台俯拍透视相机，点地面用 Raycaster 打到地形上走过去，拖拽平移，松手回到身上；自己的低模小人只在俯视里出现（站立 / 走动 / 坐姿各有姿态）。
- **完整玩法逻辑**：时间流逝（约 175 秒一昼夜）、随机出生点、坐下 / 起身 0.52 秒平滑过渡并转向椅面、自动走（沿路朝当前面朝的方向走，面朝来时那头就沿路往回走；拖视角时暂停回正 2.2 秒）、世界边缘空气墙、8 种小发现拾取、设置与统计写 `localStorage`（`sunset_set / sunset_stat / sunset_find / sunset_pick`）、拍照生成带白边和落款的 PNG、文案轮换与日落入夜提示。
- **音频**：与原版同一套纯 WebAudio 合成（风声底噪、C 大调分解和弦、脚步、鸟鸣、虫鸣、拾取 / 坐下 / 快门音效）。
- **联机**：`server.js` 复用原版协议（`pos / emote / ping / pong / welcome / bye`、`sid` 会话宽限 8s、断线退避重连、僵尸连接探活），**可以和原版客户端进同一个房间**。对端是小人 + 头顶名字牌 + 8 种表情气泡，坐姿 / 行走动画同步；**人物朝向始终跟本人相机 yaw 同步**（站着、走着、坐着都一致，两个人面对面时各自看到的就是对方的脸）。
- **人物低模**：Q 版比例的高面数小人（躯干/头/头发 24~28 段、圆领 + 脖子、正面有眼睛；髋-膝两段腿 + 圆头鞋，走路时小腿自然屈膝，坐姿大腿前伸、小腿垂下搭在椅面前缘）。
- **长椅 4 个座位**：椅面沿宽度分成 4 个等距槽位（间距 19.5，人物含手臂也不重叠）。坐下时先排除联机伙伴已坐的槽位（按伙伴广播的位置 + `s=1` 推断，不改协议），再坐离自己最近的空位；4 个位子都被占了会提示「长椅坐满了」，不允许再坐同一张。
- **会动的小生命**：蝴蝶是带前后四片翼（绕体轴上下扇动、翅根到翅尖渐变）的小模型；落叶是带中脊的叶片模型；夜里还有路两侧的萤火虫与头顶星空。

| 日落土路 | 湖 |
|---|---|
| ![日落土路](docs/screenshots/01-road-sunset.png) | ![湖](docs/screenshots/02-lake.png) |
| **俯视（坐着）** | **公园长椅** |
| ![俯视](docs/screenshots/03-top-sitting.png) | ![长椅](docs/screenshots/06-bench.png) |
| **联机伙伴** | **小发现（卵石）** |
| ![伙伴](docs/screenshots/07-peer.png) | ![卵石](docs/screenshots/08-pebble.png) |
| **蝴蝶（真实翼形）** | **夜里的路灯** |
| ![蝴蝶](docs/screenshots/09-butterfly.png) | ![夜灯](docs/screenshots/10-lamp-night.png) |

## 目录结构

```text
sunset-walk-lite-3d-remake/
├── index.html               UI / CSS / importmap 入口（界面与原版一致）
├── server.js                零依赖静态服务 + 同源 WebSocket 房间广播（ESM，协议同原版）
├── package.json             "type": "module"，npm start 即 node server.js
├── vendor/three.module.min.js   Three.js r170（本地化，无 CDN 依赖）
├── src/
│   ├── world.js             世界数学 / 地形函数 / 配色关键帧 / 区块生成 / 文案 / 小发现数据
│   ├── sky.js               穹顶 shader / 太阳 / 月亮 / 星星 / 云 / 远山 / 飞鸟 / 全局光照与雾
│   ├── terrain.js           走廊地形分段网格 / 土路纹理带 / 小溪与河流水面 shader / 射线拾取
│   ├── vegetation.js        区块实例化植被 + 长椅 / 路灯 / 路牌 / 小发现模型 + 风吹注入
│   ├── actors.js            人物低模（站 / 走 / 坐）/ 联机伙伴名字牌与表情气泡 / 蝴蝶落叶萤火虫
│   ├── audio.js             WebAudio 实时合成
│   ├── net.js               WebSocket 联机客户端（协议兼容 sunset-walk-lite）
│   └── main.js              渲染器 / 相机 / 输入 / 状态机 / 主循环 / 拍照 / 测试钩子
├── tools/shot.mjs           无头 Chrome（CDP）驱动脚本：截图 + 执行场景步骤 + 收集报错
├── docs/
│   ├── 开发记录.md           架构、约定、踩坑、协议、验证与变更历史（继续开发先看这个）
│   └── screenshots/         README 截图
└── LICENSE                  MIT
```

## 验证（`tools/shot.mjs`）

```bash
node server.js &                                   # 起服务
# 写一份步骤 JSON，例如 [{"wait":2200},{"eval":"window.__walk.start({clock:.56})"},{"shot":"a.png"}]
node tools/shot.mjs http://127.0.0.1:3000/ steps.json out/
```

页面内置调试钩子 `window.__walk`：`state`（位置 / 时刻 / 视角 / 坐姿 / 联机人数 / 区块数）、`start(opts)`、`tp(x,z,yaw)`、`look(yaw,pitch)`、`setClock(t)`、`setPaused(b)`、`setTop(b)`、`sitNearest()`、`stand()`、`info()`（draw calls / 三角数 / 雾距）、`pick(nx,ny)`（NDC 射线查物体）、`net / sky / terrain / veg / life / peers / scene / renderer`。
URL 参数也支持：`?z=1200&x=0&clock=0.58&top=1&room=test`（`x` 是相对路中心的偏移，方便直接跳到某段路）。

已实测通过：昼夜五个时段、小溪 / 河岸 / 湖面、长椅坐下与俯视坐姿、W 前进与拖动视角、自动走（双向）、俯视点地面寻路、切视角不打断、拾取小发现、拍照、表情面板、帮助面板、伪对端 WebSocket 联机的名字牌 / 表情气泡 / 坐姿 / 朝向同步、长椅 4 座与坐满拒绝；桌面 1280×800（RTX 5060 / ANGLE D3D11）约 170 draw calls、16 万三角、~50fps（垂直同步上限附近）。

## 与原版的差异 / 取舍

- 渲染从「2D Canvas 背景 + 自研 WebGL 深度叠加层」换成标准 Three.js 场景（Lambert 光照 + 阴影贴图 + 线性雾），所以**光影是真实的三维光照**：树影会随太阳高度拉长、被远山遮住的太阳会自然沉没；原版 2D 里手绘的椭圆树影、平涂远山改成了投影阴影和两层环形山脊网格。
- 俯视角从 2.5D 压扁绘制改成了真实的俯拍透视相机，因此远近有透视缩放，不再是等距 2.5D。
- 云从平面椭圆改成半透明球团簇；表情里的 emoji 仍依赖系统 emoji 字体（无 emoji 字体的环境会显示方框）。
- 没有做原版那套 2D 回退路径（没有 WebGL 时会直接提示换浏览器）；也没有原版的动态分辨率逻辑，固定按设备像素比渲染（触屏上限 1.5×、桌面 2×）。
- 需要经 http 访问（ES Module），不能像原版单文件那样 `file://` 双击即玩。

## 版本

当前版本：**v2.0.6**（左下角显示，每次改动递增；`index.html` 里 `#ver`、`#veilVer` 与 `src/main.js` 的 `VER` 一起改）。

## 许可

MIT（与原项目一致）。世界规则、文案与联机协议来自同一作者的原版 [sunset-walk-lite](https://github.com/FDavis348915654/sunset-walk-lite)，重制部分同样以 MIT 发布。
