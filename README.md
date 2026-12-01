# 笔记本电脑 AI 导购 Agent

面向消费电子电商购买前选购决策，帮助用户通过自然语言表达需求，在已接入的商品目录与用途适配依据范围内，获得可信候选并理解不同方案的取舍。

> 当前状态：V1.0 核心需求与工程设计文档（`01 Project Brief`、`02 PRD`、`03 Agent Harness`、`04 Data & Tools`、`05 Evaluation`、`07 Spec`）均已完成初稿编写，当前处于待评审/修订状态；`data/` 下 5 份原始只读静态数据已通过 `scripts/audit_v1_data.py` 交叉体检。应用代码、离线 ETL 与自动化测试尚未实现，无应用实测结果。

## 产品目标与核心能力

优先服务于知道自身用途和大致预算、但缺乏硬件知识且尚未确定型号的消费者。V1.0 拟建立三项能力：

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
| [01 Project Brief](docs/01_Project_Brief.md) | Why：为什么做？ | 产品价值、Agent 必要性、MVP 目标（产品定义待评审） |
| **[02 PRD](docs/02_PRD.md)** | **What：产品应该做什么？** | **4 款游戏范围、功能规则、侧边浮窗交互与验收标准（修订评审中）** |
| [03 Agent Harness](docs/03_Agent_Harness.md) | How：Agent 如何实现？ | 交互分流、3 种调用模式、状态管理、发布四道检查与 System Prompt（修订评审中） |
| [04 Data & Tools](docs/04_Data_Tools.md) | With What：依赖什么？ | 5 份只读源数据、2 份运行时 JSON、2 个只读工具与确定性规则（初稿待评审） |
| [05 Evaluation](docs/05_Evaluation.md) | How Well：效果怎么样？ | 三层测试、指标分母、B01–B05 红线、U01–U12 / E01–E22 用例与 Trace 字段（初稿待评审） |
| **[07 Spec](docs/07_Spec.md)** | **Build：如何直接敲代码？** | **依赖与目录、TS 接口、API 契约、OpenAI Schema、920px 浮窗规格、M1–M5 任务与 Codex 红线（初稿待评审）** |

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

以上代码与测试目录目前为占位，具体能力尚待实现。

## 当前工作顺序

1. 阶段 1 文档（`01`–`05` 与 `07 Spec`）初稿均已就位，待最终评审签收。
2. 研发编码按 [docs/07_Spec.md](docs/07_Spec.md) 第 6.3 节 `M1–M5` 里程碑与第 8 章门禁顺序推进，并与 [docs/06_Development_Plan.md](docs/06_Development_Plan.md) 阶段验收对齐。
3. 每个里程碑完成后同步更新本文件能力状态、启动方式与 [evidence/development-log.md](evidence/development-log.md)，真实记录执行命令与测试输出。

技术基线已定为 Next.js（App Router）+ TypeScript + OpenAI 官方服务端 SDK（详见 [docs/07_Spec.md](docs/07_Spec.md)）；具体依赖版本在 M1 实际安装时验证并提交锁文件。目前尚未生成 `package.json` 或应用代码，不能执行 `npm run dev`。

## 配置与安全

未来接入模型时参考 [.env.example](.env.example)，将真实密钥保存在本地 .env.local。不要将密钥放入客户端代码、Git 或演示记录。

## 演示与结果

- Demo 地址：待开发后补充。
- 测试结果：待实际执行后记录，见 [evidence/](evidence/)。
- 研发记录：见 [evidence/development-log.md](evidence/development-log.md) 和 [任务记录模板](evidence/development/TEMPLATE.md)。
