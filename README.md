# 笔记本电脑 AI 导购 Agent

面向消费电子电商购买前选购决策，帮助用户通过自然语言表达需求，在已接入的商品目录与用途适配依据范围内，获得可信候选并理解不同方案的取舍。

> V1.0 MVP 已实现本地目录导购、三模式 Agent、桌面侧边浮窗与自动化测试，已于 `2026-12-08` 通过 OpenAI `gpt-6.2-sol`（`low`）全量 160 次真实模型验收（基础 `99/100`、核心 `30/30 × 3`、五条红线全 `0`）及 PM 人工文案评审（`12/12`），核心文档已验收定稿。

## 产品目标与核心能力

优先服务于知道自身用途和大致预算、但缺乏硬件知识且尚未确定型号的消费者。V1.0 提供以下能力。

| 能力 | 用户价值 |
| --- | --- |
| 动态需求澄清 | 识别影响选购判断的信息缺口，在必要时提问，减少重复或无效澄清 |
| 基于证据的推荐 | 结合具体商品事实和用途适配依据，说明推荐理由、使用限制与未知信息 |
| 连续选购决策 | 支持追问、候选比较和条件调整，重新验证受影响的结论，复用仍有效的信息 |

采用受约束的单 Agent 方案：LLM 根据当前需求与中间结果选择行动；工具获取商品事实与适配依据；确定性规则负责硬条件过滤、可规则化的适配检查和最终输出校验。信息不足时允许说明限制或停止，不强行推荐。

## V1.0 范围

使用预先整理、来源可追溯的笔记本电脑商品目录和用途适配依据。价格、库存等信息应标明来源与更新时间，模拟或非实时数据不得表述为实时信息。

本期不包含实时全网搜索与比价、下单支付、订单管理和售后、跨品类导购、多 Agent 协作、用户长期记忆及复杂个性化推荐。

## 核心文档导览

| 文档 | 核心问题 | 重点 |
| --- | --- | --- |
| [01 Project Brief](docs/01_Project_Brief.md) | Why：为什么做？ | 产品价值、Agent 必要性、MVP 目标（已验收定稿） |
| **[02 PRD](docs/02_PRD.md)** | **What：产品应该做什么？** | **4 款游戏范围、功能规则、侧边浮窗交互与验收标准（已验收定稿）** |
| [03 Agent Harness](docs/03_Agent_Harness.md) | How：Agent 如何实现？ | 交互分流、3 种调用模式、状态管理、发布四道检查与 System Prompt（已验收定稿） |
| [04 Data & Tools](docs/04_Data_Tools.md) | With What：依赖什么？ | 5 份只读源数据、2 份运行时 JSON、2 个只读工具与确定性规则（已验收定稿） |
| [05 Evaluation（PM 用）](docs/05_Evaluation.md) | How Well：产品效果达标吗？ | 结果分母规则、五个评测维度与门槛、五条一票否决红线（B01–B05）、两档跑法与 PM 12 项文案评审（已验收定稿） |
| [05b Dev Verification（研发用）](docs/05b_Dev_Verification.md) | Verify：研发如何自检提测？ | 5 步前置检查、L1 规则单测（U01–U12）、L2 机制测试（H01–H12）、运行日志字段与复测规则（已验收定稿） |
| [05c 100 条评测用例表（Excel）](docs/05c_Eval_Cases_100_V1.0.xlsx) | Cases：具体测哪些用户场景？ | 基于本地 28 款商品与 4 款游戏核验的 100 条结构化产品评测用例（6 个工作表，C001–C100，含 30 条核心用例） |
| **[07 Spec](docs/07_Spec.md)** | **Build：如何直接敲代码？** | **依赖与目录、TS 接口、API 契约、OpenAI Schema、920px 浮窗规格、M1–M5 任务与 Codex 红线（已验收定稿）** |

## 目录导航

| 路径 | 用途 |
| --- | --- |
| [docs/06_Development_Plan.md](docs/06_Development_Plan.md) | 分阶段研发交付与验证安排 |
| [AGENTS.md](AGENTS.md) | 仓库研发协作规范 |
| src/app/ | 页面与 API |
| src/components/ | 聊天、条件、商品卡片等组件 |
| src/agent/ | 产品 Agent 的 Prompt、执行循环、状态与工具注册 |
| src/tools/ | 商品检索、详情读取与证据检索 |
| src/rules/ | 硬条件、用途适配和输出校验 |
| src/lib/ | 数据访问和通用能力 |
| data/ | 商品目录与适配规则 |
| tests/ | 规则测试与 Agent 场景测试 |
| evidence/ | 执行轨迹、研发记录、评测结果与演示证据 |

## 本地安装与启动

使用 Node.js 22.13 或更高版本、npm、Python 3.12。在仓库根目录运行以下命令。两份运行时 JSON 已随仓库提供，修改数据处理逻辑后可通过 ETL 重建。

```bash
npm ci
npm run etl
cp -n .env.example .env.local
```

在 `.env.local` 设置 `MODEL_PROVIDER`，或在服务端环境中设置同名变量。两套密钥可以同时保留。改动后重启服务，新的对话会使用选定模型。

| `MODEL_PROVIDER` | 模型 | 服务端密钥 | 接口 |
| --- | --- | --- | --- |
| `openai`（默认） | `OPENAI_MODEL`，默认 `gpt-6.2-sol`，推理强度为 `low` | `OPENAI_API_KEY` | OpenAI 官方端点或 `OPENAI_BASE_URL` 指定的兼容网关 |
| `ark` | `kimi-k3-1-pro-261024`，推理强度为 `low` | `ARK_API_KEY` | 北京方舟 `https://ark.cn-beijing.volces.com/api/v3`，使用 Responses |

切换到方舟时设置 `MODEL_PROVIDER=ark` 并重启，切回 OpenAI 时设为 `openai`。OpenAI 模式沿用 `OPENAI_API_PROTOCOL`（默认 `chat_completions`，可选 `responses`）。官方 `gpt-6.2-sol` 的行动决策使用 Responses 调用工具。使用自定义 OpenAI 网关时，所有模式均使用所选协议。

```bash
npm run dev
```

在浏览器打开 [本地演示](http://localhost:3000)，进入「机研社」选购首页。可以浏览完整机型目录、按类别筛选并展开参数，也可以点击「开始 AI 选购」或右下角的「AI 游戏本导购」进入同一会话。「按游戏选本」会在输入框为空时填入可编辑的问题，点击发送后才开始咨询。目录配图为机型示意，价格以标注采集日的历史数据为准。首页和离线测试可在无 Key 环境运行。生产方式为 `npm run build` 后执行 `npm start`。在配置了 HTTP(S) 代理的环境中，服务端 OpenAI SDK 自动使用环境代理、已有 CA 信任和 `NO_PROXY` 设置。本机回环地址直接连接。

导购弹窗支持点选游戏，把游戏加入输入框里的草稿。推荐卡先展示参考价、显卡、推荐理由与限制；展开「查看配置」可核对完整型号和详细参数。勾选两至三款后可对比，手机上通过「比较项目」切换维度。

Vercel Preview 的模型调用失败时，可在 Runtime Logs 搜索 `agent_model_call_failed`，用响应中的 `request_id` 对照调用阶段、模型和 `upstream_status`。状态为空表示没有取得上游 HTTP 状态。

应用采用单 Node.js 进程保存会话，页面刷新后开始新会话，空闲会话在 30 分钟后回收。

## 自动化验证

第一次跑浏览器测试时执行 `npx playwright install chromium`。Linux 缺少系统库时可使用 `npx playwright install --with-deps chromium`。已有系统 Chromium 的 Linux 环境可直接使用 `/usr/bin/chromium`，其他位置可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定。

| 范围 | 命令 | 验证内容 |
| --- | --- | --- |
| M1 | `npm run etl && npm run audit:data && npm run typecheck` | 28 款、102 条来源、4 款游戏 8 个档位及类型契约 |
| M2 | `npm run test:rules && npm run typecheck` | T-L1-01–10、U01–U12 与只读查询工具 |
| M3 | `npm run test:agent && npm run typecheck` | H01–H12、故障注入、双协议 SDK 请求、脱敏 Trace 与 HTTP 路由 |
| M4 | `npm run build && npm run test:unit && npm run test:e2e` | Next.js 生产构建、全量单测、1280×800 Chromium 浮窗交互 |
| M5 | `npm run test:e2e:live` | 真实服务端模型、四款游戏及 S01–S07 多轮流程 |

Playwright 自行在本机启动服务，离线和真实模型测试分别使用 3341 和 3342 端口。已有生产构建时使用 `next start`。修改应用代码后重新构建即可验证最新版本。默认浏览器测试使用路由 Mock。

### 真实模型联调

本地完成安装与浏览器准备后，配置所选模型的服务端密钥，执行 `npm run test:e2e:live`。该命令会加载与导购相同的配置，运行 19 个浏览器场景，每个场景执行 3 次。所选模型缺少密钥时全部自动跳过。自定义 OpenAI 端点须支持严格结构化输出与工具调用。

每轮生成 JSONL Trace，测试按请求核对推荐事实、27 个评测字段及脱敏情况。通过关联的轮次归档到 `evidence/traces/eval-*.jsonl`（可设置 `TRACE_DIR`）。普通会话写入已被 Git 忽略的 `local-*.jsonl`，模拟测试轨迹标记 `mock_llm`。默认关闭原始用户文本，费用在未配置单价时记录为 `null`。

100 题评测也读取 `MODEL_PROVIDER`。每个日期批次记录所用服务商和模型；断点续跑时沿用同一配置，切换模型后另开新日期批次。方舟报告展示接口实际返回的 token 用量，费用以服务商账单为准。

[M5 官方模型验收报告](evidence/evaluations/2026-12-01_m5-live.md) · [研发与门禁记录](evidence/development-log.md) · [评估方案与用例](docs/05_Evaluation.md) · [服务端配置模板](.env.example)
