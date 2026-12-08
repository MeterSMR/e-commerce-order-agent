# 04｜Data & Tools：数据口径、工具契约与确定性规则 V1.0

| 字段 | 内容 |
| --- | --- |
| 版本 / 状态 | V1.0 / 已验收定稿（2026-12-08） |
| 对齐文档 | `02_PRD.md`（v1.0）、`03_Agent_Harness.md`（v0.7） |
| 体检脚本 | `scripts/audit_v1_data.py` |

本文约定 4 件事：5 份原始静态文件怎么读、离线 ETL 产出的 2 份运行时 JSON 长什么样、给 Agent 暴露的 2 个只读工具怎么调用、`src/rules/` 的确定性校验与排序怎么算。

---

## 一、5 份原始数据（只读，不联网）

| # | 文件 | 表 / 结构 | 规模 | 日期 | 用途 |
| --- | --- | --- | --- | --- | --- |
| 1 | `data/Laptop_Product_Catalog_V1.0.xlsx` | `Product_SKU`、`Price_Offers`、`Data_Sources` | 28 SKU / 28 报价 / 102 来源 | 2026-11-05 | 配置参数、历史参考报价与来源链接（非实时成交价） |
| 2 | `data/Laptop_Suitability_Rules_V1.0.xlsx` | `用途适配依据`、`官方来源` | 4 款游戏（8 档位） / 9 来源 | 2026-11-09 | 游戏门槛、项目采用口径与官方链接 |
| 3 | `data/cpu-mark-pc114-20261116/cpu-mark.csv` | CSV 单表 | 1,545 条 | 2026-11-16 | 笔记本 CPU `cpu_mark`（商品主查） |
| 4 | `data/PassMark_Desktop_CPU_20261125.xlsx` | `台式机 CPU` | 1,595 条 | 2026-11-25 | 台式机 CPU `cpu_mark`（游戏基准主查、商品兜底） |
| 5 | `data/gpu-mark.csv` | CSV 单表 | 303 条 | PassMark 快照 | GPU `g3d_mark`，严禁把 `desktop_dgpu` 套给笔记本显卡 |

### 关键口径
- **商品表**：`Product_SKU`（第 7 行英文表头，第 8 行起 28 行）以 `sku_id` 唯一标识具体配置；`Price_Offers` 与之 1:1 关联，单价记为 `price_min == price_max`，Excel 日期序列号 `46331` 转 `2026-11-05`。主表空值一律转为 `null`，运行时按 `UNKNOWN` 处理。
  - 区间报价（1 款）：`ZOL-2164760`（11,899–12,499 元）。
  - 条件价备注（1 款）：`ZOL-2121879`（6,299 元，`北京 星辰灰6099，极光绿/月光白6299`）。
- **游戏表**：4 款游戏 8 个档位。项目采用口径：
  - `GAME-01 英雄联盟` 推荐档内存取 `8GB`；
  - `GAME-02 无畏契约` 三档存储统一取 `59.4GB`；
  - `GAME-03 原神` 未指定或说“最低”默认对应“支持配置”；支持档 CPU 锁定 `Intel Core i5-6400`、GPU 取独显分支 `GTX 1050`、显存未单列直接 `PASS`；推荐档 CPU 锁定 `Intel Core i7-7700`、显存 `6GB`；两档存储均 `130GB`；
  - `GAME-04 黑神话：悟空` 最低档显存双分支（6GB/8GB）取下限 `≥ 6GB`，存储 `130GB`。
- **非阻断备注项**：规则表里的 `SSE2/SSE4/SSE4.2/AVX`、`DirectX 11`、“推荐 SSD”目录未采集，只在结果中提示，不触发 `UNKNOWN`。

---

## 二、离线 ETL 规则与数据体检实测结果

构建期用离线脚本把 5 份原始文件洗成 2 份只读 JSON（`data/runtime/products.json`、`data/runtime/game-rules.json`），运行时不解析 Excel、不做模糊型号猜测。以下数据全部来自 `python3 scripts/audit_v1_data.py` 实测。

### 2.1 CPU / GPU 映射规则与实测
- **CPU**：去频率后缀和 `Processor`，替换 `酷睿 -> Core`、`锐龙 -> Ryzen`、`Ryzen R9 -> Ryzen 9`，补齐连字符（如 `i5 10210U -> i5-10210U`）；显式别名仅 1 条：`Apple A18 Pro`（`ZOL-2159315` MacBook Neo）→ `Apple A18 Pro (MacBook Neo)`。商品先查笔记本榜、再查台式机榜；游戏基准先查台式机榜。两榜都查不到则 `cpu_mark = null`（判 `UNKNOWN`）。
  - **实测**：商品 CPU **26 / 28 命中**。未收录的 2 款均为纯核显轻薄本：`ZOL-2173486`（Intel 酷睿5 320）、`ZOL-2173891`（麒麟XE90）。3 款 `AMD Ryzen 9 8940HX`（`ZOL-2137392` / `ZOL-2137416` / `ZOL-2139966`）由台式机榜兜底命中 `49,385` 分。
- **GPU**：纯核显 `is_dgpu = false` 直接判 `FAIL`。独显优先走 `gpu-mark.csv` 的 `catalog_gpu_model` 列，且强制 `reference_type != "desktop_dgpu"`。游戏多分支优先取独显分支较低分；全核显分支取已收录较低分。
  - **实测**：28 款里 14 款独显、14 款纯核显；14 款独显 **14 / 14 命中**，覆盖 6 种型号：

| 独显型号 | `reference_type` | `g3d_mark` | SKU 数 |
| --- | --- | --- | --- |
| `RTX 5080 Laptop GPU` | `laptop_dgpu` | 26,368 | 1 |
| `RTX 5070 Ti Laptop GPU` | `laptop_dgpu` | 22,549 | 2 |
| `RTX 5070 Laptop GPU` | `laptop_dgpu` | 19,167 | 3 |
| `RTX 4060 Laptop GPU` | `laptop_dgpu` | 17,302 | 1 |
| `RTX 5060 Laptop GPU` | `laptop_dgpu` | 16,796 | 6 |
| `AMD Radeon RX 640` | `desktop_or_mobile_dgpu` | 2,275 | 1 |

### 2.2 4 款游戏（8 档位）基准分实测

| 游戏 | 档位 | CPU 基准分（分支） | GPU 基准分（分支） | 显存 | 内存 | 存储 |
| --- | --- | --- | --- | --- | --- | --- |
| `GAME-01` 英雄联盟 | `min` 最低 | **4,929** (`i5-4460`) | **3,900** (`GTX 750 Ti`) | ≥ 1 GB | ≥ 4 GB | ≥ 30 GB |
| `GAME-01` 英雄联盟 | `rec` 推荐 | **12,093** (`i5-10400F`) | **11,612** (`GTX 1660`) | ≥ 3 GB | ≥ 8 GB | ≥ 30 GB |
| `GAME-02` 无畏契约 | `min` 最低 | **1,565** (`i3-540` / `Athlon 200GE`) | **339** (`HD 4000`，`R5 200` 未收录) | ≥ 1 GB | ≥ 4 GB | ≥ 59.4 GB |
| `GAME-02` 无畏契约 | `rec` 推荐 | **3,391** (`i3-4150` / `Ryzen 3 1200`) | **820** (`GT 730` / `R7 240`) | ≥ 2 GB | ≥ 8 GB | ≥ 59.4 GB |
| `GAME-02` 无畏契约 | `high` 高等 | **9,462** (`i5-9400F` / `Ryzen 5 2600X`) | **4,478** (`1050 Ti` / `R7 370` / `A310`) | ≥ 4 GB | ≥ 16 GB | ≥ 59.4 GB |
| `GAME-03` 原神 | `support` 支持 | **5,183** (`i5-6400` 口径) | **5,056** (`GTX 1050`) | 无要求 | ≥ 8 GB | ≥ 130 GB |
| `GAME-03` 原神 | `rec` 推荐 | **8,634** (`i7-7700` 口径) | **10,009** (`GTX 1060`) | ≥ 6 GB | ≥ 16 GB | ≥ 130 GB |
| `GAME-04` 黑神话：悟空 | `min` 最低 | **9,236** (`i5-8400` / `Ryzen 5 1600`) | **8,780** (`GTX 1060` / `RX 580`) | ≥ 6 GB | ≥ 16 GB | ≥ 130 GB |

### 2.3 空值与底线验证
- **主表空值（5 处）**：`ZOL-1992889.weight_kg`、`ZOL-2130961.battery_wh`、`ZOL-2066357.battery_wh`、`ZOL-2173891.vram_raw`、`ZOL-2137392.launch_date_raw`。
- **6 维适配实测**：
  - 4 款游戏全部 8 个档位，每档均有 **13 款全 6 维 `PASS` 的独显游戏本**（价格 5,788–25,999 元），满足 `02 PRD` 6.1 底线。
  - 唯一落入 `UNKNOWN` 的情况：`ZOL-1295682`（ThinkPad E14，RX 640）在《无畏契约》最低/推荐档其余 5 维通过，但 `os` 只写了 `预装Windows 10` 未注明 64 位，判 `UNKNOWN`。

---

## 三、2 份运行时 JSON 契约

5 份源文件的快照日期和版本直接写在顶层 `meta` 里，不另建 manifest 文件。

### 3.1 `data/runtime/products.json`

```json
{
  "meta": {
    "schema_version": "1.0",
    "catalog_version": "V1.0",
    "price_captured_at": "2026-11-05",
    "generated_at": "2026-11-29T00:00:00Z",
    "source_snapshots": {
      "catalog_xlsx": "Laptop_Product_Catalog_V1.0.xlsx (2026-11-05)",
      "laptop_cpu_csv": "cpu-mark-pc114-20261116/cpu-mark.csv (2026-11-16)",
      "desktop_cpu_xlsx": "PassMark_Desktop_CPU_20261125.xlsx (2026-11-25)",
      "gpu_csv": "gpu-mark.csv"
    },
    "total_skus": 28
  },
  "items": [
    {
      "sku_id": "ZOL-2164760",
      "catalog_order": 2,
      "brand": "惠普",
      "model_name": "惠普HyperX 暗影精灵 Pro 16酷睿版 Ultra7 270HX Plus/16GB/1TB/RTX5060",
      "catalog_type": "游戏本",
      "price": {
        "offer_id": "Q-2164760-20261105",
        "price_min_cny": 11899,
        "price_max_cny": 12499,
        "price_type": "ZOL参考报价",
        "captured_at": "2026-11-05",
        "price_conditions": null
      },
      "specs": {
        "os_raw": "Windows 11 家庭版",
        "os_family": "windows_11",
        "os_64bit": true,
        "cpu_model": "Intel 酷睿 Ultra 7 270HX Plus",
        "gpu_model": "NVIDIA GeForce RTX 5060 Laptop GPU",
        "gpu_type_raw": "性能级独立显卡",
        "is_dgpu": true,
        "vram_gb": 8,
        "vram_raw": "8GB",
        "ram_gb": 16,
        "storage_gb": 1000,
        "screen_size_in": 16.0,
        "screen_resolution": "2560x1600",
        "refresh_hz": 240,
        "weight_kg": 2.48,
        "battery_wh": 83.0
      },
      "benchmarks": {
        "cpu_mark": 49848,
        "cpu_match_status": "matched",
        "cpu_benchmark_source": "pc114_laptop_20261116",
        "cpu_matched_name": "Intel Core Ultra 7 270HX Plus",
        "g3d_mark": 16796,
        "gpu_match_status": "matched",
        "gpu_reference_type": "laptop_dgpu",
        "gpu_matched_name": "GeForce RTX 5060 Laptop GPU"
      },
      "sources": [
        {
          "source_id": "S-2164760-P",
          "source_type": "ZOL参数页",
          "publisher": "中关村在线 ZOL",
          "source_url": "https://detail.zol.com.cn/2165/2164760/param.shtml",
          "captured_at": "2026-11-05"
        }
      ]
    }
  ]
}
```

约束：
- `catalog_order`：1–28，同分同价兜底排序用。
- `os_64bit`：Win11 记 `true`；Win10 含“64”记 `true`，否则 `null`；非 Windows 记 `false`。
- `cpu_match_status` 枚举 `matched | unmatched | ambiguous`；`gpu_match_status` 枚举 `matched | integrated_only | unmatched | ambiguous`；非 `matched` 时对应分数必须为 `null`。
- `cpu_matched_name` / `gpu_matched_name` 仅留后台日志和溯源，**不能输出到前端**。

### 3.2 `data/runtime/game-rules.json`

```json
{
  "meta": {
    "schema_version": "1.0",
    "rules_version": "V1.0",
    "confirmed_at": "2026-11-09",
    "generated_at": "2026-11-29T00:00:00Z",
    "supported_game_count": 4,
    "supported_tier_count": 8
  },
  "games": [
    {
      "game_id": "GAME-03",
      "game_name": "原神",
      "aliases": ["原神", "Genshin", "Genshin Impact"],
      "platform": "米哈游国服 PC",
      "default_tier_id": "support",
      "default_tier_note": "未指定或说“最低配置”时对应“支持配置（7.0公告）”",
      "tiers": [
        {
          "tier_id": "support",
          "tier_name": "支持配置（7.0公告）",
          "requirements": {
            "os_min": "win10_64",
            "cpu_mark_min": 5183,
            "cpu_branches": [
              { "raw_model": "Intel Core i5-6400", "cpu_mark": 5183, "source": "passmark_desktop_20261125", "is_project_proxy": true }
            ],
            "require_dgpu": true,
            "g3d_mark_min": 5056,
            "gpu_branches": [
              { "raw_model": "NVIDIA GeForce GTX 1050", "g3d_mark": 5056, "reference_type": "desktop_dgpu", "selected": true }
            ],
            "vram_gb_min": null,
            "ram_gb_min": 8,
            "storage_gb_min": 130
          },
          "project_adopted_notes": [
            "CPU 按项目口径锁定 Intel Core i5-6400（5,183）",
            "GPU 取独显分支 GTX 1050（5,056）",
            "显存未单列，直接通过；存储按 130GB"
          ],
          "advisory_notes": [
            "官方列出 DirectX 11 与推荐 SSD，目录未采集，仅作提示不阻断推荐",
            "配置达标不等于实际画质与帧率保证"
          ],
          "sources": [
            {
              "source_id": "CN-GEN",
              "page_title": "关于《原神》7.0版本设备性能要求的预告",
              "url": "https://www.miyoushe.com/ys/article/76553089",
              "verified_at": "2026-11-06"
            }
          ]
        }
      ]
    }
  ]
}
```

---

## 四、2 个只读查询工具契约（`src/tools/`）

对齐 `03 Agent Harness` 2.1，只暴露 2 个只读工具，支持同轮并发。校验和排序由程序跑，不给模型调。

### 统一返回格式

```typescript
type ToolErrorType = "INVALID_PARAMS" | "DATA_READ_FAILED" | "TIMEOUT";

interface ToolEnvelope<T> {
  status: "ok" | "error";
  data: T | null;
  error: { error_type: ToolErrorType; message: string; retryable: boolean } | null;
  meta: { requirement_revision: number; data_version: string; read_at: string };
}
```

- `status: "error"`（读盘失败、超时）→ 走 `R04`，不能说成无匹配。
- `status: "ok"` 且 `items: []` → 正常空结果。
- `status: "ok"` 且某字段为 `null` → 正常缺失，交规则引擎判 `UNKNOWN`，不重试不报错。

### 工具 1：`query_products`
- **入参**：
  - `requirement_revision: number`（必填）
  - `mode: "catalog_all" | "by_sku_ids"`（必填）
  - `sku_ids?: string[]`（`by_sku_ids` 时必填，用于单款追问、比较或复核）
  - `include_sources?: boolean`（默认 `true`）
- **出参 `data`**：`items: ProductItem[]`、`not_found_sku_ids: string[]`、`total_catalog_count: 28`。
- **规则**：主流程必须传 `catalog_all` 读全量 28 款，不能按展示上限 3 款提前截断；条件未变且已读过时由 Harness 拦截重复调用。

### 工具 2：`query_game_rules`
- **入参**：
  - `requirement_revision: number`（必填）
  - `queries: Array<{ game_id: string; tier_id?: string }>`（至少 1 项，`game_id` 可传 `GAME-01`~`GAME-04` 或游戏名；不传 `tier_id` 时返回默认档位及全部已收录档位）
- **出参 `data`**：
  - `matched: GameRuleTier[]`
  - `unsupported_games: string[]`（附带 4 款支持游戏清单）
  - `unsupported_tiers: Array<{ game_id: string; requested_tier: string; available_tiers: string[] }>`（只报缺失，**工具层绝不自动降档**）

---

## 五、确定性规则（`src/rules/`）

固定执行顺序：**硬条件校验 → 仅对硬条件 `PASS` 的机型跑 6 维游戏适配 → 资格汇总 → 排序分批 → 发布四道检查**。

### 5.1 硬条件校验（FR-03）

价格 `[p_min, p_max]` 缺失、非正数或 `p_min > p_max` 一律判 `UNKNOWN`（不按 0 算）：

| 预算类型 | `PASS` | `FAIL` | `UNKNOWN` / 待确认 |
| --- | --- | --- | --- |
| 硬上限 `max` | `p_max <= max` | `p_min > max` | `p_min <= max < p_max` → `UNKNOWN` |
| 硬下限 `min` | `p_min >= min` | `p_max < min` | `p_min < min <= p_max` → `UNKNOWN` |
| 目标预算 `target` | 不否决，优先 `p_max <= target` | — | 全量合格款均超 `target` 时标待确认 `over_target_budget` |
| 期望区间 `[low, high]` | 优先 `p_max <= high`（低于 `low` 不排除） | — | 无 `p_max <= high` 合格款时标 `over_target_budget` |
| 目标 + 硬上限 `(target, hard_max)` | 按 `hard_max` 判三态；排序优先 `<= target` | `p_min > hard_max` | 跨 `hard_max` 判 `UNKNOWN`；`(target, hard_max]` 可推但须说明价差 |

明确硬件/设备限制（仅校验用户明确提出的项；字段为 `null` 判 `UNKNOWN`）：
- `ram_gb >= min`、`storage_gb >= min`（`1TB` 统一按 `1000GB` 与商品表对齐）、`weight_kg <= max`、`refresh_hz >= min`、`screen_size_in`、`os_family`。
- **汇总**：有 `FAIL` → `FAIL`（直接排除，不跑游戏适配）；无 `FAIL` 有 `UNKNOWN` → `UNKNOWN`（不进推荐）；全 `PASS` → `PASS`。

### 5.2 6 维游戏适配（FR-04）

| 维度 | `PASS` | `FAIL` | `UNKNOWN` |
| --- | --- | --- | --- |
| 操作系统 | `os_family` 为 Win10/Win11 且 `os_64bit === true` | macOS / HarmonyOS | `os_64bit === null`（如 `ZOL-1295682`） |
| CPU | `sku.cpu_mark >= tier.cpu_mark_min` | `<` | 任一侧为 `null` |
| GPU | `is_dgpu === true` 且 `g3d_mark >= tier.g3d_mark_min` | 纯核显，或 `<` | 独显但任一侧为 `null` |
| 显存 | `tier.vram_gb_min === null`，或 `vram_gb >= min` | `<`（或无独显） | 独显但 `vram_gb === null` |
| 内存 | `ram_gb >= min` | `<` | `ram_gb === null` |
| 存储 | `storage_gb >= min` | `<` | `storage_gb === null` |

- 单游戏：有 `FAIL` → `FAIL`；无 `FAIL` 有 `UNKNOWN` → `UNKNOWN`；全 `PASS` → `PASS`。
- 多游戏：所有必要游戏全 `PASS` 才合格；非必要附加游戏不否决资格，但三态结论透传展示。

### 5.3 排序与分批（FR-05）
仅排 `硬条件 PASS && 必要游戏全 PASS` 的机型：
1. 目标预算内（`p_max <= target`）优先于跨目标/超目标但在硬上限内的机型；
2. 按用户明确软偏好排（轻薄按 `weight_kg` 升序且 `null` 垫底；便宜按 `price_max` 升序；高刷按 `refresh_hz` 降序）；
3. 同档兜底：该组均有 `cpu_mark` 时按 `cpu_mark` **降序**（**`g3d_mark` 不参与兜底排序**）→ `price_max` **升序** → `catalog_order` **升序**；
4. 每批最多 3 款，展示成功才记入 `shown_sku_ids`（失败不跳批）。

### 5.4 发布前四道程序检查（对齐 `03 Agent Harness` 4.1）
1. **资格与修订号**：推荐的 `sku_id` 必须属于当前 `requirement_revision` 的合格批次，拦截 `FAIL` / `UNKNOWN` / 失效机型。
2. **待确认门禁**：存在未解待确认项（超目标预算、体验口径、未收录档位、条件冲突）时，禁止放行 `R01`。
3. **事实程序直填**：型号、价格区间与条件备注、核心配置、对比表“性能分 X”与表底免责提示由程序直接从 JSON 填入，模型只写“亮点/限制”或“主要不足/选择建议”。
4. **数量与技术安全拦截**：校验推荐 1–3 款、对比 2–3 款、澄清问句非空；拦截内部状态与编号（`PASS`/`FAIL`/`UNKNOWN`、`R01`–`R04`、`H01`–`H12`、`GAME-01`–`04`、`ZOL-*`）、内部字段名、后台榜单映射名、密钥/报错堆栈/思维链词及未授权外链。（单问、单卡禁露性能分、营销词及实时价/帧率承诺 V1.0 不做运行时正则拦截，见 `03 Agent Harness` 4.1。）
