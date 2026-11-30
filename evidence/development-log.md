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
