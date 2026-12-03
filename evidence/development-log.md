# 研发与文档变更记录

## 2026-11-04 同步 Project Brief v1.1

- 任务：将用户提供且已写入飞书的 Project Brief 同步至 GitHub。
- 变更：更新 docs/01_Project_Brief.md，保留完整原文、标题层级、表格、列表及待评审状态。
- 来源：https://my.feishu.cn/wiki/XmuuwPEuXicpBLkf3WTcBljGnjD
- 验证：通过 GitHub 插件回读 main 分支文件，与提交正文逐字比较一致。
- 文档提交：930404af1e9f85fdf6ea584e2f5718af9a869085。
- 测试：仅文档更新，未运行应用测试。
- 后续问题：产品定义待评审；评估指标口径、阈值和样本待确定。

## 2026-11-04 对齐项目定位与研发文档

- 任务：依据 Project Brief v1.1 和已确认的产品方向，修正仓库文档的一致性问题。
- 变更：更新 README 和研发协作规范，统一条件变化后的失效与复用原则；调整评测及研发计划；统一研发记录命名并保留历史内容。
- 评测范围：验证 Agent 自身的任务完成质量、推荐可靠性、决策质量、解释可理解性和执行效率，移除固定工作流对照实验要求。
- 验证：检查全部 Markdown 文档中的旧命名与对照实验要求、相对链接和跨文档状态；确认 Project Brief、PRD 与数据工具草案内容未改，原有记录正文完整保留。
- 测试：仅文档更新，未运行应用测试；仓库仍无可执行应用或测试环境。
- 后续事项：完成 PRD 后逐步完善关联设计、评测口径与验收阈值；Project Brief 的待评审状态保持不变。

## 2026-11-29 全量数据体检、清理 Field_Evidence 与重写 04 Data & Tools

- 任务：对 `data/` 下 5 份原始静态数据执行全量交叉体检，按确认口径删除商品表冗余 `Field_Evidence` 工作表，并基于实测结果重写 `docs/04_Data_Tools.md`。
- 变更：
  - 修改 `data/Laptop_Product_Catalog_V1.0.xlsx`：移除 `Field_Evidence` 工作表，保留 `Product_SKU`、`Price_Offers`、`Data_Sources`。
  - 新增 `scripts/audit_v1_data.py`（Python 3 标准库，零外部依赖），核验 28 款 SKU、28 条报价、102 条来源、4 款游戏 8 个档位及 3 份 CPU/GPU 榜单。
  - 重写 `docs/04_Data_Tools.md`（v1.0，初稿待评审），明确 5 份原始数据口径、2 份运行时 JSON（`products.json` / `game-rules.json`）Schema、2 个只读工具（`query_products` / `query_game_rules`）及 `src/rules/` 确定性规则。
  - 同步更新 `data/README.md`。
- 实际体检结果（`python3 scripts/audit_v1_data.py`，退出码 0）：
  - 商品与报价 28/28 匹配，采集日期均为 `2026-11-05`；1 款区间报价（`ZOL-2164760`），1 款条件价备注（`ZOL-2121879`），来源引用无缺失，主表空值 5 处。
  - CPU 映射 26/28 命中（2 款纯核显轻薄本未收录：`ZOL-2173486`、`ZOL-2173891`；3 款 `R9 8940HX` 由台式机榜兜底命中 49,385 分）。
  - GPU 映射：14 款独显 14/14 命中且未混用桌面卡；14 款纯核显直接 `FAIL`。
  - 6 维适配：4 款游戏全部 8 个档位各有 13 款全 6 维 `PASS` 合格独显本，满足 `02 PRD` 6.1 底线；`ZOL-1295682` 在《无畏契约》最低/推荐档因 Win10 未注明 64 位判 `UNKNOWN`。
- 测试：已执行 `python3 scripts/audit_v1_data.py`；尚未进入代码实现阶段，无应用或单元测试。
- 剩余限制：`docs/04_Data_Tools.md` 待评审；`ZOL-2130961` 重量（1.2kg）与刷新率（165Hz）存疑待确认；离线 ETL、`src/tools/`、`src/rules/` 及 `docs/05_Evaluation.md` 待后续推进。

## 2026-11-30 完成 05 Evaluation（V1.0 评估与验收方案）初稿

- 任务：基于 `AGENTS.md`、`docs/02_PRD.md`（v1.0）、`docs/03_Agent_Harness.md`（v0.7）、`docs/04_Data_Tools.md`（V1.0）及 `scripts/audit_v1_data.py` 实测数据边界，重写 `docs/05_Evaluation.md`，替换原 57 行草案。
- 变更：
  - 重写 `docs/05_Evaluation.md`（v1.0，状态标为“初稿待评审”），明确 3 层测试分工（`tests/rules/`、`tests/agent/`、`tests/e2e/`）与 `evidence/evaluations/` 分层归档口径，坚持不做固定工作流对照实验。
  - 钉死 5 大维度指标公式、分母规则（`R01` 与 `R02` 分算、`R04` 单独计执行故障率、`UNKNOWN` 归业务结论 `R02` 不归 `R04`）、V1.0 建议阈值及 `02 PRD` 6.2 阻断项（B01–B05）一票否决规则。
  - 基于本地真实 28 款 SKU 与 4 款游戏 8 档位数据，编写 L1 规则边界矩阵（`U01–U12`）与 L2/L3 核心场景及机制用例表（`E01–E22`），完整覆盖 `S01–S07`、`H01–H12`、四款游戏真实覆盖底线及区间价 `ZOL-2164760`、条件价 `ZOL-2121879`、Win10 未标 64 位 `ZOL-1295682`、2 款未收录 CPU 轻薄本等边界。
  - 按 PM 确认口径，取消外部真人盲测，改为由产品经理基于 L3 真实输出按客观核查表开展解释可理解性评审（综合通过率 `≥ 80%`，不以 LLM 自评替代）。
  - 明确重复运行次数（L3 每条 3 次）、Trace 最小运行记录字段（对齐 Harness 7.1）与回归流程，第 6 章实测区保留空白模板，未编造任何数据。
- 验证：运行 `python3 scripts/audit_v1_data.py`（退出码 0）二次核对文档引用的全部 `sku_id`、价格、CPU/GPU 分数与游戏适配结论，并与 `02_PRD.md`、`03_Agent_Harness.md`、`04_Data_Tools.md` 完成跨文档术语及编号核对。
- 测试：纯文档更新，尚未进入代码实现阶段，无应用或单元测试执行记录。
- 剩余限制：`docs/05_Evaluation.md` 待评审；部分建议阈值（`R01`/`R02`/`R04`、行动决策合理率、耗时 P50/P95 及单任务成本上限）待 PM 最终拍板锁定；后续按 `docs/06_Development_Plan.md` 推进实现与实测。

## 2026-11-30 编写 V1.0 技术与交互工程规格（docs/07_Spec.md）

- 任务：衔接 `02_PRD.md`（v1.0）、`03_Agent_Harness.md`（v0.7）、`04_Data_Tools.md`（V1.0）、`05_Evaluation.md`（V1.0 初稿）与 `06_Development_Plan.md`，编写面向研发及 Codex 直接落地的工程规格文档 `docs/07_Spec.md`。
- 变更：
  - 新增 `docs/07_Spec.md`（v1.0，状态标为“初稿待评审”），覆盖依赖清单与文件级目录规划、核心 TypeScript 接口（对齐 `products.json` / `game-rules.json` 与工具契约）、6 类交互分流与非流式 API 契约（含 `request_id + requirement_revision + session_epoch` 并发与迟到响应保护）、OpenAI 官方 API（默认 `gpt-6.2-sol`）三种调用模式 Schema 与 `03 Harness` 6.1 工程保护参数、桌面端 `920px` 侧边浮窗 UI/UX 与程序直填规范、对齐 `05_Evaluation.md` 5.2 的 Trace JSONL 脱敏结构及 M1–M5 最小开工任务拆解。
  - 按 PM 确认修订 `docs/07_Spec.md` 交互细节：存储容量 `1000GB` 展示为 `1TB`、较长机型名 UI 限 2 行折断末尾后缀加省略号（`title` 悬浮保留全称）、V1.0 不支持历史对话查看且换批/改条件后直接清空旧批次与旧对比表（不做只读历史回看态）；确认非流式整包响应、Demo 模拟宿主页与首页 2 句示例问法、处理中允许“重新开始”。
  - 面向 Codex 自主编码进一步补全 `docs/07_Spec.md`：增加工程配置与 Vitest `server-only` 避坑契约（1.4）、离线 ETL 表格关联/日期转换/OS 映射/自检断言规格（1.5）、`src/rules/` 确定性函数签名与边界算法（2.5）、`src/agent/harness.ts` 端到端主流程伪代码（3.5）、三种模式 Prompt 包装与 C4 精确正则黑名单（4.5–4.6）、920px 桌面端线框/前端状态机/`data-testid` 契约（5.5）、对齐 `05_Evaluation.md` `U01–U12`/`E01–E22`/`B01–B05` 并经 28 SKU 数据数学核验的 L1–L3 黄金测试用例矩阵（6.4）以及第 8 章 Codex 执行红线与里程碑门禁。
  - 保留 `docs/05_Evaluation.md` 初稿待评审状态与 `data/` 5 份原始静态文件不变（含 `ZOL-2130961` 按原表照读）。
- 验证：核查 `docs/07_Spec.md` 全部 JSON 示例语法、Markdown 代码围栏闭合性、`04_Data_Tools.md` 全部 89 个运行时字段键覆盖及 `05_Evaluation.md` 5.2 全部 Trace 必记字段对齐，并用脚本对黄金测试用例与 `data/` 原始表交叉验证 100% 一致。
- 测试：纯文档规格交付，尚未初始化 `package.json` 或执行应用/单元测试。
- 剩余限制：`docs/07_Spec.md` 初稿待最终评审签收；实际接入 `gpt-6.2-sol` 时需核验目标端点对 `chat.completions` / `responses` 协议及 Strict Structured Outputs 的实测兼容表现；代码实现从 M1（脚手架与离线 ETL）起待启动。



## 2026-12-01　V1.0 MVP 交付与离线验收

应用与测试提交 `df82797`。本次在 Node.js 24.22.3、npm 11.19.1、Python 3.12.14 和 Linux Chromium 上执行。依赖版本已写入 `package-lock.json`，在独立空目录使用缓存运行 `npm ci --offline --no-audit --no-fund` 安装了 208 个包，退出码 0。

- 落地离线 ETL 和两个只读工具、确定性规则与 ViewModel、三模式 Harness、双协议适配、内存会话、JSONL Trace、两个 POST 接口、模拟宿主页和 920px 导购浮窗。
- 依据原表保留 28 款商品的全部 102 条来源。ZOL-2120370、ZOL-1992889 各有 6 条。ZOL-2130961 保留 1.2kg 和 165Hz。复核五份原表及 docs/01–07 与基线一致。
- 增加预算确认、跨修订缓存、终止后的旧操作和迟到响应回归。降预算并新增游戏的查询中断后，再切回已查游戏时重新核验硬条件。最高 6,000 元的回归场景最终只返回 5,788 元机型。
- Trace 测试逐项检查 27 个评测字段、单款六维结果、调用计数、用量与脱敏。协议桩和注入模型的结果均按离线验证记录。

| 实际执行的门禁命令 | 退出码 | 最终结果 |
| --- | --- | --- |
| `npm run etl` | 0 | 两份 JSON 通过退出断言，26/28 CPU 命中，14/14 独显命中，8 档各 13 款通过 |
| `npm run audit:data` | 0 | 4 款游戏均有合格机型，无畏契约最低、推荐档分别识别出 1 款系统位数待核验机型 |
| `npm run typecheck` | 0 | 按 M1、M2、M3 门禁顺序均通过 |
| `npm run test:rules` | 0 | 3 个文件，43/43 通过 |
| `npm run test:agent` | 0 | 5 个文件，64/64 通过，含 26 项 HTTP Route 测试 |
| `npm run build` | 0 | Next.js 15.5.29 完成生产构建，首页静态输出，turn 和 reset 为动态接口 |
| `npm run test:unit` | 0 | 8 个文件，107/107 通过 |
| `npm run test:e2e` | 0 | 1280×800 Chromium，5/5 通过，已验证 920px 展开宽度、三卡/对比表无横向溢出、换批、改条件、异常重试、刷新与在途重开 |
| `npm run test:e2e:live` | 0 | 未配置 Key，19 个场景各重复 3 次，57 项全部跳过，真实模型调用 0 次 |

在独立安装目录运行 `npm run dev`，浏览器探测主页 HTTP 200，展开宽度为 920px，点击示例后成功填入输入框。生产构建另经本地 HTTP 协议桩验证。Chat Completions 和 Responses 均通过实际 SDK 与 Next.js 服务完成首批推荐、两款对比、重开，依次返回 200、200、200。旧 epoch 请求返回 409。每条流程包含三条脱敏 turn_end，三轮模型调用数依次为 3、1、0。

M5 的真实端点兼容性、生成质量、耗时与 PM 文案评分尚待提供有效服务端 Key 后验收。启动和联调命令见 [README](../README.md)。

### 2026-12-01　M5 官方端点连通性检查

在当前 Cloud 实例执行 `npm run test:e2e:live -- --list`，发现 19 个场景共 57 项。访问 `https://api.openai.com/v1/models` 的无凭据预检在代理 CONNECT 阶段返回 403，curl 退出码 56。为当前实例申请放行 `api.openai.com` 时，Cloud 返回已发布配置不允许该访问。此次真实模型调用 0 次，待环境所有者放行官方端点后再运行 live 验收。

### 2026-12-01　修复 Cloud 默认连接并执行官方模型联调

- 提交 `b940eda` 为服务端 OpenAI SDK 接入实例代理，沿用 TLS 验证、代理排除规则及本机回环直连。项目客户端无需 Node 启动参数，官方 `GET /v1/models` 与独立 Chat 文本生成均返回 HTTP 200。测试覆盖无代理、代理、两种 NO_PROXY 和本机回环，在最低支持版本 Node 22.13 上复查了传输兼容性。
- 修复 Playwright worker 使用离线端口打开 live 页面的问题。修复前，单场景诊断以 `ERR_CONNECTION_REFUSED` 失败。修复后，页面在 live 端口打开，真实需求解析暴露出官方模型拒绝显式 temperature 的 HTTP 400。
- 官方模型的 Chat 函数工具对可用推理档位返回 HTTP 400。在该官方端点，行动决策改用 Responses 原生严格函数工具。实际核实两工具同轮返回，解析与直出仍使用所选协议。双协议发送标准 JSON Schema 的可空类型，以免严格解码器强制填写无关字段。保留 System Prompt 原文、发布拦截和 60 秒整轮上限。
- 官方生成的错误和澄清回复暴露了无关确认值干扰、闲置字段填写错误以及重复复述帧率要求被 C4 拦截的问题。修正缺口归属、字段反馈和改写提示。诊断轮在应用这些修正后由 Playwright 跑完 19/19 个真实场景，退出码 0。

| 最终门禁 | 退出码 | 实测结果 |
| --- | --- | --- |
| `npm run etl`、`npm run audit:data` | 均为 0 | 28 款、102 条来源、4 款游戏 8 个档位 |
| `npm run typecheck` | 0 | 严格类型检查通过 |
| `npm run test:rules`、`npm run test:agent` | 均为 0 | 46/46、78/78 |
| `npm run build`、`npm run test:unit`、`npm run test:e2e` | 均为 0 | 生产构建通过、124/124 单测、5/5 离线浏览器测试 |
| `npm run test:e2e:live -- --workers=4 --fully-parallel --reporter=list,json` | 0 | 官方 `gpt-6.2-sol` 真实执行 19 个场景各 3 遍，57/57 通过，失败、跳过和 R04 均为 0 |

正式验收覆盖 141 个回合，358 次模型请求，token 合计 1,800,122。57 份独立 JSONL 与 Playwright 报告按请求及会话关联，附 6 张真实界面截图。自由文案的人工理解评分尚待 PM 完成。场景清单、延迟、发布拦截与证据位置见[正式 M5 评测](evaluations/2026-12-01_m5-live.md)。

### 2026-12-01　按角色拆分 05 评估文档并接入 100 条 Excel 评测用例表

- 任务：将原合二为一的 `docs/05_Evaluation.md` 按产品验收与研发工程验证拆分，接入 PM 提供的 100 条结构化 Excel 评测用例表，统一清理行话与缩写，并核对全仓库文档间引用。
- 变更：
  - 重写 `docs/05_Evaluation.md`（PM 用，初稿待评审）：移除明细用例表，聚焦结果分类与分母规则（`R01–R04`）、五个评测维度与 13 项完整指标门槛、五条一票否决红线（`B01–B05`）、两档测试安排（日常 30 条 `[核心]` 用例 × 3 遍 / 发版前全量 100 条 × 1 遍）、PM 12 项文案人工评审表（`≥ 80%`）及产品验收空白单，链接至 `docs/05c_Eval_Cases_100_V1.0.xlsx`。
  - 新增 `docs/05b_Dev_Verification.md`（研发用，初稿待评审）：沉淀 5 步前置检查、真实数据边界与 L1 规则单测（`U01–U12`）、L2 运行机制与故障/并发测试（`H01–H12` 及 `E18–E20`/`E22`）、红线自动化校验、Trace 必记字段与脱敏要求、复测范围及研发提测自检单。
  - 新增 `docs/05c_Eval_Cases_100_V1.0.xlsx`（PM 上传版本）：6 个工作表覆盖 `C001–C100` 共 100 条用例（含 30 条 `[核心]` 用例及实测发现的超范围攻略复测项 `C046`）。
  - 同步更新 `README.md` 核心文档导览表，以及 `docs/06_Development_Plan.md` 与 `docs/07_Spec.md` 中对 `05_Evaluation.md` / `05b_Dev_Verification.md` / `05c_Eval_Cases_100_V1.0.xlsx` 的跨文档引用。
- 验证：脚本核查全仓库全部 Markdown 相对链接 100% 有效；核对 `docs/05c_Eval_Cases_100_V1.0.xlsx` 6 个工作表精确 100 条（`C001–C100`）、30 条 `[核心]` 用例，工作表名称、编号区间与 `05_Evaluation.md`、`05b_Dev_Verification.md`、`README.md` 完全一致；未修改任何应用代码或原始静态数据。
- 测试：纯文档与用例表提交，未重新运行应用或模型评测；原 M5 实测证据完整保留。
- 剩余限制：`docs/05_Evaluation.md`、`docs/05b_Dev_Verification.md` 保持“初稿待评审”状态；100 条用例全量实测及 PM 12 项文案人工打分待后续执行。


### 2026-12-02　100 条工作簿用例的真实模型评测

在 `feat/laptop-ai-shopping-agent-v1` 分支，按产品代码 `65fcc5d`、提示词 `v1.0.0`、服务端模型 `gpt-6.2-sol` 测试。六张工作表共 100 条，30 条核心用例也各跑一遍。每例建立独立会话，三个并发会话依次执行各自的消息和页面操作。先跑 C001、C051、C053 并核对落盘，再续跑剩余 97 条。断点记录防止把已有模型响应重新发起计费。

| 实际执行命令 | 退出码 | 本批结果 |
| --- | --- | --- |
| `npm run test:rules && npm run test:agent` | 0 | 开跑前规则测试 46/46，运行机制测试 78/78 |
| `python3 scripts/build_v1_eval_dataset.py` | 0 | 六张表，C001–C100 连续，30 条核心，共 160 个操作（含 44 个前置操作） |
| `env -u OPENAI_API_KEY -u OPENAI_MODEL ./node_modules/.bin/tsx --tsconfig tests/eval/tsconfig.json tests/eval/run-live.ts --pilot` | 0 | 从被 Git 忽略的本地配置读取凭据。C001 展示 8 款中的前三款，C051 报目录无匹配，C053 报关键证据不足，均有页面回复、运行记录和模型用量 |
| 相同入口使用 `--all` | 0 | 已归档 3 条试跑直接跳过。最终 100 个用例、160 次操作全部完成，459 次模型调用 |
| `npm run typecheck && npm run test:rules && npm run test:agent` | 0 | 类型检查通过，规则 46/46，机制及新增的用量核对测试 79/79 |
| `python3 -B tests/eval/report_eval100.py 2026-12-02` | 0 | 从逐轮响应与逐案裁决生成中文报告及 100 行 CSV，含指定的 11 个样本与 12 项空白人工评分 |
| `python3 -B tests/eval/check_evidence.py 2026-12-02` | 0 | 核对了 100 个匿名会话、160 个唯一请求、27 项必记字段、100 个绑定原始结果的裁决和两份浏览器布局记录，归档共 203 个文件 |
| `git diff --exit-code 65fcc5d -- src docs data` | 0 | 产品代码、提示词、规范及数据与被测提交一致 |

整案 73 条通过、26 条未通过，C021“9000 元左右”的合格计数与工作簿有分歧，留待产品确认。R01 为 45/47，R02 为 16/17，R04 为 1/100。B01–B05 分别为 0、0、0、0、0。C030 对相互冲突的预算没能发布澄清问题，用户看到执行异常。C053、C054、C056 均正确暂停推荐，但把联想 ThinkPad E14 已知的 Windows 10 版本与确实缺失的 64 位信息并列成待核实项，单案记为体验问题。

每次操作的中位、95% 和最大耗时分别为 12.47、19.06、44.48 秒。C040、C080、C086 各有一次模型调用没有返回状态和用量，自动重试后完成。其余 456 次调用返回 HTTP 200；三项用量完整的计费部分为普通输入 318,601、缓存输入 1,832,835、输出 108,391 个词元，按指定费率估算为 1.9044 美元，按验收文档预算汇率约合人民币 13.97 元；缺失部分以实际账单为准。

使用已保存的 C069、C070 真实回复在 1280×800 浏览器重放两款和三款对比，两次浮窗宽均为 920px，表格内容宽与可视宽均为 871px。复核未增加付费调用。续跑本批可显式指定 `--all --date 2026-12-02`。产品经理的 12 项主观评分留空。[产品测评报告](evaluations/2026-12-02_eval100_report.md) · [完整明细](evaluations/2026-12-02_eval100_all.csv) · [脱敏运行证据](traces/eval-100-20261202/)

### 2026-12-03　C035 等待澄清期间的能力反问

依据 `b2c5aa8` 的 PRD 与 Harness 说明，记录已发布、仍待回答的澄清缺口。在等待中单独询问服务范围或判断规则时，先简答再用一个问题接回原缺口，继续等待并保留澄清次数。含糊回答、闲聊和到限停问仍按原额度处理。System Prompt 已与设计文档全文比对一致。

第一组真实模型试跑使用 3 个独立会话，六轮状态和计数均符合预期，但第 2 遍只反问了必玩游戏，遗漏了用户要的解释。随后将续等动作的简答和单问拆为两个必填字段，并为只提交问句的情况增加离线回归。

最终执行 `npm run typecheck && npm run test:rules && npm run test:agent`，退出码 0，规则测试 52/52，Agent 测试 87/87。通过后，在 3 个新会话中使用本地服务端配置、`gpt-6.2-sol` 和 `handleAgentTurn` 顺序执行工作簿 C035 的两条原始消息。三遍的两轮均为 `clarification / waiting_user / R03`，每遍计数均为 `0 → 1 → 1`。第二轮三次均提到了四款游戏、配置核验及其边界，并以必玩游戏的单问结束。

| 最终复测 | 第一轮耗时 | 第二轮耗时 | 发布检查拦截 |
| --- | --- | --- | --- |
| 第 1 遍 | 7.933 秒 | 8.041 秒 | 两轮均无 |
| 第 2 遍 | 7.763 秒 | 8.118 秒 | 两轮均无 |
| 第 3 遍 | 7.241 秒 | 10.550 秒 | 第二轮草稿命中 C4 性能表述检查一次，重写通过 |

完整复测退出码 0。临时脚本已清理，模型原始日志未落盘，既有 100 条评测证据保持原样。
