# Watch Compatibility & Gen-2 GPS Fusion Engine

本文档总结 `openRunner` v0.1.33 起支持的 **8 大运动手表 / 传感器品牌** 兼容矩阵，以及新一代 **10x GPS 与后腰带 3D 姿态融合引擎** 的架构与核心算法。

*This document summarizes the **8 supported watch & footpod brands** and the **Gen-2 3D orientation-invariant GPS + IMU fusion engine** introduced in `openRunner` v0.1.33.*

---

## 1. Watch & Sensor Brand Compatibility Matrix (8 Brands)

所有品牌均通过统一的 `watchAdapter` (`packages/core/src/formats/watchAdapter.ts`)、`tcxFit.ts`、`gpx.ts` 与 `loopCalibrator.ts` 管线处理。

| Brand (品牌) | Supported Formats (支持格式) | FIT Manufacturer ID | Cadence Normalization (步频归一化) | Smart Recording & Pause Slicing (采样与暂停切分) | Elevation Source (海拔来源) | Brand Quirks Handled Automatically (自动处理的品牌特性) |
| --- | --- | --- | --- | --- | --- | --- |
| **Garmin (佳明)** | `.fit`, `.tcx`, `.gpx`, Strava `.zip` | `1` | 单脚 RPM（含 FIT `fractional_cadence` field 53 `/128` 缩放）整段判定一次 → 双脚 SPM；慢走 `100 spm @ 1.3 m/s` 绝不翻倍 | 解析 FIT `event` 定时器启停（`type 1/4/8/9`）；识别 `1–6s` Smart Recording 曲线并触发弧长补偿 | Barometric / GPS（自动写入 `elevationSource`） | 兼容第三方/旧款 `.fit` CRC（`ignoreFitCrc: true`）；保留 `watch_authoritative` 圈距 |
| **COROS (高驰)** | `.fit`, `.tcx`, `.gpx`, Strava `.zip` | `129`, `294` | 同整段判定规则（单脚 RPM → 双脚 SPM） | 支持 `1Hz` 与 Smart Recording 识别、显式定时器暂停及隐式停顿切分 | Barometric / GPS | 同时识别 `129` 与 `294` 双官方制造商 ID；多路径毛刺抑制保留手表里程 |
| **Apple Watch** | `.gpx`, `.tcx`, Strava `.zip`, Health Connect | —（按 `creator` / namespace 识别 `WorkOutDoors`、`HealthKit`、`com.apple.`） | 解析 `gpxtpx:cad` 等扩展标签并整段判定（不抖动） | 多 `<trkseg>` 间隙（`≥ 5s`）转为半开暂停区间；起跑前静止漂移点非破坏性标记 `isPaused`（`trimmedPreRunPoints`） | GPS / Barometric | 自动兼容 `WorkOutDoors` / Apple Health 导出的多段 GPX 与自定义 HR/Cadence XML 命名空间 |
| **华为 (Huawei / Honor)** | `.tcx`, `.gpx`, `.fit`, Strava `.zip`, Health Connect | `348` | 整段判定单/双脚口径并归一化为 SPM | 显式暂停与单圈内隐式停顿检测，严格保证 `0 <= movingSec <= elapsedSec` | GPS / Barometric | 识别 `HUAWEI Health`、`com.huawei` 及低优先级 `Health` 创建者标签；兼容非标准 XML 扩展 |
| **小米 / Zepp (Amazfit)** | `.tcx`, `.gpx`, `.fit`, Strava `.zip`, Health Connect | `339` | 整段判定（如 `88 rpm → 176 spm`），避免单点异常翻转 | 单 `<Lap>` 内长时补水停顿（如 `156s`）自动检出并记入 `distanceAudit.implicitPauseCount/Sec` | GPS / Barometric | **重点加固**：多路径漂移里程按手表权威 `<Lap><DistanceMeters>` 校准；支持公园 **8 字绕圈（Figure-8）切弯漏记** 自动审计与修复候选（`loopCalibrator.ts`） |
| **Suunto (颂拓)** | `.fit`, `.tcx`, `.gpx`, Strava `.zip` | `23` | 整段判定单/双脚口径 | 支持显式/隐式停顿切分与 Smart Recording 识别 | Barometric / GPS | 识别 `Suunto` / `sports-tracker` / `Spartan` 等导出标记 |
| **Polar (博能)** | `.fit`, `.tcx`, `.gpx`, Strava `.zip` | `123` | 整段判定单/双脚口径 | 支持 `<trkseg>` 间隙暂停切分与全圈时间钳制 | Barometric / GPS | 识别 `Polar Flow` / `Vantage` / `Grit X` / `Pacer Pro` 导出文件 |
| **Stryd (步态功率计)** | `.fit`（独立文件或主表配件）, `.tcx` | `95` | 保持高置信度步频流口径 | 与主表共享定时器事件与采样模式 | Barometric / 电源估算 | 当 `95` 与主表制造商（如 Garmin `1`）同现于 `device_info` 时，**保留主表 `brand`** 并置位 `hasStrydAccessory: true` |

> **说明**：FIT SDK 开发占位 ID `255`（`development`）被刻意映射为 `unknown`，避免错误归类到 Apple 或小米。

### Unified 3-Tier Distance Audit (`ActivityDistanceAudit`)

每次导入均生成可审计的 `distanceAudit`：
1. **`watch_authoritative`**：当手表汇总距离（FIT `session` / TCX `<Lap><DistanceMeters>` / GPX `<totalDistance>`）存在且合理时优先采用，防止多路径漂移虚增配速和伪造 PR（如 5K/10K 最佳成绩）。
2. **`loop_calibrated`**：`loopCalibrator.ts` 在无权威距离且用户/调用方显式开启 `autoApplyLoopCalibration`（且 `confidence >= 0.6`）时，用健康圈中位/参考周长 `L_ref` 校准闭合圈、操场椭圆或 8 字绕圈切弯缺口，并原样保留进出环路里程。
3. **`rts_reconstructed` / `raw_track`**：无手表汇总距离的纯轨迹文件走双向 RTS 平滑重建或保守原始轨距。

---

## 2. Gen-2 Live GPS & Rear-Waistband Fusion Pipeline

新一代引擎分为 **Android 原生采集层**、**核心实时融合层**、**跑后全局重建层** 三部分：

### A. Android Native Telemetry (`OpenRunnerTelemetryManager.kt`)
- 独立 `HandlerThread("openrunner-imu")` 采集高频传感器，回调零分配并带 generation 保护。
- **3D 重力朝向估计 (`upHatBody`)**：优先级 `TYPE_GAME_ROTATION_VECTOR` → `TYPE_GRAVITY` → 0.25 Hz 加速度计低通滤波（偏航转弯时降低更新增益防止离心力污染）。
- **无偏 GNSS 卫星去重**：按 `(constellation shl 16) or svid` 去重双频信号，输出 `top4AvgCn0DbHz` 与 `l5UsedCount`。
- **1 Hz 帧环形缓冲**：600 槽无丢帧回放缓冲，通过 `onNativeFusionFrame` 推送实时帧，并通过 `readBufferedFramesAfterAsync` 支持锁屏/后台恢复后的精确增量补齐（JS 侧由 `subscribeNativeFusionFrames` 与 `readBufferedNativeFramesAfter` 消费）。

### B. 3D Orientation-Invariant IMU & Coordinated-Turn KF (`imuKinematics.ts` + `paceSmoother.ts`)
- **任意佩戴姿态不变性**：无论是前裤兜竖放、后腰带横放后仰 18°，还是斜插 43°，均通过 `upHatBody` 将三轴加速度与角速度投影至重力竖直轴与水平切面。
- **步频与防抖**：双级 RBJ `1.8–4.2 Hz` 带通滤波 + `235 ms` 不应期 + 自适应阈值 + 过零锁定，过滤拉链兜 `7.5 Hz` 双倍弹跳噪声；依据水平摆动 RMS、陀螺 RMS 与奇偶步间对称性自动识别 `pelvis_pocket` 与 `arm_or_hand`。
- **CCW 偏航角与转弯滤波**：`omega_yaw = +dot(gyro, upHat)`（北向跑者右转 90° → `deltaHeadingRad ≈ -π/2`），驱动 `coordinatedTurnCoefficients` / `propagateCoordinatedTurn` 与 `chordToArcFactor` 弧长补偿，对零均值小噪声保持零系统虚增。
- **动态步幅与 U 型弯保护**：树荫/林荫道变配速提速时结合 `cadenceSpm` 与 `verticalOscillationRmsG`（冲击代理）快速跟进；急转弯/掉头后触发 `U-turn` 卫星切换阻尼（5× 测量噪声膨胀 + 0.25× 速度增益保护），同时避免方差矩阵失真。
- **气压高度无缝切换**：存在有效 `baroRelativeAltM` 时切换为气压计相对海拔用于爬升与坡度计算。

### C. Post-Run Global RTS Smoother & Zero-Phase GAP (`trajectoryReconstructor.ts` + `gap.ts`)
- **双向 RTS 平滑**：4 状态常速模型 `[E, N, vE, vN]` + 精确变间隔连续白加速度过程噪声 `Q(dt)`（适配 1 Hz 及 1–6s Smart Recording）+ Huber 外点膨胀（`z > 2.2`）+ Joseph 形式协方差更新 + `4×4` Cholesky 后向求解，全部采用扁平 `Float64Array`，3 小时马拉松（10,800 点）百毫秒级完成。
- **Hermite 弧长防过冲**：4 点 Gauss-Legendre 积分配合切线钳制与 U 型弯零位移保护（`guardedHermiteArcLength`），杜绝折返虚增里程。
- **零偏高斯局部线性坡度滤波**：`smoothElevationByDistance`（GPS 32m FWHM / 气压 12m FWHM）消除平地 `±1.2m` 高程噪声带来的 GAP 偏差，同时精确保持恒定坡度（如 6% 连续爬坡）的 Minetti 能量代价比例。
- **亚秒级分段插值**：`WorkoutRunnerEngine` 在多秒批处理 tick 跨越 `1000m` 或距离/时间训练步边界时发射精确亚秒插值时间戳，并将剩余距离与时间无损结转至下一步骤。

### D. Repeated-Loop Manifold Audit (`loopCalibrator.ts`)
- 识别 `oval`（标准操场）、`figure_eight`（公园 8 字交叉环路）与 `closed_loop`（普通闭合环路）。
- 排除交叉颈口（neck）后选取锚点，使用 30–50m 航向/上下文匹配追踪单调圈数，剔除 GNSS 切弯损坏圈以估算健康参考周长 `L_ref`，并将环路外的接近与冷身里程原样相加。
- 对折返跑（out-and-back）、点到点（point-to-point）及零面积折返穿梭（shuttle）严格返回 `null`。

---

## 3. Automated Verification

- `packages/core/test/gps-fusion-rts.test.ts`：后腰带 3D 姿态不变性、180° 掉头卫星切换、400m 操场 1Hz/4s 采样与直线零虚增、林荫道提速、平地 GAP 零偏、Hermite 过冲保护、亚秒级 `WorkoutRunnerEngine` 切分、10,800 点 RTS 性能基准。
- `packages/core/test/watch-compat-loop.test.ts` & `packages/core/test/watch-adapter-loops.test.ts`：8 大品牌 ID/格式/步频/暂停/ Stryd 配件兼容性、小米 8 字绕圈切弯与半马水站停顿/多路径毛刺防御。
- `apps/mobile/test/sqlite-fk-upserts.test.mjs`：原生融合帧桥接与文档契约静态校验。
