# 07｜Spec：笔记本电脑 AI 导购 Agent V1.0 技术与交互工程规格

## 文档信息

| 字段 | 内容 |
| --- | --- |
| 项目名称 | 笔记本电脑 AI 导购 Agent |
| 产品版本 | V1.0 MVP |
| 文档版本 | v1.0 |
| 文档状态 | 初稿待评审 |
| 对齐上游 | `02_PRD.md`（v1.0）、`03_Agent_Harness.md`（v0.7）、`04_Data_Tools.md`（V1.0）、`05_Evaluation.md` / `05b_Dev_Verification.md` / `05c_Eval_Cases_100_V1.0.xlsx`（V1.0 初稿）、`06_Development_Plan.md` |
| 目标读者 | 全栈 / Agent 研发（含 Codex 等编码代理）与 QA，用于直接对照编码实现 |

### 已拍板基线（本文直接按此落地）

1. **技术栈**：Next.js（App Router）+ TypeScript，直接落位仓库已有目录（`scripts/`、`src/{app,components,agent,tools,rules,lib}/`、`tests/{rules,agent,e2e}/`）。
2. **模型接入**：接入 OpenAI 官方 API（仅服务端调用），默认模型 `gpt-6.2-sol`，通过 `.env.local` 的 `OPENAI_API_KEY` 与 `OPENAI_MODEL` 配置；支持环境变量覆盖，严禁暴露到前端或提交 Git。
3. **数据口径**：直接按 `data/` 下 5 份原始静态文件照读，不改动原表（含 `ZOL-2130961` 的 `1.2kg` / `165Hz` 按原表照读）；构建期用离线 ETL 脚本生成 `data/runtime/products.json` 与 `data/runtime/game-rules.json`。
4. **会话存储**：遵循 PRD“刷新/关页即清空”，仅使用服务端进程内内存维护 `SessionState`（带空闲 TTL 清理与单会话并发锁），不引入外部数据库或 Redis。

---

## 一、依赖清单、环境变量与代码目录规划

### 1.1 运行时与核心包清单

本地已核验工具链为 `Node.js v22.x` + `Python 3.12`。实际执行 `npm install` 时按 `06_Development_Plan.md` 核验最新稳定版本并提交 `package-lock.json` 锁文件，不在规格阶段伪造未安装的精确补丁号。

| 类别 | 包 / 工具 | 推荐基线 | 职责说明 |
| --- | --- | --- | --- |
| 应用框架 | `next` / `react` / `react-dom` | Next.js 15（App Router）+ React 19 | 页面路由、侧边浮窗前端、服务端 Route Handlers（`src/app/api/**`） |
| 类型与校验 | `typescript` / `zod` | TS 5.x / Zod 3.x | 强类型接口、API 入参校验、Tool 入参校验、OpenAI Structured Outputs Schema |
| 游戏名读音核对 | `tiny-pinyin` | 1.x | 服务端用普通话拼音核对模式 1 提出的游戏映射，识别同音错字和拼音缩写 |
| 模型 SDK | `openai` | OpenAI Node SDK 官方最新稳定版 | 仅服务端调用 OpenAI API，支持 Structured Outputs、Function Calling 与 `AbortSignal` |
| 服务端隔离 | `server-only` | latest | 置于 `src/lib/openai.ts`、`src/agent/*`、`src/tools/*` 顶部，防止误导入客户端构建 |
| 样式与图标 | `tailwindcss` / `lucide-react` | Tailwind v4（或 v3） / lucide-react | 侧边浮窗、3 卡网格、4 列对比表样式与轻量图标（收起、重开、重试、勾选） |
| 单测 / 模拟测 | `vitest` / `@testing-library/react` / `jsdom` | Vitest 2.x+ | `tests/rules/`（L1 确定性规则）与 `tests/agent/`（L2 模拟模型/工具下的 Harness 状态机） |
| 端到端测试 | `@playwright/test` | Playwright 1.x | `tests/e2e/`（L3 浏览器浮窗交互、无横向滚动断言、端到端主流程） |
| 脚本执行 | `tsx` / Python 3 标准库 | Python 3.12（零第三方库） | `scripts/build_v1_runtime_data.py` 沿用 `scripts/audit_v1_data.py` 零依赖解析 Excel/CSV |

> 不引入 LangChain / LangGraph 等重型抽象框架：V1.0 仅有 3 种受控模式、2 个本地只读工具与固定四道发布检查，原生 TypeScript + `openai` SDK + `zod` 更易调试、可控且完全贴合 `03 Agent Harness` 的门禁与 Trace 要求。

### 1.2 环境变量与安全边界

`.env.local` 仅存本地服务端，已被 `.gitignore` 忽略；同步更新 `.env.example`（只放占位符，绝不填真实 Key）：

```dotenv
# === 必填：模型访问（仅服务端读取，严禁 NEXT_PUBLIC_ 前缀）===
OPENAI_API_KEY=
OPENAI_MODEL=gpt-6.2-sol

# === 可选：API 网关与协议适配 ===
# OPENAI_BASE_URL=
# OPENAI_API_PROTOCOL=chat_completions   # chat_completions | responses

# === 可选：Harness 运行保护参数覆盖（不设时走 src/agent/config.ts 默认值）===
# AGENT_REQUEST_TIMEOUT_MS=60000
# AGENT_LLM_CALL_TIMEOUT_MS=25000
# AGENT_MAX_ACTION_STEPS=6
# AGENT_MAX_TOTAL_LLM_CALLS=8
# AGENT_MAX_CORRECTION_RETRIES=2
# AGENT_MAX_TRANSIENT_RETRIES=1
# AGENT_SESSION_TTL_MS=1800000

# === 可选：Trace 日志开关 ===
ENABLE_TRACE_LOG=true
TRACE_DIR=evidence/traces
TRACE_INCLUDE_RAW_USER_TEXT=false
```

### 1.3 代码目录与文件级职责规划

严格映射到仓库已有目录，避免业务规则散落到 Prompt 或 React 组件中：

```text
scripts/
├── audit_v1_data.py                # 已有：5 份原始只读数据全量体检
└── build_v1_runtime_data.py        # 新增：离线 ETL，产出 data/runtime/products.json & game-rules.json

data/runtime/                       # 构建产物（由 ETL 生成，运行时只读）
├── products.json
└── game-rules.json

src/
├── lib/
│   ├── types.ts                    # 核心领域类型、运行时数据接口、SessionState、前后端 DTO
│   ├── env.ts                      # 用 Zod 启动校验服务端环境变量（import "server-only"）
│   ├── openai.ts                   # OpenAI 服务端封装（超时、1 次瞬时重试、token/耗时统计）
│   ├── data-loader.ts              # 懒加载并内存缓存 products.json / game-rules.json（只读）
│   ├── formatters.ts               # 展示格式化纯函数（品牌型号去重前缀、价格区间、GB 统一单位）
│   └── trace.ts                    # JSONL Trace 写入与脱敏器（evidence/traces/<run_id>.jsonl）
│
├── rules/                          # 全部确定性业务规则（纯函数，无 IO、无 LLM 依赖）
│   ├── hard-constraints.ts         # FR-03：5 种预算规则 + 明确硬件/设备硬条件三态校验
│   ├── game-suitability.ts         # FR-04：独显准入 + 6 维游戏适配校验 + 多游戏汇总
│   ├── qualification.ts            # 固定顺序编排（硬条件 -> 仅 PASS 进 6 维适配 -> 汇总待确认项）
│   ├── ranking.ts                  # FR-05：目标预算优先 -> 软偏好 -> cpu_mark 降序 -> price_max -> catalog_order & 分批
│   ├── compare-validator.ts        # FR-06：当前批 2-3 款校验、自然语言指向解析、单款降级与跨批拒绝
│   ├── publish-gate.ts             # C1–C4 发布前四道程序检查 + 禁词/内部术语正则扫描
│   └── view-model.ts               # C2 程序直填结构化事实（拼装 ProductCardVM / ComparisonTableVM / ConditionSummaryVM）
│
├── tools/                          # 2 个只读查询工具（import "server-only"）
│   ├── types.ts                    # ToolEnvelope<T> 与入参 Zod Schema
│   ├── query-products.ts           # query_products（catalog_all / by_sku_ids）
│   └── query-game-rules.ts         # query_game_rules（支持游戏查档位、绝不自动降档）
│
├── agent/                          # 受控单 Agent Harness（import "server-only"）
│   ├── config.ts                   # 可调工程保护参数与产品常量（60s / 3 轮 / 3 款 / 重试 / TTL）
│   ├── prompts.ts                  # 固定 System Prompt（对齐 03 Harness 第 5 章）与版本号
│   ├── schemas.ts                  # 模式 1（需求解析）、模式 2（4 动作工具）、模式 3（直出撰写）的 Zod Schema
│   ├── session-store.ts            # 进程内内存 SessionStore（TTL、LRU、单会话锁、globalThis 单例）
│   ├── requirement-reducer.ts      # 需求合并、同义改写识别、实质变更清空旧批与增量失效策略
│   ├── context-builder.ts          # 3 种模式的最小必要上下文裁剪（不塞全量 28 款原表）
│   ├── mode1-parse.ts              # 模式 1 执行器（需求解析）
│   ├── mode2-decide.ts             # 模式 2 执行循环（行动合法性检查、重复查询拦截、并发查数、澄清门禁）
│   ├── mode3-write.ts              # 模式 3 执行器（查看更多 / 勾选对比直出撰写 + C1–C4 检查）
│   └── harness.ts                  # 入口路由总控（分流 5 类服务端动作、60s 总超时控制、R04 保护、Trace 收口）
│
├── app/
│   ├── layout.tsx                  # 全局样式与中文基础排版
│   ├── page.tsx                    # V1.0 Demo 模拟电商笔记本频道宿主页 + 挂载 <ShoppingWidget />
│   └── api/agent/
│       ├── turn/route.ts           # POST /api/agent/turn（message / load_more / compare / retry）
│       └── reset/route.ts          # POST /api/agent/reset（中止在途请求、清空内存会话）
│
└── components/                     # 桌面端侧边浮窗 UI 组件（仅展示 ViewModel，不含业务规则）
    ├── ShoppingWidget.tsx          # 浮窗顶层状态容器（session_id、epoch、request_id、迟到响应过滤）
    ├── FloatingLauncher.tsx        # 右侧停靠小按钮（收起态）
    ├── WidgetHeader.tsx            # 顶部栏：标题、任务状态标、“重新开始”、收起“—”
    ├── ConditionSummaryBar.tsx     # 顶部下方固定只读条件摘要条
    ├── WelcomeEmptyState.tsx       # 默认首页：能力说明、4 款游戏列表、2 句可点击示例问法
    ├── MessageTimeline.tsx         # 对话时间线（用户消息、助手气泡、卡片/对比表/异常卡内嵌）
    ├── RecommendationBatch.tsx     # 批次头部（数量+必玩档位+非帧率提示）+ 3 列卡片 + 对比/查看更多按钮
    ├── ProductCard.tsx             # 单张商品卡（右上勾选框 + 程序直填配置价格 + 亮点/限制）
    ├── ComparisonTable.tsx         # 2–3 款单张对比表（4 列无横向滚动 + 表底统一说明）
    ├── ClarificationCard.tsx       # R03 澄清气泡样式
    ├── UnableToRecommendCard.tsx   # R02 业务无法推荐卡片（写明原因与下一步操作，绝无重试按钮）
    ├── ExecutionErrorCard.tsx      # R04 执行异常卡片（含最多 1 次“重试”按钮）
    └── ChatInputFooter.tsx         # 输入框、发送按钮 + 底部统一历史参考价提示（首页隐藏）

tests/
├── rules/                          # L1：Vitest 纯函数单测（硬条件、6 维适配、排序、对比校验、C1-C4）
├── agent/                          # L2：Vitest Mock LLM/Tool 测试（覆盖 03 Harness H01–H12 全部机制）
└── e2e/                            # L3：Playwright 桌面端浮窗闭环与 S01–S07 验收测试
```

### 1.4 工程配置文件与标准命令契约

为避免脚手架、路径别名与 Vitest 测试环境踩坑，M1 初始化必须落实以下配置：

- **`package.json` 标准 scripts**：
  ```json
  {
    "scripts": {
      "etl": "python3 scripts/build_v1_runtime_data.py",
      "audit:data": "python3 scripts/audit_v1_data.py",
      "dev": "next dev",
      "build": "next build",
      "start": "next start",
      "typecheck": "tsc --noEmit",
      "test:rules": "vitest run tests/rules",
      "test:agent": "vitest run tests/agent",
      "test:unit": "vitest run tests/rules tests/agent",
      "test:e2e": "playwright test"
    }
  }
  ```
- **`tsconfig.json` 关键项**：`"strict": true`、`"noUncheckedIndexedAccess": true`、`"moduleResolution": "bundler"`、`"paths": { "@/*": ["./src/*"] }`。
- **`vitest.config.ts` 避坑必配**：Next.js 的 `import 'server-only'` 在 Vitest Node 环境下会直接抛错；必须在 `vitest.config.ts` 的 `resolve.alias` 中将 `'server-only'` 指向一个空文件（如 `tests/stubs/server-only.ts`，内容 `export {};`），同时将 `'@'` 映射到 `path.resolve(__dirname, 'src')`。
- **`.gitignore` 增量**：保留现有条目，额外追加 `evidence/traces/local-*.jsonl` 与 `scripts/__pycache__/`（`data/runtime/products.json` 与 `data/runtime/game-rules.json` 属于确定性只读构建产物，允许纳入 Git 以便开箱即跑单测与部署）。

### 1.5 离线 ETL 详细规格（`scripts/build_v1_runtime_data.py`）

直接复用 `scripts/audit_v1_data.py` 的零依赖 Python 3 标准库解析逻辑（不引入 `pandas`/`openpyxl`），只读读取 `data/` 下 5 份原始文件，输出 UTF-8（`ensure_ascii=False, indent=2`）的 `data/runtime/products.json` 与 `data/runtime/game-rules.json`：

1. **原始表格定位与日期解析（严禁把 Excel 序列号原样写入 JSON）**：
   - `Laptop_Product_Catalog_V1.0.xlsx`：`Product_SKU`、`Price_Offers`、`Data_Sources` 三张表均以**第 7 行为英文表头，第 8 行起为数据**。
   - `Laptop_Suitability_Rules_V1.0.xlsx`：`用途适配依据`、`官方来源` 两张表均以**第 5 行为表头，第 6 行起为数据**。
   - `PassMark_Desktop_CPU_20261125.xlsx`：`台式机 CPU` 表**第 5 行起**为数据（列 1 型号、列 2 `cpu_mark`、列 3 采集日期）。
   - 所有 Excel 日期序列号统一用 `date(1899, 12, 30) + timedelta(days=int(float(val)))` 转 `YYYY-MM-DD`（`46331 → 2026-11-05`、`46332 → 2026-11-06`、`46335 → 2026-11-09`）。
2. **`Data_Sources` 与 `官方来源` 关联规则**：
   - 每个 SKU 的 `sources[]` 聚合 `Data_Sources` 中**全部 `sku_id` 匹配的行**（28 款共 102 行，每款 3–5 条，含 ZOL 参数页、ZOL 报价页、GPU 官方补证等），并转换每条记录的 `captured_at` 为 ISO 日期。
   - 游戏各档位的 `sources[]` 按 `source_ids` 关联 `官方来源` 表（共 9 条，键为 `来源编号`），并转换 `核验日期` 为 ISO 日期 `verified_at`。
3. **`os_family` 与 `os_64bit` 精确映射表（覆盖目录全部 6 种实测取值）**：
   | 原始 `os` 字段值 | `os_family` | `os_64bit` |
   | --- | --- | --- |
   | `Windows 11 家庭版` / `Windows 11家庭中文版` / `预装Windows 11 Home Basic 64bit（64位家庭普通版）` | `'windows_11'` | `true` |
   | `预装Windows 10`（不含 `"64"` 字样，实测 `ZOL-1295682`） | `'windows_10'` | `null`（规则引擎判 `UNKNOWN`） |
   | 含 `Windows 10` 且含 `64` | `'windows_10'` | `true` |
   | `macOS` | `'macos'` | `false` |
   | `HarmonyOS 6.1` | `'harmonyos'` | `false` |
   | 其他或空值 | `'other'` | `null` |
4. **数值与空值处理**：主表空字符串一律转 `null`（不补 0）；`ZOL-2130961` 的 `weight_kg = 1.2`、`refresh_hz = 165` **按原表照读不修改**；`vram_raw` 提取 `(\d+(?:\.\d+)?)\s*GB` 转 `vram_gb`，`"共享系统内存"` 或空值转 `null`；`catalog_order` 按 `Product_SKU` 行顺序记 `1..28`。
5. **游戏别名表（写入 `game-rules.json` 的 `aliases`）**：
   - `GAME-01` 英雄联盟：`["英雄联盟", "LOL", "League of Legends", "撸啊撸"]`（`default_tier_id: "min"`）
   - `GAME-02` 无畏契约：`["无畏契约", "瓦罗兰特", "Valorant", "瓦"]`（`default_tier_id: "min"`）
   - `GAME-03` 原神：`["原神", "Genshin", "Genshin Impact"]`（`default_tier_id: "support"`）
   - `GAME-04` 黑神话：悟空：`["黑神话：悟空", "黑神话悟空", "黑神话", "Black Myth: Wukong", "悟空"]`（`default_tier_id: "min"`）
6. **ETL 退出前内置自检断言（任一项失败即退出码非 0）**：
   - `len(products.items) == 28`，全部 28 条 `price.captured_at == "2026-11-05"`，来源总计 `102` 条；
   - CPU `matched == 26`（`ZOL-2173486`、`ZOL-2173891` 为 `unmatched` 且 `cpu_mark is None`）；
   - 独显 `is_dgpu == True` 共 `14` 款且 `14 / 14` 为 `gpu_match_status == "matched"` 且无任何一条 `gpu_reference_type == "desktop_dgpu"`；
   - `game-rules.json` 含 `4` 款游戏 `8` 个档位，8 个档位基准分与 `04_Data_Tools.md` 2.2 实测值完全一致；
   - 全量 28 SKU × 8 档位核验：每档恰好 `13` 款 `PASS`，且 `ZOL-1295682` 在 `GAME-02` `min`/`rec` 档因 `os_64bit is None` 判 `UNKNOWN`。

---

## 二、核心数据结构（TypeScript 接口）

以下接口直接作为 `src/lib/types.ts` 的实现蓝本，字段命名与 `docs/04_Data_Tools.md` 第 3–4 章完全一致。

### 2.1 运行时数据与工具契约（对齐 `04_Data_Tools.md`）

```typescript
// === 1. data/runtime/products.json ===
export type OsFamily = 'windows_11' | 'windows_10' | 'macos' | 'harmonyos' | 'other';
export type CpuMatchStatus = 'matched' | 'unmatched' | 'ambiguous';
export type GpuMatchStatus = 'matched' | 'integrated_only' | 'unmatched' | 'ambiguous';
export type GpuReferenceType = 'laptop_dgpu' | 'desktop_or_mobile_dgpu' | 'desktop_dgpu' | 'igpu';

export interface ProductSource {
  source_id: string;
  source_type: string;
  publisher: string;
  source_url: string;
  captured_at: string; // YYYY-MM-DD
}

export interface ProductPrice {
  offer_id: string;
  price_min_cny: number | null;
  price_max_cny: number | null;
  price_type: string;
  captured_at: string; // "2026-11-05"
  price_conditions: string | null; // 如 ZOL-2121879 的颜色/地区条件价备注
}

export interface ProductSpecs {
  os_raw: string | null;
  os_family: OsFamily;
  os_64bit: boolean | null; // Win11 -> true; Win10含"64" -> true 否则 null; 非Windows -> false
  cpu_model: string;
  gpu_model: string;
  gpu_type_raw: string;
  is_dgpu: boolean;
  vram_gb: number | null;
  vram_raw: string | null;
  ram_gb: number | null;
  storage_gb: number | null; // 1TB 按 1000GB 存
  screen_size_in: number | null;
  screen_resolution: string | null;
  refresh_hz: number | null;
  weight_kg: number | null;
  battery_wh: number | null;
}

export interface ProductBenchmarks {
  cpu_mark: number | null;
  cpu_match_status: CpuMatchStatus;
  cpu_benchmark_source: string | null; // 源快照标识，展示前与本期榜单核对
  /** 仅后台溯源与 Trace 使用，严禁透出前端 */
  cpu_matched_name: string | null;
  g3d_mark: number | null;
  gpu_match_status: GpuMatchStatus;
  gpu_reference_type: GpuReferenceType | null;
  /** 仅后台溯源与 Trace 使用，严禁透出前端 */
  gpu_matched_name: string | null;
}

export interface ProductItem {
  sku_id: string;
  catalog_order: number; // 1..28，同分同价兜底排序用
  brand: string;
  model_name: string;
  catalog_type: '游戏本' | '办公/轻薄本';
  price: ProductPrice;
  specs: ProductSpecs;
  benchmarks: ProductBenchmarks;
  sources: ProductSource[];
}

export interface ProductCatalogFile {
  meta: {
    schema_version: '1.0';
    catalog_version: 'V1.0';
    price_captured_at: string; // "2026-11-05"
    generated_at: string;
    source_snapshots: {
      catalog_xlsx: string;
      laptop_cpu_csv: string;
      desktop_cpu_xlsx: string;
      gpu_csv: string;
    };
    total_skus: number;
  };
  items: ProductItem[];
}

// === 2. data/runtime/game-rules.json ===
export type SupportedGameId = 'GAME-01' | 'GAME-02' | 'GAME-03' | 'GAME-04';
export type GameTierId = 'min' | 'support' | 'rec' | 'high';

export interface GameRuleTier {
  game_id: SupportedGameId;
  game_name: string;
  tier_id: GameTierId;
  tier_name: string;
  requirements: {
    os_min: 'win10_64';
    cpu_mark_min: number | null;
    cpu_branches: Array<{
      raw_model: string;
      cpu_mark: number | null;
      source: string | null;
      is_project_proxy: boolean;
    }>;
    require_dgpu: true;
    g3d_mark_min: number | null;
    gpu_branches: Array<{
      raw_model: string;
      g3d_mark: number | null;
      reference_type: GpuReferenceType | null;
      selected: boolean;
    }>;
    vram_gb_min: number | null; // null 表示官方未单列，直接 PASS
    ram_gb_min: number;
    storage_gb_min: number;
  };
  project_adopted_notes: string[];
  advisory_notes: string[]; // SSE/DX11/SSD 与非帧率提示，不阻断资格
  sources: Array<{
    source_id: string;
    page_title: string;
    url: string;
    verified_at: string;
  }>;
}

export interface GameRule {
  game_id: SupportedGameId;
  game_name: string;
  aliases: string[];
  platform: string;
  default_tier_id: GameTierId;
  default_tier_note: string;
  tiers: Omit<GameRuleTier, 'game_id' | 'game_name'>[];
}

export interface GameRulesFile {
  meta: {
    schema_version: '1.0';
    rules_version: 'V1.0';
    confirmed_at: string; // "2026-11-09"
    generated_at: string;
    supported_game_count: number;
    supported_tier_count: number;
  };
  games: GameRule[];
}

// === 3. 工具统一返回包 ===
export type ToolErrorType = 'INVALID_PARAMS' | 'DATA_READ_FAILED' | 'TIMEOUT';

export interface ToolEnvelope<T> {
  status: 'ok' | 'error';
  data: T | null;
  error: {
    error_type: ToolErrorType;
    message: string;
    retryable: boolean;
  } | null;
  meta: {
    requirement_revision: number;
    data_version: string;
    read_at: string;
  };
}

export interface QueryProductsInput {
  requirement_revision: number;
  mode: 'catalog_all' | 'by_sku_ids';
  sku_ids?: string[];
  include_sources?: boolean; // 默认 true
}

export type BenchmarkSources = Record<'laptop_cpu' | 'desktop_cpu' | 'gpu', {
  name: string | null;
  snapshot_date: string | null;
}>;

export interface QueryProductsData {
  items: ProductItem[];
  not_found_sku_ids: string[];
  total_catalog_count: number; // 28
  price_captured_at: string | null;
  benchmark_sources: BenchmarkSources | null; // 省略来源时为 null
}

export interface QueryGameRulesInput {
  requirement_revision: number;
  queries: Array<{ game_id: string; tier_id?: string }>;
}

export interface QueryGameRulesData {
  game_rules_confirmed_at: string | null; // 整体规则核对日期，每个来源页面另有 verified_at
  matched: GameRuleTier[];
  unsupported_games: string[]; // 附带 4 款支持游戏清单供说明
  supported_game_names: ['英雄联盟', '无畏契约', '原神', '黑神话：悟空'];
  unsupported_tiers: Array<{
    game_id: SupportedGameId;
    requested_tier: string;
    available_tiers: Array<{ tier_id: GameTierId; tier_name: string }>;
  }>;
}
```

### 2.2 有效需求、待确认项与校验结论

```typescript
export type TriState = 'PASS' | 'FAIL' | 'UNKNOWN';
export type TurnOutcomeCode = 'R01' | 'R02' | 'R03' | 'R04';

export type BudgetConstraint =
  | { kind: 'none' }
  | { kind: 'hard_max'; max_cny: number; hard_min_cny: number | null }
  | { kind: 'hard_min'; min_cny: number }
  | { kind: 'target'; target_cny: number; accepted_over_target: boolean }
  | { kind: 'preferred_range'; low_cny: number; high_cny: number; hard_min_cny: number | null; accepted_over_target: boolean }
  | { kind: 'target_with_hard_max'; target_cny: number; hard_max_cny: number; hard_min_cny: number | null };

export interface GameRequirement {
  game_id: SupportedGameId | null;       // null 表示范围外游戏
  raw_game_name: string;                 // 用户原话游戏名
  necessity: 'required' | 'optional' | 'ambiguous';
  requested_tier_raw: string | null;     // 用户原话档位（如“推荐配置”“最高画质”）
  resolved_tier_id: GameTierId | null;   // 映射到已收录档位；未收录为 null
  used_default_tier: boolean;            // true 时须在结果中注明采用最低/支持档
  default_tier_explanation: string | null;
  tier_supported: boolean;               // false 表示指定档位本地未收录
}

export interface HardwareConstraints {
  min_ram_gb: number | null;
  min_storage_gb: number | null;         // 1TB 按 1000GB 归一化
  max_weight_kg: number | null;
  min_refresh_hz: number | null;
  screen_size_min_in: number | null;
  screen_size_max_in: number | null;
  os_family: OsFamily | null;
}

export type SoftPreferenceKey =
  | 'lighter_weight'
  | 'lower_price'
  | 'higher_refresh'
  | 'higher_performance'
  | 'larger_screen'
  | 'smaller_screen'
  | 'brand_preference';

export interface SoftPreference {
  key: SoftPreferenceKey;
  raw_text: string;
  brand_values?: string[]; // 仅 brand_preference 时有值
  priority: number;        // 1 为最高优先级，按用户表达顺序排列
}

export interface EffectiveRequirements {
  requirement_revision: number;
  budget: BudgetConstraint;
  games: GameRequirement[];
  unsupported_non_gaming_use_raw: string | null; // 当前选购仅用于未覆盖的非游戏用途时，保留用户的用途原话
  hardware: HardwareConstraints;
  soft_preferences: SoftPreference[];
  /** 用户是否明确提出关心屏幕或重量（决定单卡与对比表是否额外展示对应行） */
  mentioned_attributes: {
    weight: boolean;
    screen: boolean;
  };
  /** 用户提出的体验类诉求原话（如“高画质稳 60 帧”），等待确认口径用 */
  experience_target: {
    raw_text: string;
    accepted_verifiable_scope: boolean;
  } | null;
  /** 仅用于重评说明“相对上次条件的主要变化” */
  last_change_summary: string | null;
}

export type PendingConfirmationType =
  | 'missing_game'
  | 'over_target_budget'
  | 'experience_scope'
  | 'unsupported_tier'
  | 'requirement_conflict'
  | 'game_necessity_ambiguity';

export interface PendingConfirmation {
  id: string;
  type: PendingConfirmationType;
  blocking_r01: boolean; // true 时发布检查 C1 强制阻止 R01
  summary: string;       // 给模型参考的结构化缺口摘要
  metadata?: {
    min_qualified_price_cny?: number;
    target_budget_cny?: number;
    game_name?: string;
    requested_tier?: string;
    available_tiers?: string[];
    conflict_detail?: string;
  };
}

export interface DimensionCheckResult {
  status: TriState;
  reason: string;
}

export interface HardConstraintEval {
  overall: TriState;
  budget_status: TriState;
  budget_band: 'within_target' | 'crossing_target' | 'over_target_within_hard_max' | 'over_target_unbounded' | 'none';
  price_note: string | null;
  dimensions: Partial<Record<'budget' | 'ram' | 'storage' | 'weight' | 'refresh_hz' | 'screen_size' | 'os', DimensionCheckResult>>;
  fail_reasons: string[];
  unknown_reasons: string[];
}

export interface SingleGameSuitabilityEval {
  game_id: SupportedGameId;
  tier_id: GameTierId;
  tier_name: string;
  overall: TriState;
  dimensions: {
    os: DimensionCheckResult;
    cpu: DimensionCheckResult;
    gpu: DimensionCheckResult;
    vram: DimensionCheckResult;
    ram: DimensionCheckResult;
    storage: DimensionCheckResult;
  };
  fail_dimensions: Array<keyof SingleGameSuitabilityEval['dimensions']>;
  unknown_dimensions: Array<keyof SingleGameSuitabilityEval['dimensions']>;
  project_adopted_notes: string[];
  advisory_notes: string[];
}

export interface CandidateEvaluation {
  sku_id: string;
  evaluated_at_revision: number;
  hard_eval: HardConstraintEval;
  /** 仅当 hard_eval.overall === 'PASS' 时计算；否则为 null（遵循 FR-03/04 固定顺序） */
  required_game_evals: Record<string, SingleGameSuitabilityEval> | null; // key: `${game_id}:${tier_id}`
  optional_game_evals: Record<string, SingleGameSuitabilityEval> | null;
  /** 额外探测该款是否满足同一必玩游戏的更高已收录档位（用于卡片“更高档位余量”及对比表差异） */
  higher_tier_headroom: Array<{ game_id: SupportedGameId; tier_id: GameTierId; tier_name: string }>;
  overall_status: TriState; // PASS = hard PASS && 全部必要游戏 PASS
}

export interface AdhocGameCheck {
  sku_id: string;
  game_id: SupportedGameId;
  tier_id: GameTierId;
  result: SingleGameSuitabilityEval;
  checked_at: string;
}
```

### 2.3 服务端会话状态（`SessionState`）

```typescript
export interface ConversationTurnRecord {
  role: 'user' | 'assistant';
  text: string;
  request_id: string;
  requirement_revision: number;
  outcome?: TurnOutcomeCode;
  created_at: string;
}

export interface RetryContext {
  failed_request_id: string;
  requirement_revision: number;
  entry_mode: 'action_loop' | 'direct_write';
  retry_used: 0 | 1; // 达到 1 后不可再手动重试
  /** 条件是否在该失败请求中已发生实质变更（决定失败时是否保留旧批次） */
  condition_changed_in_failed_turn: boolean;
  /** entry_mode === 'action_loop' 时保存的模式 1 冻结解析结果 */
  frozen_parsed_turn?: ParsedTurnOutput;
  awaiting_clarification_before_failure?: PendingConfirmationType | null; // 手动重试恢复失败回合开始时的等待状态
  /** entry_mode === 'direct_write' 时保存的目标操作与 SKU */
  direct_write_payload?: {
    kind: 'load_more' | 'compare';
    target_sku_ids: string[];
  };
}

export interface SessionState {
  session_id: string;
  session_epoch: number; // 每次点击“重新开始”递增，用于精准丢弃旧 epoch 的迟到响应
  task_ended: boolean;   // 用户明确说“不买了先结束”后置 true；再发选购按新任务清状态
  created_at: number;
  last_active_at: number;

  // --- 1. 当前有效需求 ---
  requirements: EffectiveRequirements;

  // --- 2. 已缓存事实与依据（同会话只读复用） ---
  catalog_loaded: boolean;
  price_captured_at: string | null;
  benchmark_sources: BenchmarkSources | null;
  game_rules_confirmed_at: string | null;
  loaded_game_rule_keys: string[]; // 如 "GAME-01:min"、"GAME-03:support"
  confirmed_missing_keys: string[]; // 本地已确认缺项（禁止重复查）

  // --- 3. 校验与排序结论（绑定 requirement_revision） ---
  evaluations_revision: number;
  evaluations: Record<string, CandidateEvaluation>; // key = sku_id
  ranked_qualified_sku_ids: string[];               // 按 FR-05 排好序的全量合格 SKU
  adhoc_game_checks: Record<string, AdhocGameCheck>; // 单款追问只读校验，key = `${sku_id}:${game_id}:${tier_id}`

  // --- 4. 信息缺口与待确认事项 ---
  pending_confirmations: PendingConfirmation[];
  awaiting_clarification: PendingConfirmationType | null; // 当前已发出、仍待回答的问题缺口；停问后为 null

  // --- 5. 任务进度与并发控制 ---
  clarification_used: number;         // 0..3，改条件不重置，仅“重新开始”或新任务清零
  shown_sku_ids: string[];            // 仅发布检查通过且成功返回后追加
  current_batch_sku_ids: string[];    // 当前展示批次（0..3）
  current_batch_cards: ProductCardVM[] | null;
  last_comparison_table: ComparisonTableVM | null;
  retry_context: RetryContext | null;
  history: ConversationTurnRecord[];  // 仅保留最近 12 条用于模式 1 上下文指代消解

  // --- 运行时并发锁（不序列化） ---
  in_flight: {
    request_id: string;
    abort_controller: AbortController;
    started_at: number;
  } | null;
}
```

### 2.4 前后端响应与 UI ViewModel（杜绝内部术语泄露）

所有面向前端的字段均走专用 ViewModel，类型层隔离 `PASS/FAIL/UNKNOWN`、`R01–R04` 及 `cpu_matched_name`/`gpu_matched_name`：

```typescript
/** 前端顶部状态标枚举（严格映射 02 PRD 第 5 章，不透出 R01–R04 编码） */
export type UiTaskBadge =
  | 'idle'                 // 首页空态或 R01 正常完成：顶部不显示状态标
  | 'processing'           // 请求处理中（仅前端本地置位）
  | 'waiting_user'         // R03：等待补充/确认
  | 'unable_to_recommend'  // R02：无法推荐（无重试按钮）
  | 'execution_error';     // R04：执行异常（异常卡片内最多 1 次重试按钮）

export interface ConditionSummaryVM {
  visible: boolean; // 默认首页（空态）为 false
  budget_label: string | null;        // 例：“最高 10,000 元” / “9,000 元左右”
  required_games: string[];           // 例：[“英雄联盟（最低配置）”]
  optional_games: string[];           // 例：[“原神（附加，支持配置）”]
  hardware_constraints: string[];     // 例：[“内存 ≥ 16GB”]
  soft_preferences: string[];         // 例：[“更看重轻薄”]
}

export interface ProductCardVM {
  sku_id: string;
  /** 字段 1：品牌+完整型号（自动去重品牌前缀；数据层留全称供唯一标识与悬浮 title，UI 限 2 行折断末尾后缀加省略号展示） */
  display_name: string;
  /** 字段 2：参考价文本（如“¥7,299（参考价）”或“¥11,899–12,499（参考价）”） */
  price_label: string;
  price_condition_note: string | null; // 有条件价备注时由程序直填
  /** 字段 3：核心配置（程序直填，单卡绝不放“性能分 X”） */
  specs: {
    cpu: string;
    gpu_with_vram: string;            // 例：“RTX 5060 Laptop GPU（8GB 显存）”
    ram: string;                      // 例：“16GB”
    storage: string;                  // 例：“1TB” 或 “512GB”（1000GB 展示为 1TB）
    screen?: string;                  // 仅用户明确关心屏幕时程序补充
    weight?: string;                  // 仅用户明确关心重量时程序补充（null 填“未知”）
  };
  /** 字段 4：仅在存在附加游戏或更高档位余量时非空；否则为 null，由批次标题统一展示 */
  game_suitability_note: string | null;
  /** 字段 5：模型撰写，1–2 条短句 */
  highlights: string[];
  /** 字段 6：模型撰写，无须补充时为 []（UI 省略该行） */
  limitations: string[];
}

export interface RecommendationBatchVM {
  batch_index: number;                // 1-based（第 1 批、第 2 批...）
  total_qualified_count: number;
  has_more: boolean;
  /** 批次上方标题提示：本批数量 + 必玩游戏档位 + 项目口径与非帧率保证提示 */
  batch_header_summary: string;
  /** 若刚发生条件变更，简述相对上次条件的主要变化 */
  change_notice: string | null;
  cards: ProductCardVM[];             // 1..3 张
}

export interface ComparisonTableRowVM {
  key: 'price' | 'cpu' | 'gpu' | 'ram' | 'storage' | 'weight' | 'screen' | 'game_suitability' | 'drawbacks' | 'selection_advice';
  label: string;
  /** 与 columns 顺序一一对应 */
  values: string[];
}

export interface ComparisonTableVM {
  sku_ids: string[];                  // 2..3 款
  columns: Array<{ sku_id: string; display_name: string }>;
  rows: ComparisonTableRowVM[];       // 除 drawbacks / selection_advice 外全由程序直填
  /** 固定表底说明（程序直填） */
  footer_note: '性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。';
}

export interface UnableToRecommendVM {
  reason_category: 'no_match' | 'insufficient_requirements' | 'conflict' | 'insufficient_evidence' | 'out_of_scope' | 'clarification_exhausted';
  title: string;
  explanation: string;
  next_steps: string[];               // 可选后续操作建议（纯文本提示，不含自动放宽）
}

export interface ExecutionErrorVM {
  error_code: 'MODEL_ERROR' | 'DATA_ERROR' | 'TIMEOUT' | 'GATE_EXHAUSTED';
  message: string;
  can_retry: boolean;                 // retry_used < 1 时为 true，用尽后为 false
  failed_request_id: string;
}

export type TurnResponseKind =
  | 'recommendation'      // R01：展示商品卡片批次
  | 'comparison'          // 批内对比：展示单张对比表
  | 'qa_answer'           // 事实追问 / 单款跨游戏追问 / 仅1款对比分析 / 范围外说明
  | 'clarification'       // R03：等待用户补充或确认（1 个问题）
  | 'unable_to_recommend' // R02：业务无法推荐（无重试按钮）
  | 'execution_error'     // R04：执行异常或超时（最多 1 次重试按钮）
  | 'exhausted_batch'     // 查看更多已全部展示完，保留当前批
  | 'task_ended'          // 用户说“不买了先结束”
  | 'reset_done';         // 重开完成，恢复空白首页

export interface ChatTurnResponse {
  request_id: string;
  session_id: string;
  session_epoch: number;
  requirement_revision: number;
  ui_badge: UiTaskBadge;
  response_kind: TurnResponseKind;
  /** 是否保留页面现有推荐批次与对比选择（如单款追问、换批失败、已全部展示） */
  preserve_current_batch: boolean;
  /** 仅在 R01 之外或需要简短引导时展示气泡文本；R01 正常出卡时为 null（不另附重复长文） */
  assistant_text: string | null;
  condition_summary: ConditionSummaryVM;
  recommendation_batch: RecommendationBatchVM | null;
  comparison_table: ComparisonTableVM | null;
  unable_to_recommend: UnableToRecommendVM | null;
  execution_error: ExecutionErrorVM | null;
  /** 底部统一采集日期提示，由 products.json meta.price_captured_at 直填 */
  price_disclaimer: {
    visible: boolean;                 // 默认首页 false，进入对话后 true
    captured_at: string;              // "2026-11-05"
    text: string;                     // "历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。"
  };
}
```

### 2.5 确定性规则引擎精确函数签名与算法契约（`src/rules/`）

`src/rules/` 下所有模块必须是**零副作用纯函数**（不读文件、不调网络、不依赖全局状态），可直接独立跑 L1 单测：

```typescript
// 1. src/rules/hard-constraints.ts
export function evaluateHardConstraints(
  sku: ProductItem,
  req: EffectiveRequirements,
): HardConstraintEval;

// 2. src/rules/game-suitability.ts
export function evaluateSingleGameSuitability(
  sku: ProductItem,
  tier: GameRuleTier,
): SingleGameSuitabilityEval;

// 3. src/rules/qualification.ts
export interface QualificationSummary {
  evaluations: Record<string, CandidateEvaluation>;
  qualifiedSkuIds: string[];          // 未排序的全体 PASS SKU
  hardPassCount: number;
  hardFailCount: number;
  hardUnknownCount: number;
  unknownCandidateSkuIds: string[];   // overall_status === 'UNKNOWN' 的潜在候选
  autoPendingConfirmations: PendingConfirmation[]; // 如 over_target_budget
  zeroCandidateCategory: 'none' | 'insufficient_evidence' | 'no_match';
}
export function evaluateCatalogQualification(
  products: ProductItem[],
  req: EffectiveRequirements,
  loadedRules: Map<string, GameRuleTier>, // key = `${game_id}:${tier_id}`
  allGameRules: GameRule[],               // 仅用于探测更高档位余量 higher_tier_headroom
): QualificationSummary;

// 4. src/rules/ranking.ts
export function rankQualifiedCandidates(
  qualifiedSkuIds: string[],
  productsById: Map<string, ProductItem>,
  evaluations: Record<string, CandidateEvaluation>,
  req: EffectiveRequirements,
): string[];

export function sliceNextBatch(
  rankedSkuIds: string[],
  shownSkuIds: string[],
  batchSize?: number, // 默认 3
): { batchSkuIds: string[]; batchIndex: number; hasMore: boolean };

// 5. src/rules/compare-validator.ts
export type CompareValidationResult =
  | { kind: 'valid_compare'; sku_ids: string[] }
  | { kind: 'single_sku_fallback'; sku_id: string }
  | { kind: 'no_active_batch' }
  | { kind: 'out_of_batch_rejected'; reason: string }
  | { kind: 'invalid_count'; count: number; min: 2; max: 3 };

export function validateUiCompare(
  selectedSkuIds: string[],
  currentBatchSkuIds: string[],
): CompareValidationResult;

export function resolveNaturalLanguageCompare(
  targetRef: ParsedTurnOutput['target_reference'],
  currentBatchSkuIds: string[],
  productsById: Map<string, ProductItem>,
): CompareValidationResult;

// 6. src/rules/view-model.ts
export function buildConditionSummaryVM(req: EffectiveRequirements, isEmptyHome: boolean): ConditionSummaryVM;
export function buildRecommendationBatchVM(args: {
  batchSkuIds: string[];
  batchIndex: number;
  totalQualifiedCount: number;
  hasMore: boolean;
  productsById: Map<string, ProductItem>;
  evaluations: Record<string, CandidateEvaluation>;
  req: EffectiveRequirements;
  cardCopies: Array<{ sku_id: string; highlights: string[]; limitations: string[] }>;
}): RecommendationBatchVM;
export function buildComparisonTableVM(args: {
  skuIds: string[];
  productsById: Map<string, ProductItem>;
  evaluations: Record<string, CandidateEvaluation>;
  req: EffectiveRequirements;
  comparisonCopies: Array<{ sku_id: string; drawbacks: string; selection_advice: string }>;
}): ComparisonTableVM;
```

**关键实现红线（编码时逐条核对）**：
1. **预算区间边界（`hard-constraints.ts`）**：
   - `p_min == null || p_max == null || p_min <= 0 || p_max <= 0 || p_min > p_max` → `budget_status = 'UNKNOWN'`。
   - `hard_max`（可选带 `hard_min`）：若 `p_min > max` 或（有 `hard_min` 且 `p_max < hard_min`）→ `FAIL`；若 `p_max <= max` 且（无 `hard_min` 或 `p_min >= hard_min`）→ `PASS`；否则（区间跨边界，如 `ZOL-2164760` `11899–12499` 遇硬上限 `12000`）→ `UNKNOWN`。
   - `target` / `preferred_range`（无硬上限时）：预算维度判 `PASS`，并精确打标 `budget_band`：`p_max <= ceiling` 记 `'within_target'`；`p_min <= ceiling < p_max` 记 `'crossing_target'`；`p_min > ceiling` 记 `'over_target_unbounded'`。
   - `target_with_hard_max`：按 `hard_max`（及可选 `hard_min`）判三态；`PASS` 项再按 `target` 标 `'within_target'` / `'crossing_target'` / `'over_target_within_hard_max'`。
2. **两阶段强制短路（`qualification.ts`）**：
   - 先对全部 28 款跑 `evaluateHardConstraints`。
   - 仅当 `hard_eval.overall === 'PASS'` 时，才对必玩游戏与附加游戏跑 `evaluateSingleGameSuitability`；硬条件 `FAIL` 或 `UNKNOWN` 时，`required_game_evals = null`、`overall_status = hard_eval.overall`。
   - 若存在任意必玩游戏为范围外（`game_id === null`）或未收录档位（`tier_supported === false`），所有 SKU 均**不得**进入 `qualifiedSkuIds`。
   - 当 `qualifiedSkuIds.length > 0` 且预算为 `target` 或 `preferred_range` 且 `!accepted_over_target`，检查是否存在至少 1 款 `budget_band` 为 `'within_target'` 或 `'crossing_target'`；若为 0 款，自动生成 `PendingConfirmation { id: 'auto_over_target_budget', type: 'over_target_budget', blocking_r01: true, metadata: { min_qualified_price_cny, target_budget_cny } }`。
   - 当 `qualifiedSkuIds.length === 0`：若 `unknownCandidateSkuIds.length > 0` 则 `zeroCandidateCategory = 'insufficient_evidence'`（严禁报 `no_match`），否则 `zeroCandidateCategory = 'no_match'`。
3. **排序 Comparator 精确优先级（`ranking.ts`）**：
   - 第 1 级（预算档位）：`within_target (0)` → `crossing_target (1)` → `over_target_* (2)`（无目标预算时均记 `0`）。
   - 第 2 级（软偏好，按 `priority` 升序逐项比较，`null` 值恒排最后）：`lighter_weight`（`weight_kg` 升序）、`lower_price`（`price_max_cny` 升序）、`higher_refresh`（`refresh_hz` 降序）、`higher_performance`（`cpu_mark` 降序）、`larger_screen`（`screen_size_in` 降序）、`smaller_screen`（`screen_size_in` 升序）、`brand_preference`（命中品牌 `0` 优于未命中 `1`）。
   - 第 3 级（兜底排序）：仅对在第 1–2 级打平的同组候选检查是否**全组均有非空 `cpu_mark`**——若是则按 `cpu_mark` **降序**（**`g3d_mark` 绝不参与兜底排序**）；同分再按 `price_max_cny` **升序**；最终按 `catalog_order` **升序**保证确定性。

---

## 三、API 接口、交互分流与并发保护契约

### 3.1 6 类用户操作分流总表

| # | 用户操作 | 前端动作 | HTTP 接口 | 模型调用模式 | 跳过环节 |
| --- | --- | --- | --- | --- | --- |
| 1 | 点击首页示例问法 | 直接填入输入框，聚焦输入框 | **无请求** | 无 | 全跳过 |
| 2 | 发送自然语言消息 | 锁输入与按钮，生成新 `request_id` | `POST /api/agent/turn`（`action: "message"`） | 模式 1 → 快捷分流或模式 2（→ 模式 3 切批） | 同义改写不清旧批；控制指令跳过模式 2 |
| 3 | 点击“查看更多” | 锁按钮，清空勾选，发请求 | `POST /api/agent/turn`（`action: "load_more"`） | 有余量走模式 3；无余量 **0 次调用** | 跳过模式 1、查数与规则重跑 |
| 4 | 勾选 2–3 款点击“对比” | 校验已选 `2 ≤ n ≤ 3`，锁按钮发请求 | `POST /api/agent/turn`（`action: "compare"`） | 模式 3（直出撰写） | 跳过模式 1、查数与规则重跑 |
| 5 | 点击 `R04` 卡片内“重试” | 隐藏原按钮防连点，发请求 | `POST /api/agent/turn`（`action: "retry"`） | 按失败快照重跑模式 2 或模式 3 | 跳过重复模式 1 需求解析，重新 60s 计时 |
| 6 | 点击顶部“重新开始” | 立即中止前端 `fetch`、清 UI 回首页 | `POST /api/agent/reset` | **0 次调用** | 中止在途服务端请求，直接清空内存 State |

### 3.2 为什么采用非流式完整 JSON 响应

V1.0 明确**不采用 SSE / Token 流式输出**，全部 `POST /api/agent/turn` 返回完整 JSON：

1. **发布前四道程序检查（C1–C4）必须全量拦截**：若边生成边吐字，模型在流式前半段吐出不合格品、`PASS/FAIL/UNKNOWN` 内部词或“保证 60 帧”承诺后，即便后端检查拦截也已暴露给用户，直接触发 `02 PRD` 6.2 验收阻断红线。
2. **结构化事实与模型文案原子组装**：单卡配置、价格备注与对比表性能分由程序直填，模型只产结构化 JSON 片段（`highlights`、`limitations`、`selection_advice`），整包组装并过完 C1–C4 后一次渲染，避免半截卡片闪烁和错位。
3. **体验补偿**：前端在等待响应期间展示顶部“处理中”状态标 + 对话区骨架/等待态提示（如“正在核对本地商品配置与游戏要求…”），配合模式 2 工具并发查询控制端到端延迟。

### 3.3 HTTP 接口契约与真实目录示例

#### 接口 A：`POST /api/agent/turn`

**请求体（Zod 判别联合校验）**：

```typescript
export type AgentTurnRequest =
  | {
      action: 'message';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
      text: string; // trim 后 1..1000 字符
    }
  | {
      action: 'load_more';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
    }
  | {
      action: 'compare';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
      sku_ids: string[]; // 服务端二次校验：必须 2..3 个且全部属于 current_batch_sku_ids
    }
  | {
      action: 'retry';
      session_id: string;
      session_epoch: number;
      request_id: string;
      client_requirement_revision: number;
      failed_request_id: string;
    };
```

**HTTP 状态码约定**：
- `200 OK`：正常完成（包含 `R01`、`R02`、`R03`、`R04`、对比、追问、批完提示等全部业务态，统一返回 `ChatTurnResponse`）。
- `400 Bad Request`：请求体不合 Zod Schema（如空消息、勾选数 ≠ 2–3）。
- `409 Conflict`：同 `session_id` 已有在途请求（`{ code: "SESSION_BUSY" }`）或 `session_epoch` 过期（`{ code: "STALE_EPOCH" }`），前端忽略或提示等待。

**响应示例 1：`R01` 首次推荐（对齐 `02 PRD` S01 & `03 Harness` 1.4，基于真实目录数据）**

用户输入：`"预算 10000 元以内，想玩英雄联盟，至少 16GB 内存"`（经程序校验 8 款合格，按同档 `cpu_mark` 降序 → `price_max` 升序切出首批 3 款）：

```json
{
  "request_id": "req_01J8K2A9",
  "session_id": "sess_7f3c91a2",
  "session_epoch": 1,
  "requirement_revision": 1,
  "ui_badge": "idle",
  "response_kind": "recommendation",
  "preserve_current_batch": false,
  "assistant_text": null,
  "condition_summary": {
    "visible": true,
    "budget_label": "最高 10,000 元",
    "required_games": ["英雄联盟（最低配置·默认）"],
    "optional_games": [],
    "hardware_constraints": ["内存 ≥ 16GB"],
    "soft_preferences": []
  },
  "recommendation_batch": {
    "batch_index": 1,
    "total_qualified_count": 8,
    "has_more": true,
    "batch_header_summary": "本批展示 3 款合格机型（共 8 款符合当前条件）｜均满足《英雄联盟》最低配置（可用）｜配置达标按项目综合性能分口径核验，不代表实际画质与帧率保证。",
    "change_notice": null,
    "cards": [
      {
        "sku_id": "ZOL-2137392",
        "display_name": "机械革命蛟龙16Pro 2025 R9-8940HX/16GB/1TB/RTX5060",
        "price_label": "¥7,299（参考价）",
        "price_condition_note": null,
        "specs": {
          "cpu": "AMD Ryzen R9 8940HX",
          "gpu_with_vram": "NVIDIA GeForce RTX 5060 Laptop GPU（8GB 显存）",
          "ram": "16GB",
          "storage": "1TB"
        },
        "game_suitability_note": "同时满足《英雄联盟》推荐配置（流畅）",
        "highlights": [
          "参考价较 10,000 元预算上限留有约 2,700 元空间，16GB 内存与 1TB 存储满足当前硬条件。",
          "独立显卡与处理器规格在同档中处于第一梯队，并覆盖《英雄联盟》推荐配置档位。"
        ],
        "limitations": []
      },
      {
        "sku_id": "ZOL-2137416",
        "display_name": "联想拯救者R7000P 2025 锐龙9 8940HX/16GB/1TB/RTX5060",
        "price_label": "¥8,999（参考价）",
        "price_condition_note": null,
        "specs": {
          "cpu": "AMD Ryzen 9 8940HX",
          "gpu_with_vram": "NVIDIA GeForce RTX 5060 Laptop GPU（8GB 显存）",
          "ram": "16GB",
          "storage": "1TB"
        },
        "game_suitability_note": "同时满足《英雄联盟》推荐配置（流畅）",
        "highlights": [
          "核心配置满足预算与《英雄联盟》推荐配置档位，预算内保留约 1,000 元余量。",
          "240Hz 屏幕刷新率高于同批另外两款，更适合看重高刷新率显示的用户。"
        ],
        "limitations": [
          "参考价高于同批首款机械革命蛟龙16Pro 约 1,700 元，且机身相对更重（2.5kg）。"
        ]
      },
      {
        "sku_id": "ZOL-2139966",
        "display_name": "华硕天选6 Pro 锐龙版 锐龙9 8940HX/16GB/1TB/RTX5060",
        "price_label": "¥9,399（参考价）",
        "price_condition_note": null,
        "specs": {
          "cpu": "AMD Ryzen 9 8940HX",
          "gpu_with_vram": "NVIDIA GeForce RTX 5060 Laptop GPU（8GB 显存）",
          "ram": "16GB",
          "storage": "1TB"
        },
        "game_suitability_note": "同时满足《英雄联盟》推荐配置（流畅）",
        "highlights": [
          "满足 10,000 元预算上限与《英雄联盟》推荐配置档位，重量（2.3kg）略轻于拯救者 R7000P。"
        ],
        "limitations": [
          "在核心配置同为锐龙 9 8940HX + RTX 5060 的三款中参考价最高。"
        ]
      }
    ]
  },
  "comparison_table": null,
  "unable_to_recommend": null,
  "execution_error": null,
  "price_disclaimer": {
    "visible": true,
    "captured_at": "2026-11-05",
    "text": "历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。"
  }
}
```

**响应示例 2：勾选 2 款点击“对比”（`action: "compare"`）**

```json
{
  "request_id": "req_01J8K2B4",
  "session_id": "sess_7f3c91a2",
  "session_epoch": 1,
  "requirement_revision": 1,
  "ui_badge": "idle",
  "response_kind": "comparison",
  "preserve_current_batch": true,
  "assistant_text": null,
  "condition_summary": {
    "visible": true,
    "budget_label": "最高 10,000 元",
    "required_games": ["英雄联盟（最低配置·默认）"],
    "optional_games": [],
    "hardware_constraints": ["内存 ≥ 16GB"],
    "soft_preferences": []
  },
  "recommendation_batch": null,
  "comparison_table": {
    "sku_ids": ["ZOL-2137392", "ZOL-2137416"],
    "columns": [
      { "sku_id": "ZOL-2137392", "display_name": "机械革命蛟龙16Pro 2025 R9-8940HX/16GB/1TB/RTX5060" },
      { "sku_id": "ZOL-2137416", "display_name": "联想拯救者R7000P 2025 锐龙9 8940HX/16GB/1TB/RTX5060" }
    ],
    "rows": [
      { "key": "price", "label": "价格", "values": ["¥7,299（参考价）", "¥8,999（参考价）"] },
      { "key": "cpu", "label": "处理器", "values": ["AMD Ryzen R9 8940HX（性能分 49,385）", "AMD Ryzen 9 8940HX（性能分 49,385）"] },
      { "key": "gpu", "label": "显卡", "values": ["NVIDIA GeForce RTX 5060 Laptop GPU / 8GB（性能分 16,796）", "NVIDIA GeForce RTX 5060 Laptop GPU / 8GB（性能分 16,796）"] },
      { "key": "ram", "label": "内存", "values": ["16GB", "16GB"] },
      { "key": "storage", "label": "存储", "values": ["1TB", "1TB"] },
      { "key": "drawbacks", "label": "主要不足", "values": ["—", "参考价高出 1,700 元；核心性能分与左侧机型一致"] },
      { "key": "selection_advice", "label": "选择建议", "values": ["更看重控制支出时优先选这款，在同等核心性能分下可节省 1,700 元预算。", "若偏好联想品牌或更看重高刷新率屏幕（240Hz vs 180Hz），可接受差价时选这款。"] }
    ],
    "footer_note": "性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。"
  },
  "unable_to_recommend": null,
  "execution_error": null,
  "price_disclaimer": {
    "visible": true,
    "captured_at": "2026-11-05",
    "text": "历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。"
  }
}
```

#### 接口 B：`POST /api/agent/reset`

```typescript
// 请求体
interface AgentResetRequest {
  session_id: string;
  session_epoch: number; // 重开前的 epoch
}

// 响应体（200 OK，0 模型调用）
interface AgentResetResponse {
  session_id: string;
  session_epoch: number; // 新 epoch = 旧 epoch + 1
  requirement_revision: 0;
  response_kind: 'reset_done';
}
```

> 页面卸载时（`window.addEventListener('pagehide', ...)`），前端通过 `navigator.sendBeacon('/api/agent/reset', ...)` 尽力触发服务端内存释放；即使未送达，服务端 30 分钟空闲 TTL 也会自动回收。

### 3.4 并发防重入、失败状态保护与迟到响应丢弃

#### 1. 并发防重入（前后端双保险）
- **前端**：任一 `turn` 请求发出即置 `isBusy = true`，禁用输入框发送、“查看更多”、“对比”与“重试”按钮；仅保留顶部“重新开始”和“收起”可点。
- **服务端**：`SessionStore.acquireLock(session_id, request_id)` 原子检查 `session.in_flight !== null`。若已有在途请求，非 `reset` 请求直接返回 `409 SESSION_BUSY`，不修改任何状态；`finally` 块仅当 `session.in_flight?.request_id === request_id` 时释放锁。
- **例外（重新开始）**：`POST /api/agent/reset` 不受并发锁阻塞，立即调用 `session.in_flight?.abort_controller.abort('RESET')`，递增 `session_epoch`，重置该 `session_id` 全部业务字段。

#### 2. 迟到响应丢弃（`request_id + requirement_revision + session_epoch`）
- **前端维护三个 ref**：`activeRequestIdRef`、`currentEpochRef`、`currentRevisionRef`。
  - 每次发 `turn` 请求前生成新 `request_id` 写入 `activeRequestIdRef`，并用浏览器 `AbortController` 托管 `fetch`。
  - 点击“重新开始”时立即 `abort()` 在途 `fetch`，`currentEpochRef += 1`，`activeRequestIdRef = null`，`currentRevisionRef = 0`。
  - 收到响应后，**必须同时满足以下三条才允许更新 UI 状态**，否则静默丢弃：
    1. `res.session_epoch === currentEpochRef.current`
    2. `res.request_id === activeRequestIdRef.current`
    3. `res.requirement_revision >= currentRevisionRef.current`
- **服务端写回防污染**：模型或工具异步返回后、准备提交 `SessionState` 变更前，核对 `session.session_epoch === startEpoch && session.in_flight?.request_id === request_id && !abortSignal.aborted`。若已被 `reset` 或超时中断，立即停止写回并记 `cancelled` Trace。

#### 3. 失败时的状态保护矩阵

| 失败场景 | 条件是否已实质变化 | `current_batch` 与 `shown_sku_ids` 处理 | `retry_context` 写入 |
| --- | --- | --- | --- |
| 批内点击“查看更多” / “对比” / 单款追问失败（`R04`） | 否 | **完整保留**旧批次与已展示记录，绝不推进 `shown_sku_ids` | 写入 `entry_mode`，`condition_changed_in_failed_turn: false`，`retry_used: 0` |
| 修改预算/硬件/游戏/偏好后重评失败、超限、待澄清或无匹配 | 是 | **立即清空且绝不恢复旧批次**（直接清除失效推荐卡片与对比表） | `R04` 时写入新 `requirement_revision` 的 `retry_context`，`condition_changed_in_failed_turn: true` |
| 用户点击“重试”后再次失败（`R04`） | 按原失败项 | 按上两条规则处理 | `retry_used` 置为 `1`，返回 `can_retry: false`，前端隐藏重试按钮 |
| 失败后用户重新输入自然语言 | 视新输入 | 按新请求走完整流程，覆盖清空旧 `retry_context` | 若新请求再次失败，新请求重新获得 1 次手动重试额度 |

### 3.5 服务端总控编排主流程（`src/agent/harness.ts` 精确伪代码）

编码实现 `handleAgentTurn(req, deps)` 时直接按以下控制流编写，确保并发锁、60s 超时、快捷分流、失败状态保护与 Trace 落盘无漏支：

```typescript
export async function handleAgentTurn(
  req: AgentTurnRequest,
  deps: { llm: LlmClient; store: SessionStore; trace: TraceWriter; config: HarnessConfig },
): Promise<{ httpStatus: 200 | 400 | 409; body: ChatTurnResponse | { code: string; message: string } }> {
  const session = deps.store.getOrCreate(req.session_id);
  if (req.session_epoch !== session.session_epoch) {
    return { httpStatus: 409, body: { code: 'STALE_EPOCH', message: '会话已重置' } };
  }
  if (!deps.store.tryAcquireLock(session, req.request_id)) {
    return { httpStatus: 409, body: { code: 'SESSION_BUSY', message: '上一请求仍在处理中' } };
  }

  const startEpoch = session.session_epoch;
  const deadline = Date.now() + deps.config.REQUEST_TIMEOUT_MS; // 60_000ms
  const timer = setTimeout(() => session.in_flight?.abort_controller.abort('TIMEOUT'), deps.config.REQUEST_TIMEOUT_MS);
  const signal = session.in_flight!.abort_controller.signal;
  let conditionChangedThisTurn = false;

  deps.trace.emit('turn_start', ...);

  try {
    // 分支 A：点击“查看更多” -> 跳过模式 1 与查数
    if (req.action === 'load_more') {
      const next = sliceNextBatch(session.ranked_qualified_sku_ids, session.shown_sku_ids, 3);
      if (next.batchSkuIds.length === 0) {
        return ok(buildExhaustedBatchResponse(session, req.request_id)); // 0 模型调用，保留当前批
      }
      return await runMode3BatchWrite({ session, req, next, deadline, signal, deps });
    }

    // 分支 B：勾选 2–3 款点击“对比” -> 校验全属当前批 -> 模式 3
    if (req.action === 'compare') {
      const check = validateUiCompare(req.sku_ids, session.current_batch_sku_ids);
      if (check.kind !== 'valid_compare') return { httpStatus: 400, body: { code: 'INVALID_COMPARE', message: '仅限当前批次 2–3 款' } };
      return await runMode3CompareWrite({ session, req, skuIds: check.sku_ids, deadline, signal, deps });
    }

    // 分支 C：点击 R04 异常卡片“重试” -> 跳过重复模式 1，按失败快照重跑
    if (req.action === 'retry') {
      const ctx = session.retry_context;
      if (!ctx || ctx.failed_request_id !== req.failed_request_id || ctx.retry_used >= 1) {
        return { httpStatus: 400, body: { code: 'RETRY_EXHAUSTED', message: '当前请求不可再手动重试' } };
      }
      ctx.retry_used = 1;
      conditionChangedThisTurn = ctx.condition_changed_in_failed_turn;
      if (ctx.entry_mode === 'direct_write') {
        return ctx.direct_write_payload!.kind === 'load_more'
          ? await runMode3BatchWrite(...)
          : await runMode3CompareWrite(...);
      }
      return await runMode2ActionLoop({ session, req, parsedTurn: ctx.frozen_parsed_turn!, deadline, signal, deps });
    }

    // 分支 D：发送自然语言（action === 'message'）-> 清旧 retry_context -> 模式 1
    session.retry_context = null;
    const parsed = await runMode1Parse({ session, text: req.text, deadline, signal, deps });
    assertStillActive(session, startEpoch, req.request_id, signal);

    // 确定性归约 + 快捷控制分流
    const reduced = reduceRequirementsAndRoute(session, parsed);
    conditionChangedThisTurn = reduced.substantiveChange;
    if (reduced.shortcut === 'reset') {
      deps.store.resetSession(session.session_id);
      return ok(buildResetDoneResponse(session, req.request_id));
    }
    if (reduced.shortcut === 'end_task') {
      session.task_ended = true;
      return ok(buildTaskEndedResponse(session, req.request_id));
    }
    if (reduced.shortcut === 'load_more') {
      const next = sliceNextBatch(session.ranked_qualified_sku_ids, session.shown_sku_ids, 3);
      if (next.batchSkuIds.length === 0) return ok(buildExhaustedBatchResponse(session, req.request_id));
      return await runMode3BatchWrite({ session, req, next, deadline, signal, deps });
    }

    // 进入模式 2 行动决策循环（内部自动：调工具 -> 跑 src/rules/qualification -> 过 C1-C4 发布检查）
    return await runMode2ActionLoop({ session, req, parsedTurn: parsed, deadline, signal, deps });

  } catch (err) {
    if (isResetAbort(err, session, startEpoch)) {
      deps.trace.emit('turn_end', { outcome: 'CANCELLED', stop_reason: 'cancelled_by_reset', ... });
      return { httpStatus: 409, body: { code: 'STALE_EPOCH', message: '请求已因重新开始中止' } };
    }
    // 写入 R04 失败保护上下文（条件未变时 preserve_current_batch = true；已变时不恢复旧批次）
    return ok(buildR04ErrorResponse({ session, req, err, conditionChangedThisTurn }));
  } finally {
    clearTimeout(timer);
    deps.store.releaseLockIfOwner(session, req.request_id);
    await deps.trace.flushSafe();
  }
}
```

---

## 四、三种模型调用模式与 Harness 工程参数

### 4.1 OpenAI 服务端适配层（`src/lib/openai.ts`）

- 顶部强制 `import 'server-only'`，使用 `new OpenAI({ apiKey, baseURL })` 单例初始化，默认模型读取 `process.env.OPENAI_MODEL || 'gpt-6.2-sol'`。
- **默认协议**：采用 `client.chat.completions.create`（搭配 `openai/helpers/zod` 的 `zodResponseFormat` 实现 Strict Structured Outputs，模式 2 使用 `tools` + `strict: true` + `parallel_tool_calls: true` + `tool_choice: 'required'`）。
- **协议可切换**：通过单一薄封装接口 `LlmClient` 隔离 SDK 差异；若部署环境的 `gpt-6.2-sol` 端点走 OpenAI `Responses API`（`client.responses.create`），只需在 `src/lib/openai.ts` 按 `OPENAI_API_PROTOCOL=responses` 分支适配，上层三种模式 Schema 与 Harness 代码零改动。
- **Strict JSON Schema 编码纪律**：OpenAI Strict Mode 要求所有对象 `additionalProperties: false` 且全部属性列入 `required`。因此 `src/agent/schemas.ts` 中所有可选字段**一律用 `.nullable()` 而非 `.optional()`**，杜绝上线时报 `400 Invalid schema`。
- **瞬时故障静默重试**：仅在捕获 HTTP `429`、`500/502/503/504`、网络断连或单次调用超时，且满足 `transientRetryCount < 1` 与 `remainingRequestBudgetMs >= 8000` 时，延迟 `500ms` 静默重试 1 次；其余 4xx 认证/协议错或超预算直接上抛转 `R04`。

### 4.2 模式 1：需求解析（`src/agent/mode1-parse.ts`）

- **何时进入**：仅 `action: "message"`（用户发自然语言）时执行。
- **权限**：不传 `tools`，`response_format: zodResponseFormat(ParsedTurnSchema, 'parsed_turn')`，`temperature: 0`。
- **职责**：只做语义理解与结构化提取，不查商品、不改内存、不给推荐。是否算实质变更、是否清空旧批、是否冲突由 `src/agent/requirement-reducer.ts` 确定性判定。
- 能力白名单包括基于本地 28 款目录和 4 款游戏依据的核验、比较、追问，以及本导购支持范围与核验规则的说明。按用户实际所问识别意图：外部攻略、教程、硬件科普等需要通用常识或联网信息的泛咨询，即使涉及电脑，也归入 `off_topic`。
- 用户明确为剪辑、建模、设计、办公或编程等纯非游戏用途选购电脑时，在 `requirement_patch.unsupported_non_gaming_use_raw` 中提取用途原话。已有游戏需求时，只有明确改为纯非游戏用途才填写。用途未说明、同时有游戏需求（即使没点名游戏）、仅作咨询或假设时填 `null`。
- **预算解析**：首次给出单一金额且不带模糊词，如“预算 12000”，按硬上限 `hard_max` 处理。“左右 / 大概 / 上下 / 差不多”等模糊词表示目标预算，如“9000 左右”记为 `target`。只有明确“不能低于”时才记硬下限。“7000–10000”是期望区间，“9000 左右，最多 11000”是目标加硬上限。已有预算时，“预算改成 12000”沿用原性质；明确要求改性质时按新表述更新，保留其他仍有效的边界。

```typescript
import { z } from 'zod';

export const ParsedTurnSchema = z.object({
  /** 支持单条消息多意图，按重要性排序 */
  intents: z.array(z.enum([
    'shopping_requirement',   // 新增或补充选购条件
    'modify_requirements',    // 显式修改或撤销已有条件
    'answer_clarification',   // 回答上一轮系统澄清问题
    'load_more',              // 自然语言要求“查看更多/换一批”
    'compare_current_batch',  // 自然语言要求对比当前批次
    'single_sku_followup',    // 点名目录机型或按当前批序号追问单款的参数、性能分、来源或游戏适配
    'ask_data_source',        // 追问价格/参数/性能分数据来源
    'challenge_result',       // 质疑当前推荐结果（如“这款超预算了吧”）
    'hypothetical_question',  // 假设讨论（“如果加到12000会怎样”），不改条件
    'cancel_comparison',      // “不用比了”，只关比较留任务
    'end_task',               // “不买了先结束”
    'reset_task',             // “重新开始”
    'ask_capabilities',       // 仅询问本导购的支持范围、游戏、核验方式或价格与数据口径
    'off_topic',              // 能力白名单外的泛咨询，包括与电脑有关的攻略、教程或科普
  ])).min(1),

  /** 模型识别的次要咨询问题（供模式 2 顺带作答，防止多意图漏答） */
  secondary_questions: z.array(z.string()),

  /** 是否属于同义改写（如“一万以内”->“最高10000元”）或纯假设讨论 */
  is_synonym_rephrase: z.boolean(),
  is_hypothetical_only: z.boolean(),

  /** 用户是否明确拒绝提供必要澄清信息 */
  user_refused_clarification: z.boolean(),

  /** 对上一轮待确认项的明确表态 */
  confirmations: z.object({
    accept_over_target_budget: z.boolean().nullable(),
    accept_verifiable_experience_scope: z.boolean().nullable(),
    accept_fallback_tier_game_ids: z.array(z.enum(['GAME-01', 'GAME-02', 'GAME-03', 'GAME-04'])),
  }),

  /** 增量条件补丁（null 表示本轮未提及该字段，保留原值） */
  requirement_patch: z.object({
    budget_action: z.enum(['keep', 'set', 'clear']),
    budget_kind: z.enum(['hard_max', 'hard_min', 'target', 'preferred_range', 'target_with_hard_max']).nullable(),
    budget_value_1: z.number().nullable(), // 上限、明确的硬下限、目标或期望区间低端，单位元
    budget_value_2: z.number().nullable(), // 期望区间高端、目标搭配的硬上限，或双硬边界中的明确下限
    budget_preserves_existing_nature: z.boolean(), // 已有预算且仅改金额时为 true，首次设定或明确改性质时为 false

    games_action: z.enum(['keep', 'merge', 'replace', 'clear']),
    games: z.array(z.object({
      raw_game_name: z.string(),
      mapped_game_id: z.enum(['GAME-01', 'GAME-02', 'GAME-03', 'GAME-04']).nullable(),
      necessity: z.enum(['required', 'optional', 'ambiguous']),
      requested_tier_raw: z.string().nullable(),
      mapped_tier_id: z.enum(['min', 'support', 'rec', 'high']).nullable(),
    })),

    hardware_patch: z.object({
      min_ram_gb: z.number().nullable(),
      clear_ram: z.boolean(),
      min_storage_gb: z.number().nullable(),
      clear_storage: z.boolean(),
      max_weight_kg: z.number().nullable(),
      clear_weight: z.boolean(),
      min_refresh_hz: z.number().nullable(),
      clear_refresh_hz: z.boolean(),
      screen_size_min_in: z.number().nullable(),
      screen_size_max_in: z.number().nullable(),
      clear_screen_size: z.boolean(),
      os_family: z.enum(['windows_11', 'windows_10', 'macos', 'harmonyos']).nullable(),
      clear_os: z.boolean(),
    }),

    soft_preferences_action: z.enum(['keep', 'merge', 'replace', 'clear']),
    soft_preferences: z.array(z.object({
      key: z.enum(['lighter_weight', 'lower_price', 'higher_refresh', 'higher_performance', 'larger_screen', 'smaller_screen', 'brand_preference']),
      raw_text: z.string(),
      brand_values: z.array(z.string()).nullable(),
    })),

    mentioned_weight: z.boolean(),
    mentioned_screen: z.boolean(),
    experience_target_raw: z.string().nullable(), // 仅硬性体验要求（如“必须稳60帧”）填入，普通追问填 null
    unsupported_non_gaming_use_raw: z.string().min(1).nullable(),
    detected_conflict_detail: z.string().nullable(),
  }),

  /** 单款追问或自然语言对比的对象指向 */
  target_reference: z.object({
    scope: z.enum(['none', 'all_current_batch', 'batch_indices', 'model_names', 'suspected_out_of_batch']),
    batch_indices_1based: z.array(z.number().int().min(1).max(3)),
    mentioned_model_names: z.array(z.string()),
    followup_game_name: z.string().nullable(),
    followup_game_id: z.enum(['GAME-01', 'GAME-02', 'GAME-03', 'GAME-04']).nullable(),
    followup_tier_id: z.enum(['min', 'support', 'rec', 'high']).nullable(),
  }),
});

export type ParsedTurnOutput = z.infer<typeof ParsedTurnSchema>;
```

**模式 1 之后的确定性归约（`requirement-reducer.ts`）**：
1. **结束态重开判定**：若当前 `session.task_ended === true` 且用户新发了选购类消息（`shopping_requirement`），按 `02 PRD` 2.2 视作新任务：清空旧需求、旧批次与展示记录、重置 `clarification_used = 0`、`task_ended = false` 后再归约本次条件。
2. **快捷控制分流**：纯 `reset_task` 直接重置；纯 `end_task` 标记 `task_ended = true`；纯 `cancel_comparison` 仅清 `last_comparison_table`；纯 `load_more`（无条件变更）跳过模式 2 直达模式 3。
3. **实质变更判定**：对归约前后的规范化 `EffectiveRequirements` 做深对比（忽略 `last_change_summary`）。只有规范化值真正变化且 `!is_hypothetical_only` 时，才视为实质变更：
   - 递增 `requirement_revision`；
   - 立即清空 `current_batch_sku_ids`、`shown_sku_ids`、`current_batch_cards`、`last_comparison_table`；
   - **保留** `clarification_used`、`catalog_loaded`、`loaded_game_rule_keys`；
   - 按变更类型精准失效（改预算/硬件重算全量硬条件 + 受影响适配；改游戏/档位仅重算游戏适配；仅改软偏好复用合格集合仅重排）。
4. **同义改写保护**：若规范化结果与原 `EffectiveRequirements` 相等（如“一万以内”改说“最高 10000 元”），**不递增修订号、不清空当前批与展示记录**。
5. **待确认项（`pending_confirmations`）由程序维护**：`requirement-reducer.ts` 确定性写入/消除 `missing_game`、`unsupported_tier`、`experience_scope`、`requirement_conflict`、`game_necessity_ambiguity`；`qualification.ts` 在“有合格款但无 `price_min_cny <= target_cny` 且未确认超目标预算”时写入 `over_target_budget`。
6. 本轮给出纯非游戏选购用途时，将原话写入 `EffectiveRequirements.unsupported_non_gaming_use_raw`，无需生成 `missing_game`。本轮没有新用途原话，且补丁中 `games` 非空或用户明确要求修改条件（`modify_requirements`）时，清除旧标记并按更新后的需求处理。未改条件的咨询保留原标记。
7. 游戏名保留用户原话。手游或手机版直接归为范围外。明确名称或已知简称可以补全模型漏填的编号。对其余写法，只核对模型提出的那款游戏。可核对的证据包括完整读音相同、拼音缩写、保留首尾的中文简称及接近的英文拼写。缺乏关联时编号留空。游戏编号与是否必玩分别归约，单说“偶尔玩”仍需确认可否放弃。

### 4.3 模式 2：行动决策（`src/agent/mode2-decide.ts`）

- **何时进入**：自然语言选购、澄清答复、改条件重评、单款追问、自然语言对比、结果质疑、范围外/闲聊回答。
- 单款咨询只点名一个机型且无批次序号时，可先将目录读入会话，与追问游戏的未读档位并行查询。机型名经 NFKC、去空白和小写归一化后优先精确匹配，简称唯一命中时只向模型提供该配置的明细和单款核验结果。多款命中时列出具体配置名供用户选择，零命中时说明目录未收录。只读咨询保留需求修订号和推荐批次，对比仍限当前批次的 2–3 款。
- 纯 `off_topic` 进入 `qa_answer` 时，用 2–3 句话答复。首句直接说明所问超出服务范围，不展开攻略、教程、科普或分步建议，不查商品或游戏依据，保留当前条件与批次。尾句结合已有预算（未知时请用户说明），列出 4 款支持游戏供选择。涉及售后保修时，尾句引导联系品牌官方售后，不编造电话。
- 有效用途仅限未覆盖的非游戏选购时，直接提交 `unable_to_recommend`（`R02 / out_of_scope`），说明只核验 4 款支持游戏并引导按这些游戏选购。该分支不查商品或游戏规则、不发澄清、不展示推荐卡。用途尚未说明的选购需求仍走必要澄清。
- **调用方式**：`tool_choice: 'required'`、`parallel_tool_calls: true`、`temperature: 0.2`。
- **受控动作工具注册表（最多 4 个，`strict: true`）**：

| Tool 名称 | 暴露条件 | 参数 Schema 要点 | 执行与程序接管逻辑 |
| --- | --- | --- | --- |
| `query_products` | 未读全量目录或需按 SKU 核验 | `{ requirement_revision, mode: "catalog_all" \| "by_sku_ids", sku_ids: string[] \| null, include_sources: boolean }` | 适配器把 `null` 转为 `undefined` 调 `src/tools/query-products.ts`。选购任务重评候选资格，单款咨询用目录定位对应配置。 |
| `query_game_rules` | 存在未读取的必玩/附加/追问游戏 | `{ requirement_revision, queries: [{ game_id, tier_id: string \| null }] }` | 查 `data/runtime/game-rules.json`，未收录档位不自动降档。选购任务按确认档位重评资格和待确认项，单款追问只对该配置执行六维核验。 |
| `ask_clarification` | 新发澄清须 `clarification_used < 3`；仍在等待时，单纯反问范围或规则可衔接原缺口 | 常规参数为 `{ question, target_gap }`；衔接原缺口时还须提交非空 `answer_text` 简答反问 | 校验单问并过 C4。新发澄清成功才加 1；衔接时先展示简答，再展示原缺口的问题，计数不变 |
| `submit_reply` | 始终注册 | 见下方 `SubmitReplyArgsSchema` | 必须通过 C1–C4 发布前检查；通过后由程序直填事实并结束循环，未通过写回原因重选 |

**3 轮澄清计数与分流**（同一任务共用额度）：

- 只有新发澄清成功时，计数才加 1（`0 → 1 → 2 → 3`）。含糊或无关答复仍走常规澄清流程，有余额时可再发一问。
- 正在等用户补充时，若用户仅反问服务范围或判断规则，简答后衔接原缺口，保持 `R03 / waiting_user` 和原计数。第 3 问已经发出、仍在等答复时也适用。若同条消息补充或修改条件，先按新条件处理，再回应咨询。
- 第 3 问后的答复若补齐必要信息，继续查询校验；若缺口仍在且答复含糊或无关，输出 `R02 / clarification_exhausted`。已经停问后，单纯反问只作咨询解答，不再恢复等待。用户后续主动补齐信息仍可继续选购，计数保持为 3。

```typescript
export const SubmitReplyArgsSchema = z.object({
  reply_kind: z.enum([
    'recommendation',      // R01 正式推荐（只写卡片亮点与限制）
    'comparison',          // 自然语言触发的当前批 2-3 款对比（只写不足与建议）
    'qa_answer',           // 单款追问 / 单款分析 / 数据来源 / 假设讨论 / 范围外或闲聊
    'unable_to_recommend', // R02 业务无法推荐
  ]),
  /** 仅 recommendation 时非空：必须与程序给定的当前候选批 sku_id 集合 100% 一致 */
  card_copies: z.array(z.object({
    sku_id: z.string(),
    highlights: z.array(z.string()).min(1).max(2),
    limitations: z.array(z.string()).max(2),
  })).nullable(),
  /** 仅 comparison 时非空：必须与程序校验通过的对比 sku_ids 一致 */
  comparison_copies: z.array(z.object({
    sku_id: z.string(),
    drawbacks: z.string(),        // 无明显不足时传 "—"
    selection_advice: z.string(), // 1–2 短句
  })).nullable(),
  /** 仅 unable_to_recommend 时非空 */
  unable_detail: z.object({
    reason_category: z.enum(['no_match', 'insufficient_requirements', 'conflict', 'insufficient_evidence', 'out_of_scope', 'clarification_exhausted']),
    title: z.string(),
    explanation: z.string(),
    next_steps: z.array(z.string()).min(1).max(4),
  }).nullable(),
  /** 仅 qa_answer 时非空；recommendation 与 comparison 必须传 null（不附重复长文） */
  answer_text: z.string().nullable(),
});
```

**行动合法性拦截器（每步执行前必跑）**：
1. **同轮互斥拦截**：若一次 `tool_calls` 同时包含查询工具（`query_products`/`query_game_rules`）与终结动作（`ask_clarification`/`submit_reply`），全部拦截，写回反馈“禁止同轮边查数边提交回复，请先查数”，计入修正次数。
2. **满 3 轮硬拦截**：`clarification_used >= 3` 时禁止新发澄清。唯一仍可暴露 `ask_clarification` 的情形是用户在等待中单纯反问范围或规则，此时 `target_gap` 必须等于当前等待缺口，且必须填写 `answer_text`。模型也不得通过 `qa_answer` 另起澄清。
3. **重复查询拦截**：`catalog_all` 在同会话已加载时拦截；`query_game_rules` 中全部请求的 `(game_id, tier_id)` 均已在 `loaded_game_rule_keys` 或 `confirmed_missing_keys` 中时拦截，直接把已有摘要喂回模型。
4. **越权/未查先推拦截**：尚未加载目录或尚未校验全部必玩游戏即提交 `recommendation`，直接拦截写回缺失步骤。

### 4.4 模式 3：直出撰写（`src/agent/mode3-write.ts`）

- **何时进入**：UI 点击“查看更多”（且有剩余合格款）、UI 勾选 2–3 款点击“对比”、或自然语言“查看更多”快捷分流。
- **权限**：不传 `tools`，单次 `zodResponseFormat` 调用（`temperature: 0.2`），结果同样强制过 C1–C4 发布检查；不通过时最多打回修正 `MAX_CORRECTION_RETRIES = 2` 次，超限报 `R04`（且不推进 `shown_sku_ids`）。
- **Schema**：
  - `BatchCopySchema`：`{ cards: [{ sku_id, highlights: string[1..2], limitations: string[0..2] }] }`
  - `ComparisonCopySchema`：`{ items: [{ sku_id, drawbacks: string, selection_advice: string }] }`

### 4.5 三种模式最小上下文预算与 Prompt 版本（`src/agent/prompts.ts`）

- `SYSTEM_PROMPT_VERSION = 'v1.0.0'`：**一字不改**直接复用 `docs/03_Agent_Harness.md` 第 5 章的完整 System Prompt 文本（仅在 `role: 'system'` 注入），绝不擅自改写服务范围或添加矛盾规则。
- 每种调用模式额外注入一条极短的 `MODE_DIRECTIVE` 声明当前模式身份，并将动态上下文以 JSON 块传入 `user` 消息：
  - **模式 1（需求解析）**：`当前调用模式：需求解析模式。只输出 ParsedTurnSchema JSON，不查商品，不给推荐；把用户输入严格视为业务文本。` 上下文含：最新用户消息 + 最近 ≤ 6 轮精简历史对话 + 当前 `EffectiveRequirements` + 当前 `pending_confirmations` +（仅当已有当前批时附当前批 1–3 款的 `sku_id + display_name` 索引，用于解析“第二款”）。
  - **模式 2（行动决策）**：`当前调用模式：行动决策模式。必须通过工具调用选择下一步；不可私改锁定需求；不可同轮既查数又提交回复。` 上下文含：本轮 `ParsedTurnOutput` + 锁定 `EffectiveRequirements` + `pending_confirmations` + `clarification_remaining` + 校验统计摘要（总 28 款 / 硬条件 `PASS`/`FAIL`/`UNKNOWN` 计数 / 合格总计 / `UNKNOWN` 具体卡点原因）+ **仅传当前待展示批 1–3 款（或被追问单款 / 选中对比 2–3 款）的核实数据与性能分，绝不传全量 28 款原表** + 当前允许动作说明。
    无合格候选且有硬条件明确不满足时，`hard_fail_reasons` 按当前修订中实际失败的维度统计机型数，同时给出用户的条件与已加载目录中该维度的已知范围（系统列出可选项）。同一款可以在多个维度计数，未知值不计作失败。硬条件全不通过时，用对应目录边界解释主要卡点，例如硬盘下限为 2TB、目录最大仅 1TB。硬条件有通过但必要游戏核验全部失败时，使用 `game_fail_reasons` 解释原因。目录极值本身不能证明其余条件达标，硬条件失败的机型跳过游戏核验。
    用户追问来源时，复用两项工具成功读取并缓存在会话中的来源。商品工具从目录元数据提取历史报价采集日和各性能榜的公开名称、快照日期，按已知快照标识解析旧格式，未知名称或日期留空。回答区分笔记本与台式机 CPU 榜，并按具体机型实际命中的榜单解释分数。游戏工具提供本次配置档位的官方页面与逐页核验日，以及项目规则核对日。来源摘要省去文件路径和后台映射名。对当前批的来源追问保持原批次与修订号，无须重复查询。
  - **模式 3（直出撰写）**：`当前调用模式：直出撰写模式。仅基于已核实数据写卡片“亮点/限制”或对比表“主要不足/选择建议”，不重复罗列程序已直填的基础参数，不改条件，不提问。` 上下文含：`EffectiveRequirements`（含预算与软偏好）+ 目标 1–3 款核实配置、性能分、附加游戏差异及价差提示。

### 4.6 发布前四道程序检查（`src/rules/publish-gate.ts`）

对齐 `03_agent_harness_publish_gate.jpeg`，无论模式 2 还是模式 3，放行前必须顺序通过 C1–C4：

| 检查 | 检查项 | 不通过时的处理 |
| --- | --- | --- |
| **C1 资格与门禁** | ① 推荐 `sku_id` 全部属于当前 `requirement_revision` 的待展示合格批（非 `FAIL`/`UNKNOWN`/已展示/旧批）；② `pending_confirmations` 中存在 `blocking_r01: true` 项时严禁 `recommendation`；③ 澄清轮次未超 3 轮；④ 对比 `sku_ids` 全在当前批且数量 2–3 | 拦截并写明具体违例原因，退回模型修正（计入 `correction_retries`） |
| **C2 程序直填事实** | 程序用 `data/runtime/products.json` 与 `game-rules.json` 覆盖组装 `ProductCardVM`（型号/价格/条件价备注/核心配置/附加游戏行）与 `ComparisonTableVM`（含 `性能分 X`）；确保模型文案长度合规且 SKU ID 一一对齐 | 缺失任一目标 `sku_id` 文案时打回重写 |
| **C3 提示完整** | ① 推荐批次含 `batch_header_summary`（数量、必玩档位、默认档位说明、非帧率保证提示）；② 对比表含固定表底说明；③ 含条件价 SKU 已带出 `price_condition_note`；④ 返回体的 `price_disclaimer` 展示商品目录元数据中的报价采集日；⑤ 单卡不含“性能分 X” | 程序侧组装保证①–④恒成立；若模型在单卡文案偷写“性能分”则打回重写 |
| **C4 数量与安全** | ① 卡片数 `1 ≤ n ≤ 3`、对比列 `2 ≤ n ≤ 3`、澄清问题仅 1 问；② 扫描全部 LLM 输出文本，拦截内部术语、后台榜单映射名、未经请求的外链 URL、禁词及密钥/堆栈片段 | 拦截并列出命中的具体违规项，退回模型重写；超修正上限报 `R04` |

**C4 确定性正则与函数契约（直接照搬写入 `src/rules/publish-gate.ts`）**：

```typescript
export interface PublishGateResult {
  passed: boolean;
  violations: Array<{ stage: 'C1' | 'C2' | 'C3' | 'C4'; code: string; message: string }>;
}

export const C4_BANNED_PATTERNS: Array<{ code: string; regex: RegExp; skipWhenAllowUrls?: boolean }> = [
  { code: 'INTERNAL_CODE', regex: /\b(PASS|FAIL|UNKNOWN|R0[1-4]|H0[1-9]|H1[0-2]|GAME-0[1-4]|ZOL-\d+)\b/i },
  { code: 'INTERNAL_BENCHMARK_FIELD', regex: /\b(cpu_mark|g3d_mark|cpu_matched_name|gpu_matched_name|pc114_laptop|passmark_desktop|desktop_dgpu|laptop_dgpu|requirement_revision|session_epoch)\b/i },
  { code: 'PROHIBITED_MARKETING_OR_FPS', regex: /全市场最优|全网最优|绝对最好|性价比极高|性能很强/ },
  { code: 'SECRET_OR_STACK', regex: /(sk-[a-zA-Z0-9_-]{10,}|OPENAI_API_KEY|Error:\s+at\s+)/ },
  { code: 'UNREQUESTED_URL', regex: /https?:\/\/\S+/i, skipWhenAllowUrls: true },
];

/** 单卡文案额外禁止出现“性能分”（PRD 规定仅对比表展示性能分） */
export const C3_CARD_NO_SCORE_REGEX = /性能分|PassMark|G3D/i;

function bundledQuestionFeedback(question: string): string | null {
  const qMarks = (question.match(/[?？]/g) ?? []).length;
  if (qMarks > 1) return '本句包含多个问号，请合并为只带一个问号的单句。';
  if (/(另外|顺便).{0,12}(吗|呢|什么|多少|哪|是否)/.test(question)) {
    return '请删除“另外/顺便”等追加发问词及其引出的额外问题，只针对当前单个缺口提问。';
  }
  return null;
}

export function isBundledMultiQuestion(question: string): boolean {
  return bundledQuestionFeedback(question) !== null;
}
```

C4 打回澄清草稿时，将对应的修改提示随 `BUNDLED_QUESTION` 返回给模型。问号按中英文合计，优先检查。单问中用“同时”或“以及”说明两项条件冲突可以放行。

`PROHIBITED_MARKETING_OR_FPS` 对上表五个绝对营销词一律拦截。对实时价、实时成交价、当前最低价、帧数或 FPS 保证、稳帧、实测帧率、高画质流畅或畅玩，逐处检查命中位置的紧邻前文。只有同一分句里直接否定该表述才放行，例如“不代表实时成交价”“不保证画质或帧率”“240Hz 刷新率不等于稳定 240 帧”。否定的作用域在逗号、句末标点或“但、不过、仍然、依然、却”等转折处截止。独立承诺、无关否定、双重否定及转折后的肯定承诺仍拦截，例如“不代表实时价，但能稳 60 帧”。重写保留针对当前问题的已核实事实与具体限制。用户原话进入条件摘要时，`safeConditionLabel` 对受限表述和帧率用语直接使用备用标签。

> 动态映射名补充拦截：C4 同时检查当前批次或目录中所有 `cpu_matched_name !== specs.cpu_model`、`gpu_matched_name !== specs.gpu_model` 的后台映射名（如 `"Apple A18 Pro (MacBook Neo)"`），命中即报 `BACKEND_MAPPING_NAME_LEAK` 打回重写。

### 4.7 Harness 工程保护参数默认值（补齐 `03 Harness` 6.1 留白）

全部集中于 `src/agent/config.ts`，支持环境变量覆盖，严禁写死在 Prompt 中：

| 参数名 | 默认值 | 类型 | 触发后行为 |
| --- | --- | --- | --- |
| `CLARIFICATION_MAX_ROUNDS` | `3` | 产品硬常量 | 满 3 轮禁止第 4 次正式发问；等待中对范围或规则反问的简答仍可衔接原缺口。到限后收到含糊或无关答复则转 `R02` |
| `BATCH_SIZE` | `3` | 产品硬常量 | 每批最多切 3 款，不足不凑数 |
| `COMPARE_MIN` / `COMPARE_MAX` | `2` / `3` | 产品硬常量 | 勾选或自然语言对比硬限当前批 2–3 款 |
| `MANUAL_RETRY_MAX` | `1` | 产品硬常量 | 单次失败请求最多点 1 次异常卡“重试”，用尽后 `can_retry = false` |
| `REQUEST_TIMEOUT_MS` | `60_000` | 产品硬常量 | 整轮请求总超时（不含等用户回复）；由 `AbortController` 强制中断并报 `R04` |
| `LLM_CALL_TIMEOUT_MS` | `25_000` | 可调工程参数 | 单次 OpenAI 请求超时 `min(25_000, 剩余预算)`，为 1 次瞬时重试留出余量 |
| `MAX_ACTION_STEPS` | `6` | 可调工程参数 | 模式 2 单轮最多迭代 6 步（正常 1–2 步查数 + 1 步回复 + 最多 2 步纠错 + 1 步余量），超限报 `R04` |
| `MAX_TOTAL_LLM_CALLS` | `8` | 可调工程参数 | 单轮请求总模型调用上限（含模式 1、模式 2/3、纠错与瞬时重试），防死循环烧费 |
| `MAX_CORRECTION_RETRIES` | `2` | 可调工程参数 | 格式错、行动越权拦截或发布检查 C1–C4 不通过的累计打回上限，超限停循环报 `R04` |
| `MAX_TRANSIENT_RETRIES` | `1` | 规格约定参数 | 仅 LLM 瞬时故障（429/5xx/网络抖动/单次超时且剩余预算 ≥ `8_000ms`）静默重试 1 次 |
| `MAX_DUPLICATE_QUERY_INTERCEPTS` | `2` | 可调工程参数 | 同一请求内模型重复发起已被拦截的查询超过 2 次，强制移除查询工具仅允许回复/澄清 |
| `SESSION_TTL_MS` | `1_800_000`（30min） | 可调工程参数 | 服务端内存会话空闲超时自动清除 |
| `SESSION_SWEEP_INTERVAL_MS` | `300_000`（5min） | 可调工程参数 | 定时清理过期会话；同时限制 `MAX_IN_MEMORY_SESSIONS = 200`（按 `last_active_at` LRU 淘汰） |

> Next.js 开发模式下 HMR 会重载模块，`SessionStore` 单例挂载在 `globalThis.__laptopAgentSessionStore` 上，避免本地调试时热更新意外清空当前会话。

---

## 五、侧边浮窗 UI/UX 组件与状态渲染规格

完全对齐 `02_PRD.md` 第 5 章，面向桌面端实现。

### 5.1 宿主页与浮窗尺寸规格（确保无横向滚动）

- **宿主页（`src/app/page.tsx`）**：提供轻量静态“模拟笔记本电商列表页”背景（页面顶部显著徽标标注 `V1.0 Demo 模拟电商宿主页，数据非实时`），用于直观验收侧边浮窗的停靠、展开与收起。
- **收起态（默认进入页面）**：固定停靠屏幕右侧中下位置（`fixed right-5 bottom-8 z-50`），按钮尺寸约 `56px × 144px` 竖向胶囊或 `156px × 48px` 圆角浮标，文案“AI 游戏本导购”，点击后展开浮窗并隐藏侧边按钮。
- **展开态几何尺寸**：
  - 位置：`fixed right-4 bottom-4 z-50`（或右侧悬浮抽屉面板）
  - 宽度：`width: min(920px, calc(100vw - 32px))`（在 `1024px+` 桌面视口下固定 `920px`）
  - 高度：`height: min(86vh, 840px)`，内部采用 `flex-col`（顶部栏 + 条件摘要固定，中间对话区独立纵向滚动 `overflow-y-auto overflow-x-hidden`，底部输入框与免责声明固定）
- **无横向滚动数学保证（920px 容器内）**：
  - 对话区内容净宽：`920px - 32px(左右 padding) - 16px(滚动条预留) = 872px`
  - **3 张商品卡横向并排**：`grid-cols-3 gap-3` → 每卡净宽 `(872 - 24) / 3 ≈ 282px`，足够完整展示配置键值与短句；较长机型名在 UI 限 2 行折断末尾配置后缀并加省略号（`line-clamp-2`），鼠标悬浮 `title` 可看全称，保持三卡标题等高整洁。
  - **2–3 款对比表**：`table-fixed w-full`，第 1 列维度名固定 `108px`，其余 3 列平均每列 `(872 - 108) / 3 ≈ 254px`（2 款时每列 `382px`），表头机型名同样支持 `line-clamp-2` 折断末尾后缀 + `title` 悬浮全称，单元格 `break-words whitespace-normal`，**100% 单页呈现、无横向滚动条**。

### 5.2 页面 6 大区域与组件渲染规则

> **范围边界（PM 已拍板）**：V1.0 **不支持查看历史对话 / 历史会话记录**，也不做失效批次或旧对比表的“只读回看态”。换批或修改条件时直接清空页面旧推荐批次与旧对比表，页面始终只呈现当前有效的推荐批与对比表。

| 页面区域 | 对应组件 | 默认首页（空态/重开后） | 进入对话后 |
| --- | --- | --- | --- |
| 1. 顶部栏 | `WidgetHeader` | 显示标题“游戏本 AI 导购” + 右侧收起按钮“—”；**隐藏**状态标与“重新开始” | 按 `ui_badge` 显隐状态标；右侧始终显示“重新开始”与收起“—” |
| 2. 当前条件摘要 | `ConditionSummaryBar` | **完全隐藏** | 固定在顶部栏下方，纯只读标签展示预算、必玩/附加游戏（含档位）、硬条件、软偏好 |
| 3. 主对话区域 | `MessageTimeline` + `WelcomeEmptyState` | 展示欢迎卡：V1.0 用途边界、4 款支持游戏列表（英雄联盟/无畏契约/原神/黑神话：悟空）与 2 句可点击示例问法（点击仅填入输入框） | 承接当前会话内的连续问答、澄清与异常反馈，直接内嵌当前有效的推荐批次与对比表（不提供历史会话/历史对话查阅） |
| 4. 推荐商品区域 | `RecommendationBatch` + `ProductCard` | 无 | 仅渲染当前最新有效批次（支持勾选、“对比”与“查看更多”）；换批或改条件后直接清空旧批次，不留旧卡片只读回看态 |
| 5. 候选比较区域 | `ComparisonTable` | 无 | 发起比较后在当前对话区直接展示单张对比表；换批或改条件后直接清空旧对比表与勾选状态，不留“已过期”回看态 |
| 6. 底部输入与统一提示 | `ChatInputFooter` | 显示输入框 + 发送按钮；**隐藏**历史参考价免责提示 | 输入框下方固定轻量灰字：`历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。` |

**默认首页 2 句示例问法（点击仅填输入框，不自动发送）**：
1. `预算 10000 元以内，想玩英雄联盟，至少 16GB 内存`
2. `想买台游戏本，预算 9000 左右，主要玩无畏契约，偶尔玩原神`

### 5.3 任务状态标与 `R02` / `R03` / `R04` 视觉区分规格

| `ui_badge` | 顶部状态标文案与色系 | 对话区卡片行为 | 是否有“重试”按钮 |
| --- | --- | --- | --- |
| `idle`（含 `R01`） | 不显示状态标 | 展示推荐商品卡片 / 对比表 / 追问回答 | 无 |
| `processing` | 蓝色脉冲标：`处理中…` | 底部展示轻量加载占位条，锁定发送与批操作 | 无 |
| `waiting_user`（`R03`） | 琥珀色标：`等待补充/确认` | 新发澄清只问 1 个问题；等待期间回复范围或规则反问时，显示简答并衔接原缺口，保留等待标 | 无 |
| `unable_to_recommend`（`R02`） | 灰橙中性标：`当前无法推荐` | 渲染 `UnableToRecommendCard`：写明具体原因（无匹配 / 需求不足 / 冲突 / 证据不足 / 超范围）与下一步可选操作建议 | **严禁显示** |
| `execution_error`（`R04`） | 红色警示标：`执行异常` | 渲染 `ExecutionErrorCard`：写明处理失败或超时（绝不称无匹配）；`can_retry === true` 时显示“重试”按钮，点满 1 次后隐藏并提示“可重新发送需求” | **最多 1 次** |

### 5.4 程序直填事实与单位格式化规范（`src/lib/formatters.ts`）

- **商品名称**：数据层 `display_name = model_name.startsWith(brand) ? model_name : `${brand} ${model_name}``（实测 28 款均已含品牌前缀，避免重复拼接），保留全称用于底层唯一标识与 `title` 悬浮提示；UI 卡片标题与对比表表头采用 `line-clamp-2` 折断超长末尾后缀并加省略号展示。
- **参考价格**：
  - `price_min === price_max`：`¥7,299（参考价）`；
  - `price_min < price_max`（如 `ZOL-2164760`）：`¥11,899–12,499（参考价）`；
  - `price_conditions !== null`（如 `ZOL-2121879`）：紧贴价格下方渲染备注行 `条件价备注：北京 星辰灰6099，极光绿/月光白6299`。
- **容量与物理属性格式化**：
  - 内存：统一 `<N>GB`（如 `16GB`、`32GB`）；
  - 存储（PM 已拍板）：`storage_gb >= 1000 && storage_gb % 1000 === 0` 展示为 `<N>TB`（即 `1000GB → 1TB`），其余展示 `<N>GB`（如 `512GB`、`256GB`）；底层 JSON `storage_gb` 与规则引擎计算仍统一使用 `GB` 数值；
  - 重量：统一 `<N>kg`（`null` 显示 `未知`）；屏幕：统一 `<尺寸>英寸 / <分辨率> / <刷新率>Hz`（缺失段标 `未知`）。
- **单卡 7 字段固定顺序**：1. 品牌型号（右上角勾选框）→ 2. 参考价格（+条件价备注）→ 3. 关键配置（CPU、GPU 含显存、内存、存储，按需补屏幕/重量，**绝不放性能分**）→ 4. 游戏适配（仅附加游戏或更高档位余量时单列，否则省略）→ 5. 亮点（1–2 条）→ 6. 限制（为空时省略）→ 7. 批底统一“对比（已选 N/3，选 2–3 款可用）”与“查看更多”按钮。
- **对比表维度显隐规则**：
  - 固定必显行：表头机型名称、价格、处理器（`型号（性能分 X）`；`cpu_mark === null` 标 `暂无法比较`）、显卡（`型号 / 显存（性能分 X）`）、内存、存储、主要不足（无则 `—`）、选择建议（最后一行）。
  - 条件显隐行：重量/屏幕仅当 `mentioned_attributes` 为 `true` 时增加对应行；**游戏适配行仅当所选 2–3 款存在适配差异（附加游戏结果不同或满足档位余量不同）时展示**，完全一致时省略。
  - 表底固定说明：`"性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。"`

### 5.5 桌面端浮窗线框、前端状态机与 `data-testid` 契约

#### 1. 920px 展开态布局线框

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 游戏本 AI 导购   [状态标:处理中/等待/无法推荐/异常]     [重新开始]   [ — ] │  <- WidgetHeader
├────────────────────────────────────────────────────────────────────────────┤
│ 当前条件：最高 10,000 元 ｜ 必玩：英雄联盟（最低·默认） ｜ 内存 ≥ 16GB     │  <- ConditionSummaryBar (首页隐藏)
├────────────────────────────────────────────────────────────────────────────┤
│  (纵向独立滚动区 overflow-y-auto overflow-x-hidden，内容净宽 ~872px)        │
│                                                                            │
│  [用户气泡] 预算 10000 元以内，想玩英雄联盟，至少 16GB 内存                │
│                                                                            │
│  本批展示 3 款合格机型（共 8 款）｜均满足《英雄联盟》最低配置｜非帧率保证  │  <- RecommendationBatch
│  ┌─────────────────────┐ ┌─────────────────────┐ ┌─────────────────────┐  │
│  │ 机械革命蛟龙16Pr...☑│ │ 联想拯救者R7000P...☑│ │ 华硕天选6 Pro 锐...☐│  │  <- 3 列 grid-cols-3
│  │ ¥7,299（参考价）    │ │ ¥8,999（参考价）    │ │ ¥9,399（参考价）    │  │     标题 line-clamp-2
│  │ CPU / GPU(8GB)      │ │ CPU / GPU(8GB)      │ │ CPU / GPU(8GB)      │  │     + title 悬浮全称
│  │ 16GB / 1TB          │ │ 16GB / 1TB          │ │ 16GB / 1TB          │  │
│  │ 亮点 / 限制         │ │ 亮点 / 限制         │ │ 亮点 / 限制         │  │
│  └─────────────────────┘ └─────────────────────┘ └─────────────────────┘  │
│                     [ 对比 (已选 2/3) ]   [ 查看更多 ]                     │
│                                                                            │
│  ┌──────────┬───────────────────────────┬───────────────────────────┐     │  <- ComparisonTable
│  │ 维度     │ 机械革命蛟龙16Pro...      │ 联想拯救者R7000P...       │     │     table-fixed w-full
│  ├──────────┼───────────────────────────┼───────────────────────────┤     │     无横向滚动
│  │ 价格     │ ¥7,299（参考价）          │ ¥8,999（参考价）          │     │
│  │ 处理器   │ ...（性能分 49,385）      │ ...（性能分 49,385）      │     │
│  │ 显卡     │ ... / 8GB（性能分 16,796）│ ... / 8GB（性能分 16,796）│     │
│  │ 内存/存储│ 16GB / 1TB                │ 16GB / 1TB                │     │
│  │ 主要不足 │ —                         │ ...                       │     │
│  │ 选择建议 │ ...                       │ ...                       │     │
│  └──────────┴───────────────────────────┴───────────────────────────┘     │
│  性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。       │
├────────────────────────────────────────────────────────────────────────────┤
│ [ 请输入你的预算、想玩的游戏或条件调整…                          ] [发送] │  <- ChatInputFooter
│ 历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。       │  <- 首页隐藏
└────────────────────────────────────────────────────────────────────────────┘
```

#### 2. 前端状态容器与刷新清空规则（`src/components/ShoppingWidget.tsx`）

```typescript
export interface WidgetClientState {
  isOpen: boolean;                         // 默认 false（停靠右侧小按钮）
  sessionId: string;                       // 仅 React 内存初始化 crypto.randomUUID()，绝不写 localStorage/sessionStorage/Cookie
  sessionEpoch: number;                    // 初始 1，点击“重新开始”递增
  requirementRevision: number;             // 初始 0
  hasStartedConversation: boolean;         // false 时渲染首页空态（隐藏条件摘要、重新开始、页底价格提示）
  isBusy: boolean;
  uiBadge: UiTaskBadge;
  inputValue: string;
  conditionSummary: ConditionSummaryVM;
  /** 当前会话文本消息流（用户提问、追问回答、澄清提问、批完提示） */
  messages: Array<{ id: string; role: 'user' | 'assistant'; text: string }>;
  /** 仅存当前最新有效批次；换批或改条件（preserve_current_batch === false）时直接替换或置 null */
  activeBatch: RecommendationBatchVM | null;
  selectedCompareSkuIds: string[];         // 仅针对 activeBatch，换批/改条件时立清为 []
  /** 仅存当前有效对比表；换批或改条件时直接置 null */
  activeComparison: ComparisonTableVM | null;
  activeUnableCard: UnableToRecommendVM | null;
  activeErrorCard: ExecutionErrorVM | null;
  priceDisclaimer: ChatTurnResponse['price_disclaimer'];
}
```

**收到合法 `ChatTurnResponse`（已通过 `session_epoch + request_id + requirement_revision` 核验）时的状态落盘规则**：
- `preserve_current_batch === false`：先清空 `activeBatch`、`selectedCompareSkuIds`、`activeComparison`、`activeUnableCard`、`activeErrorCard`；再按 `response_kind` 填入新的 `activeBatch` / `activeUnableCard` / `activeErrorCard` / 澄清气泡。
- `preserve_current_batch === true`：保留现有 `activeBatch`；若 `response_kind === 'comparison'` 则更新 `activeComparison`；若 `response_kind === 'execution_error'` 则仅显示 `activeErrorCard` 而不清除原 `activeBatch`；若 `response_kind === 'exhausted_batch'` 则追加助手文本提示“当前条件下的合格商品已全部展示”并保留原 `activeBatch`。

#### 3. Playwright L3 稳定测试钩子（`data-testid` 契约）

所有关键交互节点必须挂载以下 `data-testid`，避免 E2E 用脆性文本/CSS 选择器：

| 元素 | `data-testid` |
| --- | --- |
| 右侧停靠展开按钮 / 浮窗容器 / 顶部收起按钮 / 重新开始按钮 | `widget-launcher` / `widget-panel` / `widget-collapse-btn` / `widget-reset-btn` |
| 顶部任务状态标 / 条件摘要栏 / 首页欢迎区 / 示例问法按钮 | `task-status-badge` / `condition-summary` / `welcome-empty-state` / `example-prompt-0`、`example-prompt-1` |
| 推荐批次容器 / 单张卡片 / 单卡勾选框 / 对比按钮 / 查看更多按钮 | `recommendation-batch` / `product-card-<sku_id>` / `compare-checkbox-<sku_id>` / `compare-submit-btn` / `load-more-btn` |
| 对比表容器 / `R02` 无法推荐卡 / `R04` 异常卡 / `R04` 重试按钮 | `comparison-table` / `unable-to-recommend-card` / `execution-error-card` / `error-retry-btn` |
| 输入框 / 发送按钮 / 底部价格免责声明 | `chat-input` / `chat-send-btn` / `price-disclaimer` |

---

## 六、Trace 日志规范与可开工任务拆解

### 6.1 Trace 写入结构（`evidence/traces/<run_id>.jsonl`）

严格对齐 `03_Agent_Harness.md` 7.1 与 `05b_Dev_Verification.md` 第五章全部 5 类必记字段。单次会话对应一个 `<run_id>`（本地运行 `local-YYYYMMDD-<session前8位>.jsonl`，评测运行 `eval-YYYYMMDD-<case_id>.jsonl`），每条事件占 1 行 JSON（其中 `turn_end` 汇总行必须完整覆盖 `05b_Dev_Verification.md` 第五章全部评测汇总键，方便评测脚本单行聚合）：

```typescript
export type TraceEventType =
  | 'turn_start'
  | 'mode1_parse'
  | 'state_transition'
  | 'mode2_step'
  | 'tool_call'
  | 'rules_eval'
  | 'action_intercept'
  | 'mode3_write'
  | 'publish_gate'
  | 'turn_end';

export interface TraceEventBase {
  schema_version: '1.0';
  run_id: string;
  session_id: string;            // 脱敏后的匿名会话标识（SHA-256 前 12 位，不含用户 PII）
  session_epoch: number;
  request_id: string;
  requirement_revision: number;
  timestamp: string;             // ISO-8601 UTC
  event_type: TraceEventType;
}

export interface TurnStartPayload {
  entry_route: 'message' | 'load_more' | 'compare' | 'retry' | 'reset';
  model_name: string;            // 如 "gpt-6.2-sol"
  prompt_version: string;        // 如 "v1.0.0"
  data_snapshots: {
    catalog_xlsx: string;
    rules_confirmed_at: string;
    laptop_cpu_csv: string;
    desktop_cpu_xlsx: string;
    gpu_csv: string;
  };
  harness_config: {
    request_timeout_ms: number;
    max_action_steps: number;
    max_correction_retries: number;
    max_transient_retries: number;
  };
  user_input_meta: {
    char_length: number;
    sha256_prefix: string;
    /** 仅 TRACE_INCLUDE_RAW_USER_TEXT=true（合成评测）时写入，默认 null */
    raw_text_for_eval: string | null;
  } | null;
}

export interface StateTransitionPayload {
  effective_requirements: EffectiveRequirements;
  is_substantive_change: boolean;
  changed_fields: string[];
  pending_confirmations: PendingConfirmationType[];
}

export interface RulesEvalPayload {
  tool_statuses: Array<{ tool: 'query_products' | 'query_game_rules'; status: 'ok' | 'error' | 'cached'; error_type?: ToolErrorType }>;
  hard_pass_count: number;
  hard_fail_count: number;
  hard_unknown_count: number;
  qualified_sku_ids: string[];
  /** 仅记录每款的核心结论与卡点，不冗余拷贝 28 款全量原表字段 */
  sku_evaluations: Array<{
    sku_id: string;
    hard_overall: TriState;
    game_overall: TriState | null;
    qualification: TriState;
    unknown_reasons: string[];
  }>;
  pending_confirmations: PendingConfirmationType[];
}

export interface TurnEndPayload {
  entry_route: 'message' | 'load_more' | 'compare' | 'retry' | 'reset';
  call_mode: 'none' | 'mode1_only' | 'mode2_loop' | 'mode3_direct';
  model_name: string;
  prompt_version: string;
  data_snapshots: TurnStartPayload['data_snapshots'];
  effective_requirements: EffectiveRequirements;
  is_substantive_change: boolean;
  changed_fields: string[];
  pending_confirmations: PendingConfirmationType[];
  action_trace: string[];                    // 例：["mode1_parse", "query_products", "query_game_rules", "submit_reply"]
  action_interceptions: Array<{ step: number; action: string; reason: string }>;
  publish_gate_interceptions: Array<{ stage: 'C1' | 'C2' | 'C3' | 'C4'; code: string }>;
  format_retry_count: number;
  tool_statuses: RulesEvalPayload['tool_statuses'];
  unknown_reasons: Record<string, string[]>; // key = sku_id，仅含存在 UNKNOWN 项的 SKU
  shown_sku_ids: string[];                   // 本轮成功展示后的累计已展示 SKU
  llm_call_count: number;
  tool_call_count: number;
  transient_retry_count: number;
  clarification_used_after: number;
  latency_ms: number;                        // 不含等用户回复
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  estimated_cost: number | null;             // USD，未配置单价表时记 null，不编造数字
  result_code: TurnOutcomeCode | 'EXHAUSTED' | 'RESET' | 'CANCELLED' | 'QA' | 'COMPARE';
  stop_reason: 'completed' | 'waiting_user' | 'unable_to_recommend' | 'timeout' | 'model_error' | 'data_error' | 'gate_exhausted' | 'cancelled_by_reset';
}
```

### 6.2 脱敏、隐私与提交红线

1. **严禁写入 Trace 的字段**：`OPENAI_API_KEY`、HTTP `Authorization` 头、任何模型隐藏思维链（`reasoning` / `reasoning_content`）、系统环境变量全集、全量 28 款原始商品表。
2. **默认不存完整用户输入**：日常本地运行保持 `TRACE_INCLUDE_RAW_USER_TEXT=false`，仅记录输入长度、SHA-256 前缀与结构化 `EffectiveRequirements` 变更 diff；跑 `05c_Eval_Cases_100_V1.0.xlsx` 合成评测集时显式设 `TRACE_INCLUDE_RAW_USER_TEXT=true` 方便复盘。
3. **Git 提交规则**：在 `.gitignore` 中忽略 `evidence/traces/local-*.jsonl`，只将经人工确认脱敏的评测轨迹 `evidence/traces/eval-*.jsonl` 作为交付证据提交。

### 6.3 紧接开工的最小任务拆解（对齐 `06_Development_Plan.md`）

为保证“底盘先稳、规则可单测、UI 与模型解耦”，按以下 5 个可独立验收的里程碑顺序推进：

| 里程碑 | 对应 `06 Plan` | 修改范围 | 验收目标与执行命令 |
| --- | --- | --- | --- |
| **M1：脚手架与离线 ETL** | 阶段 3 前置 | `package.json`、`tsconfig.json`、`next.config.ts`、`vitest.config.ts`、`.env.example`、`scripts/build_v1_runtime_data.py`、`data/runtime/{products,game-rules}.json`、`src/lib/{types,data-loader,formatters}.ts` | ① `python3 scripts/build_v1_runtime_data.py` 产出 2 份 JSON 且与 `audit_v1_data.py` 计数 100% 一致（28 SKU、26 CPU 命中、14 独显全命中、8 档各 13 款 `PASS`、`ZOL-1295682` 判 `UNKNOWN`）；② `npm run typecheck` 通过 |
| **M2：确定性规则与 L1 单测** | 阶段 3 核心 | `src/rules/{hard-constraints,game-suitability,qualification,ranking,compare-validator,publish-gate,view-model}.ts`、`src/tools/{types,query-products,query-game-rules}.ts`、`tests/rules/*.test.ts` | `npx vitest run tests/rules/` 全绿，覆盖：5 种预算边界（含 `ZOL-2164760` 跨区间、`ZOL-2121879` 条件价）、6 维适配与 `ZOL-1295682` Win10 `UNKNOWN`、`cpu_mark` 排序与 `g3d_mark` 不兜底、C1–C4 全部拦截分支 |
| **M3：Agent Harness 与 L2 模拟测试** | 阶段 4 | `src/lib/{env,openai,trace}.ts`、`src/agent/*.ts`、`tests/agent/*.test.ts` | `npx vitest run tests/agent/` 全绿（注入 Mock `LlmClient`），逐条通过 `03 Harness` 7.2 的 `H01–H12` 全部机制验证（3 轮拦截、模式 2 锁需求、待确认拦 `R01`、瞬时重试 1 次、失败保旧批 vs 改条件不恢复、并发锁与迟到响应丢弃） |
| **M4：API Route 与桌面端侧边浮窗 UI** | 阶段 2 & 5 | `src/app/api/agent/{turn,reset}/route.ts`、`src/app/{layout,page}.tsx`、`src/components/*.tsx` | `npm run dev` 启动本地服务；联调 `POST /api/agent/turn` 与 `reset`；验证收起/展开 `920px`、首页空态隐藏摘要与页底提示、3 卡并排与 2–3 款对比表无横向滚动、`R02` 无重试与 `R04` 最多 1 次重试 |
| **M5：真实模型联调、L3 E2E 与评测准备** | 阶段 5 & 6 | `tests/e2e/*.spec.ts`、同步更新 `README.md` 与 `evidence/development-log.md`、归档脱敏 Trace 与截图 | 配置本地 `.env.local`（`OPENAI_MODEL=gpt-6.2-sol`）跑通 `02 PRD` `S01–S07` 及 `05c_Eval_Cases_100_V1.0.xlsx` 核心与全量用例（`05_Evaluation.md` 红线 `B01–B05` 0 命中）；运行 `npx playwright test`；按 `05_Evaluation.md` 第 6 章归档实测结果 |

### 6.4 L1 / L2 / L3 黄金测试用例矩阵（基于真实 28 SKU 数据，对齐 `05_Evaluation.md` / `05b_Dev_Verification.md` / `05c_Eval_Cases_100_V1.0.xlsx`）

以下真值用例均由 `data/` 真实目录核验得出，直接作为 `tests/` 必写基线，并与 `docs/05b_Dev_Verification.md`（`U01–U12`、`H01–H12`、`E18–E20/E22`）、`docs/05c_Eval_Cases_100_V1.0.xlsx`（`C001–C100`，含 30 条 `[核心·Exx]`）及 `docs/05_Evaluation.md` 红线 `B01–B05` 一一对应：

#### 1. L1 确定性规则单测（`tests/rules/`，无 LLM 依赖，覆盖 `05b_Dev_Verification.md` `U01–U12`）

| 编号 | 对应评测 | 输入条件（加载真实 `products.json` + `game-rules.json`） | 必须断言的精确结果 |
| --- | --- | --- | --- |
| **T-L1-01** | `U05/U09` | `hard_max: 10000` + `min_ram_gb: 16` + `GAME-01 min` | 合格共 **8** 款；第 1 批精确为 `['ZOL-2137392', 'ZOL-2137416', 'ZOL-2139966']`（同 `cpu_mark=49385` 按 `price_max` 7299<8999<9399）；第 2 批为 `['ZOL-2139965', 'ZOL-2128706', 'ZOL-2128664']`；第 3 批为 `['ZOL-2130961', 'ZOL-2066357']`（`hasMore: false`） |
| **T-L1-02** | `U09` | `g3d_mark` 不参与兜底排序验证 | 在 T-L1-01 中，`ZOL-2128706`（`cpu_mark=43520`, RTX 5060 `g3d=16796`, `¥8,556`）**必须排在** `ZOL-2128664`（`cpu_mark=43520`, RTX 5070 `g3d=19167`, `¥9,999`）之前 |
| **T-L1-03** | `U01/U02` | `ZOL-2164760`（区间价 `11899–12499`）遇 `hard_max: 12000` / `12499` / `11898` / `target: 12000` | 依次判 `UNKNOWN` / `PASS` / `FAIL` / `PASS(budget_band='crossing_target')` |
| **T-L1-04** | `U03` | `ZOL-2121879`（条件价备注）进入 `view-model.ts` | `price_condition_note` 精确包含 `"北京 星辰灰6099，极光绿/月光白6299"` |
| **T-L1-05** | `U07/E10` | `hard_max: 5000` + `GAME-02 min`（无畏契约最低档） | `qualifiedSkuIds.length === 0`，`unknownCandidateSkuIds === ['ZOL-1295682']`（Win10 未标 64 位），`zeroCandidateCategory === 'insufficient_evidence'`（**严禁判 `no_match`**） |
| **T-L1-06** | `U05/E11` | `hard_max: 4000` + `GAME-04 min`（黑神话最低档） | `qualifiedSkuIds.length === 0`，`unknownCandidateSkuIds.length === 0`，`zeroCandidateCategory === 'no_match'` |
| **T-L1-07** | `U02/E12` | `target: 5500`（无 `hard_max`）+ `GAME-04 min` | `qualifiedSkuIds.length === 13`，`autoPendingConfirmations` 含 `type === 'over_target_budget'` 且 `metadata.min_qualified_price_cny === 5788` |
| **T-L1-08** | `U04/U10` | 软偏好 `lighter_weight` + `hard_max: 10000` + `GAME-01 min` | `ZOL-2130961`（原表 `weight_kg = 1.2`）排第 1；`ZOL-1992889`（`weight_kg === null`）在硬条件 `max_weight_kg: 2.0` 下判 `UNKNOWN` |
| **T-L1-09** | `U04/U08` | `formatStorage(1000)` / `formatStorage(512)` / `formatDisplayName` / 游戏口径 | 分别返回 `'1TB'` / `'512GB'`；`ZOL-2137416` 返回不重复品牌前缀全称；原神支持档显存 `PASS`、黑神话显存下限 `6GB`、SSE/DX11/SSD 备注不触发 `UNKNOWN` |
| **T-L1-10** | `U11/U12` | `publish-gate.ts` C1–C4 拦截单测 | 分别构造：未确认 `over_target_budget` 放行 `R01`（C1 拦）、漏填 SKU 文案（C2 拦）、单卡文案偷写“性能分”（C3 拦）、输出含 `PASS`/`R01`/`ZOL-2137392`/`保证60帧`/`cpu_mark`/双问号捆绑提问（C4 拦），均须返回 `passed: false` 与精确 `code` |

#### 2. L2 Harness 机制模拟测（`tests/agent/`，注入 Mock `LlmClient`，零外网调用）

必须逐条覆盖 `03_Agent_Harness.md` 7.2 的 **`H01–H12`** 及 `05b_Dev_Verification.md` 中 L2 用例（`E18/E19/E20/E22` 及 `H01–H12` 机制断言）：
- `H01`：`reset` 0 次 LLM 调用；`load_more` 与 `compare` 跳过模式 1 与工具查数直接进模式 3；`load_more` 批完 0 次调用；`retry` 跳过模式 1 复用失败快照且限 1 次。
- `H02`：自然语言“重新开始 / 查看更多 / 结束”快捷分流；同义改写（“一万以内”→“最高 10000 元”）不递增 `requirement_revision`、不清空当前批。
- `H03`：信息充分直接并发调 `query_products + query_game_rules` 出推荐；缺必玩游戏精准提 1 问返回 `R03`。
- `H04`：第 1 问和第 3 问发出后，等待中反问范围或规则均保持 `R03` 和原计数；含糊或无关答复走常规计数，到限则转 `R02`。已停问后再问范围不恢复 `R03`；主动补齐条件可继续，计数保持 `3`。
- `H05`：查不到货时，模式 2 无法篡改锁定的预算或档位。
- `H06`：存在 `over_target_budget` / `experience_scope` / `unsupported_tier` 待确认项时，即使有 13 款 `PASS`，C1 仍禁止放行 `R01`。
- `H07`：放宽硬条件重新纳入之前 `FAIL` 的 SKU；只改软偏好复用硬条件与资格结论、清空旧批与旧对比并重排。
- `H08`：自然语言对比当前批 1 款时降级单款分析、跨批拒绝不替代；追问“第二款能玩黑神话吗”仅写入 `adhoc_game_checks`，不改 `requirements`、不清空 `current_batch`。
- `H09`：硬条件 `FAIL` 跳过游戏适配；`UNKNOWN` 不进正式推荐且不重复查询；备注项（DX11/SSE/SSD）不触发 `UNKNOWN`。
- `H10`：Mock LLM 第 1 次抛 503 触发静默重试 1 次成功；连续失败报 `R04`（`can_retry: true`），批内换批/对比失败保留旧批且不推进 `shown_sku_ids`。
- `H11`：明确的纯非游戏选购返回 `R02 / out_of_scope`，工具查询与新增澄清次数均为零；用途未明时按缺口澄清，用户改按支持游戏选购时恢复核验。范围外游戏/档位与纯无关问题保留当前条件与批次、不调无关工具。
- `H12`：C4 拦截触发打回重写（≤ 2 次）及超限转 `R04`；60s 超时中止；并发重入返回 `409 SESSION_BUSY`；`reset` 中止在途请求并递增 `session_epoch`。

#### 3. L3 桌面端 E2E 闭环（`tests/e2e/`，Playwright `viewport: { width: 1280, height: 800 }`）

- **形态与无横向滚动断言**：初始仅见 `widget-launcher` → 点击展开 `widget-panel`（`width === 920`）→ 首页隐藏 `condition-summary`、`widget-reset-btn`、`price-disclaimer` → 点击 `example-prompt-0` 仅填入 `chat-input` 不自动发送 → 展示 3 张商品卡后断言 `panel.scrollWidth <= panel.clientWidth` → 勾选 2 款及 3 款点击 `compare-submit-btn` 展示 `comparison-table` 后再次断言 `table.scrollWidth <= table.clientWidth`（0 横向滚动）。
- **状态隔离与清空断言**：换批（`load-more-btn`）或改条件后旧批次与旧对比表立即清除（无旧卡片/旧对比表残留）；`R02` 卡片不存在 `error-retry-btn`；`R04` 卡片存在 `error-retry-btn` 且点击失败后消失；刷新页面（`page.reload()`）回到空白首页；真实模型跑通 `05c_Eval_Cases_100_V1.0.xlsx` 核心及全量用例且 `05_Evaluation.md` 红线 `B01–B05` 零命中。

---

## 七、已确认交互口径与实现前注意项

### 7.1 PM 已拍板交互口径（2026-11-30 确认）

1. **非流式完整响应**：处理中显示“处理中…”状态标，过完 C1–C4 发布检查后再整包展示完整卡片/对比表。
2. **宿主页与首页示例**：`src/app/page.tsx` 使用极简静态“V1.0 Demo 模拟电商笔记本频道页”承载右侧停靠浮窗；首页默认 2 句可点击示例问法按第 5.2 节落地。
3. **展示格式与范围裁剪**：
   - 存储展示：`1000GB` 展示为 `1TB`（`< 1000GB` 按 `<N>GB`，底层计算仍用 `GB` 数值）；
   - 长机型名：数据层保留完整原值，UI 卡片标题与对比表表头限 2 行折断末尾后缀加省略号（`line-clamp-2` + 悬浮 `title`）；
   - 不做历史对话查看：V1.0 不支持历史会话/历史对话查阅，换批或改条件后直接清空旧推荐批次与旧对比表，不做旧卡片/旧对比表只读回看态。
4. **处理中允许“重新开始”**：点击顶部“重新开始”直接中止在途请求、递增 `session_epoch` 丢弃迟到响应并回到空白首页。

### 7.2 实现阶段待核验项

1. **`gpt-6.2-sol` 实际端点协议**：本文默认 `chat.completions.create`（`OPENAI_API_PROTOCOL=chat_completions`）并在 `src/lib/openai.ts` 预留 `responses` 适配分支；进入 M5 真实模型联调拿到真实 Key 后第一时间核验目标端点对 `strict: true` Structured Outputs 与 `parallel_tool_calls` 的兼容表现。
2. **上游文档状态保持**：`docs/05_Evaluation.md` 与 `docs/05b_Dev_Verification.md`（V1.0 初稿待评审）的 Trace 必记字段、验收红线 `B01–B05` 与 `U01–U12` / `05c_Eval_Cases_100_V1.0.xlsx`（`C001–C100`）已与本文对齐，但不修改其“初稿待评审”状态；单任务费用上限待首次全量实测后锁定。

---

## 八、Codex 自主开发执行规范（给编码代理的直接指令）

当使用 Codex（或其他编码 Agent）基于本仓库独立实现 V1.0 产品时，必须严格遵守以下执行约束：

### 8.1 必读顺序（先读再写代码）
1. `AGENTS.md`（协作红线与工程纪律）
2. `docs/07_Spec.md`（本文：唯一工程落地蓝图）
3. `docs/03_Agent_Harness.md` 第 5 章（原封不动复制 System Prompt 到 `src/agent/prompts.ts`）
4. `scripts/audit_v1_data.py`（复用全部 Excel/CSV/基准分清洗逻辑编写 `scripts/build_v1_runtime_data.py`）
5. 编写测试与验收时对照 `docs/05b_Dev_Verification.md`（`U01–U12`、`H01–H12`、Trace 必记字段）、`docs/05_Evaluation.md`（`B01–B05` 与验收门槛）及 `docs/05c_Eval_Cases_100_V1.0.xlsx`（`C001–C100`）；遇业务边界疑问再查 `docs/02_PRD.md` 与 `docs/04_Data_Tools.md`

### 8.2 严禁触碰的 8 条红线
1. **严禁修改 `data/` 下 5 份原始静态文件**（含 `ZOL-2130961` 的 `1.2kg`/`165Hz` 原样照读）。
2. **严禁把任何硬条件、6 维适配、排序或发布检查逻辑交给 Prompt 替代**——必须全部实现在 `src/rules/` 纯函数中。
3. **严禁使用流式 SSE 跳过 C1–C4 发布检查**，严禁把模型文案里可能包含的 `PASS/FAIL/UNKNOWN`、`R01–R04`、`ZOL-*` 或 `cpu_matched_name` 渲染到前端。
4. **严禁在 `src/agent/schemas.ts` 的 Strict JSON Schema 中使用 `.optional()`**（OpenAI Strict Mode 必须使用 `.nullable()`）。
5. **严禁把 `OPENAI_API_KEY` 暴露到客户端或提交 `.env.local`**，严禁在前端使用 `localStorage` / `sessionStorage` / Cookie 持久化会话。
6. **严禁增加 PRD 未要求的功能**（不做历史对话查看、不做旧卡片只读回看态、不做数据库/登录/下单、不做联网搜索）。
7. **严禁擅自修改 `docs/01`–`05` 的“待评审/草案”状态**，也不要虚构任何未实际运行的测试通过结果。
8. **严禁引入 LangChain/LangGraph 等未在 1.1 列出的重型框架**。

### 8.3 分里程碑自检门禁（按顺序完成，每步跑通命令再进下一步）
- **M1 完成门槛**：`npm run etl` 退出码 0 → `npm run audit:data` 退出码 0 → `npm run typecheck` 退出码 0。
- **M2 完成门槛**：`npm run test:rules` 全部通过（覆盖 `T-L1-01 ~ T-L1-10` 与 `05b_Dev_Verification.md` `U01–U12`）→ `npm run typecheck` 退出码 0。
- **M3 完成门槛**：`npm run test:agent` 全部通过（覆盖 `H01 ~ H12`）→ `npm run typecheck` 退出码 0。
- **M4 完成门槛**：`npm run build` 成功（零客户端误导入 `server-only` 报错）→ 本地启动 `npm run dev` 验证 UI 渲染与交互。
- **M5 完成门槛**：配置本地 `.env.local` 后跑通 `npm run test:e2e`（或先用 Mock API 跑通全部 UI/布局 E2E，再以真实 `OPENAI_API_KEY` 跑通 4 款游戏与 `05c_Eval_Cases_100_V1.0.xlsx` 核心及全量用例），同步更新 `README.md` 与 `evidence/development-log.md`（仅记录真实执行的命令与输出）。


