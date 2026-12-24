# 脆脆工坊 3D · Crackle

浏览器里的 3D DIY 脆皮捏捏（crunchy shell squishy）。打开网页就能玩，不用安装。

**在线体验：https://vinsliu626.github.io/Crackle3D/**（需要支持 WebGL2 的浏览器）

- **真软体**：低密度四面体物理网格（约 600–900 节点）用 XPBD 求解；局部凹陷、鼓起、压力传导、慢回弹、塑性、体积保持都来自求解器，高密度视觉网格（6k–12k 顶点）由它驱动。没有整体缩放、预制动画或贴图位移。
- **真脆壳**：壳是预先切好的不规则瓦片网络，哪条边界断开由实时测得的应力决定；裂纹从受力点开始、沿应力集中扩展，碎片变成刚体掉落、翻滚、弹跳，也会粘回黏稠的填充物上。
- **真爆浆**：内芯里可以注入最多 6 个夹心囊（28 种夹心：果酱、蜂蜜、牛奶、彩珠、隐藏爱心……，可以再套一层）。囊内压强来自求解器，捏到囊壁撑不住才破；壳没裂开就流不出来；流出多少，囊就瘪多少。没有预制的爆浆动画。
- **14 种把玩工具**：手指、双侧挤压、揉捏、拉伸、扭转、滚压、切割、戳刺、剥离、刮除、压板、滚筒、镊子、挤出夹心。切割真的把软体网格切成两块，戳出来的孔真的会漏。
- **物理驱动的 ASMR**：接触、裂纹、碎裂、剥落、囊破、流出、切割、刮擦、装饰脱落等物理事件决定每个声音的音量、音高、声像和音色；声音由断裂模型（一串大小不一的微小断裂，没有振荡器和扫频）和放慢的真实 CC0 录音叠加，设置里可以调“音色”柔和或清脆。
- **选项都有效果图**：模具、内芯、夹心、脆壳、花纹、表情、装饰的卡片，都是用游戏自己的物理和渲染器真的做出来、按下去、捏爆之后拍的（`npm run pictures` 重拍）。
- **3D 工作台**：选模具 → 调填充 → 搅拌倒模 → 包夹心 → 加颗粒 → 脱模 → 裹脆壳 → 涂颜色 → 贴装饰 → 完成，每一步都能直接用手做（倒料、滴色、搅拌、倾倒、注射、掰开模具、照固化灯、刷、喷、刮、画、贴、裱花），也能跳过。33 个预设模具，还可以拉伸、拼接、雕刻、切一刀或自己画轮廓；内芯按比例混合材料；最多 4 层壳，每个地方的厚度和材料都可以不同。所有形状都走同一条几何/物理管线。
- **15 个示范配方和随机配方**：都是普通配方，可以直接玩，也可以拿来改。
- **收藏**：IndexedDB 保存配方，也能把捏到一半的样子存起来，下次接着捏；复制、删除、JSON 导入导出、分享链接（只带配方）；PWA 可离线。

## 运行

需要 Node 20+（开发时用的是 Node 24.11）。

```powershell
npm install
npm run dev        # http://127.0.0.1:5183
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # http://127.0.0.1:4183 预览构建结果
```

`dist/` 是纯静态文件（相对路径 `base: './'`），可以放到任何静态托管的任意子路径。

部署：每次推送到 `main`，`.github/workflows/deploy.yml` 会在 GitHub Actions 里 `npm ci && npm run build`，把 `dist/` 发布到 GitHub Pages。

## 测试

```powershell
npm test           # Vitest：软体/脆壳/碎片、切割和工具、夹心、涂装、装饰、工作台、音频、存档、33 个模具、15 个示范配方、极端配方（分两份并行约 2.5 分钟）
npm run e2e        # Playwright：构建后在本机 Chrome 里跑真实输入、截图和性能采样
```

e2e 默认使用本机已安装的 Google Chrome（`PW_CHANNEL=msedge` 改用 Edge；`PW_CHANNEL=` 留空则用 Playwright 自带 Chromium，需要先 `npx playwright install chromium`）。截图和测量数据写到 `e2e/results/`，汇总见 [TEST_REPORT.md](TEST_REPORT.md)。

## 操作

| 桌面 | 手机 |
|---|---|
| 左键按住：按压，按得越久越深 | 单指按住：按压 |
| 按住拖动：揉搓 | 单指拖动：揉搓 |
| 右键拖动 / 拖动空白处：旋转视角 | 双指同向移动：旋转视角 |
| 滚轮：缩放 | 双指张合（未接触捏捏时）：缩放 |
| 空格 / 「两侧挤压」：双侧挤压 | 双指捏合：双侧挤压 |
| Shift 拖动 / 「拉伸」：捏住拉扯 | 双指在捏捏上张开：拉伸 |
| 选「切割」：从捏捏旁边按住划过去 | 同左 |

## 目录

```
src/geometry   SDF 模具 → 四面体网格、视觉表面、壳瓦片、嵌入权重（在 Web Worker 里构建）
src/physics    XPBD 软体、脆壳断裂、碎片刚体、夹心流体、工具（手指/挤压/捏取）、事件总线、材质；core.ts 是在 Worker 里运行的物理核心
src/craft      工作台的搅拌碗、倒模、注射等工位（不属于物理核心的 World）
src/audio      导演（事件→声音计划，纯逻辑，有单测）与 Web Audio 引擎
src/render     three.js 舞台、灯光、SSS 近似、捏捏视图、夹心液面、花纹
src/game       固定步长循环、输入、物理客户端与镜像（physics.ts）、配方、示范配方与随机配方（demos.ts）、画笔、DIY 流程、资源加载
src/store      IndexedDB 存档、导入导出、分享链接
src/ui         各个页面与 HUD
src/workers    模具构建 Worker、物理 Worker
tests          Vitest 单元/物理测试
e2e            Playwright 端到端测试与 results/
public         音频素材（CC0，见 public/audio/LICENSES.md）、图标、manifest、service worker
```

## 文档

[PHYSICS.md](PHYSICS.md) · [AUDIO.md](AUDIO.md) · [ART_DIRECTION.md](ART_DIRECTION.md) · [PERFORMANCE.md](PERFORMANCE.md) · [TEST_REPORT.md](TEST_REPORT.md) · [PROGRESS.md](PROGRESS.md) · [AGENTS.md](AGENTS.md)

## 素材许可

- 代码：本项目原创。
- 音频：两段 Freesound 录音，均为 CC0 1.0，详见 [public/audio/LICENSES.md](public/audio/LICENSES.md)。其余声音全部在浏览器里实时合成。
- 3D 模型、纹理：全部由代码生成（SDF 模具、程序化花纹），没有第三方模型或贴图。选项和示范配方的图是用游戏自己渲染的。
- 依赖：three（MIT）、vite（MIT）、vitest（MIT）、@playwright/test（Apache-2.0）、typescript（Apache-2.0）。
