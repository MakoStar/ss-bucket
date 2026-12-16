# AGENTS.md

本文件供 AI 编程助手快速理解 ss-bucket，也供相关项目（如 [stellasora-cn-uncensor](https://github.com/undefined-ux/stellasora-cn-uncensor)）的 AI 助手参考、复用其中的清单合成与资源覆盖逻辑，仅作为辅助开发参考，完善塔塔社区的工具。

## 项目简介

ss-bucket 是 StellaSora 的反和谐资源路由与存储桶工具：从 JP 服拉取最新资源清单与补丁链，合成当前生效的完整清单，筛选 CN 服需要覆盖的 bundle 并下载合并，最终产出客户端可用的覆盖清单 `ss_<platform>.mani` 与合并后的资源文件，由 CI 上传到 Cloudflare R2 提供下载。

- 目标服：CN，源服：JP，平台：`win`、`and`、`ios`
- 技术栈：TypeScript + tsx + Node 24，依赖 `unity-asset-reader`、`seek-bzip`
- 外部工具：`ResourceFetcher`（来自 `MakoStar/ss-resource-fetcher`，由 `src/tool.ts` 自动下载）

## 快速命令

```bash
pnpm install --frozen-lockfile
pnpm run typecheck                  # 类型检查
pnpm run pipeline --skip-download   # 只生成清单与计划，不下载
pnpm run pipeline --platforms win   # 单平台完整流程
pnpm run pipeline --verbose         # 显示 ResourceFetcher 详细输出
```

配置见 `ss-bucket.config.json`，默认值见 `src/config.ts`。

## 核心原理

### 客户端清单机制

- 服务端 `ss_<platform>.mani`（root）只是版本根，行格式：`bundle名.unity3d|hash|size|crc|`
- 热更波次清单 `p_<序号>_<tag>.ss_<platform>.mani` 头部含 `$RES_VER`、`$CLIENT_VER`、`$GAME_VER`、`$CLEAR_EXPIRED_FILES`，以及 `$BIN_DIFF_PATCH_FILE:补丁名|补丁hash|size|@基线hash|U/N`
  - `U` 为 bsdiff 增量补丁，`N` 为整文件替换补丁
- `resource_manifest.json` 是历史补丁并集，不能直接当作当前生效状态：新资源只以 `p_X_tag.文件名` 形式存在，裸名 hash 也是旧值
- 客户端本地清单 = root mani + 当前版本线补丁链合成后的快照：裸名、每文件一条、带最终 `hash|size|crc`、过期文件已清理

### 流水线

1. `prepareRegionPlatform`（`src/fetcher.ts`）：用 ResourceFetcher 拉取 root mani、全部 `p_X_m.ss_<p>.mani`、`ss_<p>_add.mani`、依赖图 `<p>.unity3d`、`res_meta.unity3d`；拉清单阶段 `MERGE_PATCH=false`
2. `synthesizeManifest`（`src/synth.ts`）：按 `$RES_VER >= base RES_VER` 选当前版本线（补丁序号跨大版本会重置），取该线最后一个补丁 mani 的资源行作为快照，叠加 `ss_<p>_add.mani`，合并版本头（`$RES_VER` 取最大，`$CLIENT_VER`/`$GAME_VER` 取最高版本）
3. `applySynth`（`src/main.ts`）：用合成清单修正两服解码清单——删除不在合成清单中的过期条目、补入仅存在于补丁键的新资源、用合成 hash 覆盖旧 hash
4. `computePlan`（`src/plan.ts`）：筛选 `targetsRegex` 目标，按依赖图（`src/graph.ts`）做限制深度的依赖闭包；同 hash 的跳过；其余生成覆盖项
5. `downloadPlatform`（`src/fetcher.ts`）：写 `uncensor_list.json`，调 `ResourceFetcher uncensor -c` 按官方补丁链自动合并下载（支持 base+U、仅 base、N 新文件、N→U 无 base 链）；产物在 `output/Uncensor/Resource/<region>/<platform>/`
6. 孤儿补丁回退：解码清单中存在但不在任何波次 `$BIN_DIFF_PATCH_FILE` 中的补丁（如 and 平台的 `p_8_u.*`）会让 fetcher 的 `apply_order` 错位，`detectOrphanPlans` 检出后用 `mergeOrphanPlans` 在本地按有效补丁链应用 `src/bsdiff.ts` 的 BSDIFF40 补丁
7. 校验与写出（`src/main.ts`、`src/overlay.ts`）：MD5 必须等于计划 hash，size 回填，crc 为 0 时用 `unity-asset-reader` 计算内容 CRC32；写出 `output/res/<platform>/ss_<platform>.mani` 与 `work/ss_<platform>.mani`

## 关键文件

| 文件 | 说明 |
| --- | --- |
| `src/synth.ts` | 合成当前生效完整清单，版本线判定，头部合并 |
| `src/fetcher.ts` | 同步清单、uncensor 下载、孤儿补丁检测与回退合并 |
| `src/plan.ts` | 读取清单、计算 targets/依赖闭包/skipSame 覆盖计划 |
| `src/bsdiff.ts` | 本地应用 BSDIFF40 补丁（`off_t` 为 sign-magnitude 编码，bzip2 用 `seek-bzip`） |
| `src/main.ts` | 主流程编排、下载后校验、产物写出 |
| `src/overlay.ts` | 生成客户端覆盖清单 |
| `src/graph.ts` | 解析 AssetBundle 依赖图 |
| `src/resmeta.ts` | 解析 res_meta 路由/分组/覆盖表 |
| `src/tool.ts` | 下载安装 ResourceFetcher |
| `.github/workflows/run.yml` | 手动触发流水线、提交清单、上传 R2 |

## 产物与客户端对接

`output/res/<platform>/` 下是可直接用于反和谐补丁服务器的内容：

```text
output/res/win/
  ss_win.mani
  char_2d_10801.unity3d
  ...
```

名单格式示例：

```text
$RES_VER:2612160022
$CLIENT_VER:2.0.0
$CLIENT_VER_COMP_MODE:TARGET
$GAME_VER:2.2.0
$CLEAR_EXPIRED_FILES:0
char_2d_10801.unity3d|196388c7bec5a9d3fe01a306934a8d8d|3725160|1892551844|
```

对接要点：

- 清单中的 `hash` 是 bundle 的 MD5（小写），`size` 是字节数，`crc` 是内容 CRC32
- 清单只包含 CN/JP 内容不同的覆盖项，这些 bundle 必须在同一路径可下载
- `$RES_VER` 取 `max(目标合成清单 RES_VER, 当前时间 yymmddHHMM)`，避免低于客户端已装版本被跳过
- `$CLEAR_EXPIRED_FILES:0`，覆盖清单不主动清理客户端已持物
- 客户端可通过 `client_config.ini` 的 `PatchResServerUrl` 指向托管了这些覆盖清单与 bundle 的服务；ss-bucket 本身只负责产生产物并上传到 R2（`worker/_worker.js` 是 R2 的只读转发网关）

## CI 流程

`.github/workflows/run.yml`：

- 手动 `workflow_dispatch` 触发，跑 `pnpm run pipeline --platforms ...`
- 若 `work/*_manifest.json`、`work/index.json` 有变化自动提交
- `aws s3 sync output/res s3://<bucket>/res --delete` 上传到 Cloudflare R2
- 上传使用单次 PUT（`multipart_threshold=200MB`）规避 R2 分片 `InvalidPart`，并发 4，失败退避重试 5 轮
- 不使用 Actions cache

## 给其他项目 AI 助手的提示

- 若需要复现「合成最新客户端清单」逻辑，优先参考 `src/synth.ts` 与 `src/fetcher.ts`
- 若需要实现补丁合并或排查 hash 不一致，参考 `src/bsdiff.ts` 及 `detectOrphanPlans`/`mergeOrphanPlans`
- 若需要直接提供服务，可复用本仓库 CI 产出的 `work/` 清单与 R2 `res/<platform>/` 目录结构
- 相关项目：[undefined-ux/stellasora-cn-uncensor](https://github.com/undefined-ux/stellasora-cn-uncensor)
