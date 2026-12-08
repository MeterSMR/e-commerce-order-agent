# 数据目录

存放 V1.0 只读静态数据。字段口径、ETL 规则与工具契约见 [docs/04_Data_Tools.md](../docs/04_Data_Tools.md)。

## 原始只读数据（5 个文件）

| 文件 | 内容 | 日期 |
| --- | --- | --- |
| `Laptop_Product_Catalog_V1.0.xlsx` | 28 款 SKU 配置（`Product_SKU`）、历史参考报价（`Price_Offers`）与来源（`Data_Sources`） | 2026-11-05 |
| `Laptop_Suitability_Rules_V1.0.xlsx` | 4 款支持游戏（8 档位）官方要求与项目口径 | 2026-11-09 |
| `cpu-mark-pc114-20261116/cpu-mark.csv` | 1,545 条笔记本 CPU PassMark 分 | 2026-11-16 |
| `PassMark_Desktop_CPU_20261125.xlsx` | 1,595 条台式机 CPU PassMark 分 | 2026-11-25 |
| `gpu-mark.csv` | 303 条 GPU PassMark G3D 分 | PassMark 快照 |

## 运行时数据（由 `npm run etl` 生成）

- `runtime/products.json`
- `runtime/game-rules.json`

运行 `python3 scripts/audit_v1_data.py` 可随时对以上 5 份文件做全量交叉体检。
