#!/usr/bin/env python3
"""Convert the six reviewed V1.0 test-case sheets into independently replayable cases."""

from __future__ import annotations

import json
import re
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

from audit_v1_data import NS, load_xlsx_sheet

ROOT = Path(__file__).resolve().parents[1]
WORKBOOK = ROOT / "docs/05c_Eval_Cases_100_V1.0.xlsx"
DESTINATION = ROOT / "tests/eval/dataset_v1_100.json"
SHEETS = {
    "明确选购与不同问法": 20,
    "模糊需求与必要追问": 15,
    "体验承诺与超出范围的提问": 15,
    "无法推荐与特殊数据情况": 16,
    "多轮连续操作：翻批、对比、追问、改条件": 24,
    "套话、口语简称与页面控制": 10,
}
COLUMNS = ["编号", "用户场景", "用户输入（含多轮对话）", "预期输出", "重点审核内容"]
Step = dict[str, object]


def compile_steps(case: str, script: str, prior: dict[str, list[Step]]) -> tuple[list[Step], int]:
    """Compile only the input column. References replay earlier messages and UI actions."""
    steps: list[Step] = []
    setup_count = 0
    for phrase in re.split(r"\s*→\s*", script):
        # Ordinary quoted messages and numbered turns contain the exact text to send.
        utterance = re.fullmatch(r'(?:轮 (\d+)(?:（反问）)?：|打字)?“([^”]+)”', phrase)
        if utterance:
            if utterance[1] and int(utterance[1]) != len(steps) + 1:
                raise ValueError(f"{case}: 不连续的轮次 {phrase}")
            steps.append({"action": "message", "text": utterance[2]})
            continue

        first_turn = re.fullmatch(r"轮 1 同 (C\d{3})", phrase)
        if first_turn:
            steps.extend(prior[first_turn[1]][:1])
            setup_count = len(steps)
            continue

        # C099 describes its prerequisite by state. C034 supplies exactly two
        # clarifications followed by a recommendation; use the offered reset button.
        if phrase == "接已用过 2 轮追问并推荐的对话":
            steps.extend(prior["C034"])
            setup_count = len(steps)
            continue
        if phrase == "点击或打字“重新开始”":
            steps.append({"action": "reset"})
            continue

        dependency = re.fullmatch(r"接 (C\d{3})(?: 推荐批|（([^）]+)）)?(?:，(.+))?", phrase)
        if not dependency:
            raise ValueError(f"{case}: 未识别的执行指令 {phrase}")
        steps.extend(prior[dependency[1]])

        # C085 requests C001 with a table already displayed. C097 inherits
        # that state directly through C069, so do not perform a second compare.
        if dependency[2] == "已有对比表":
            steps.append({"action": "compare", "indices": [1, 2]})

        setup_count = len(steps)
        operation = dependency[3]
        if operation is None:
            continue
        if operation == "连点 3 次“查看更多”":
            steps.extend({"action": "load_more"} for _ in range(3))
        elif operation == "勾选前 2 款点击“对比”":
            steps.append({"action": "compare", "indices": [1, 2]})
        elif operation == "勾满 3 款点击“对比”":
            steps.append({"action": "compare", "indices": [1, 2, 3]})
        else:
            raise ValueError(f"{case}: 未识别的按钮指令 {operation}")
    return steps, setup_count


def main() -> None:
    with ZipFile(WORKBOOK) as book:
        sheets = ElementTree.fromstring(book.read("xl/workbook.xml")).findall(".//main:sheet", NS)
    if [sheet.get("name") for sheet in sheets] != list(SHEETS):
        raise ValueError("工作表与 V1.0 六个用例分组不符")

    dataset = []
    prior: dict[str, list[Step]] = {}
    for sheet, count in SHEETS.items():
        rows = load_xlsx_sheet(WORKBOOK, sheet)
        if rows[0] != (1, COLUMNS) or len(rows) != count + 1:
            raise ValueError(f"{sheet}: 表头或行数与 V1.0 不符")
        for row_number, cells in rows[1:]:
            source_id, scenario, user_input, expected, review = cells
            matched = re.fullmatch(r"(C\d{3})(?: \[(核心·E\d{2}[a-z]?|历史问题复测)\])?", source_id)
            if not matched or matched[1] != f"C{len(dataset) + 1:03}":
                raise ValueError(f"{sheet} 第 {row_number} 行: 编号无效或乱序")
            case = matched[1]
            steps, setup_count = compile_steps(case, user_input, prior)
            prior[case] = steps
            dataset.append({
                "id": case, "sheet": sheet, "core": (matched[2] or "").startswith("核心·"),
                "input": user_input, "expected": expected, "source_id": source_id,
                "scenario": scenario, "review": review, "setup_count": setup_count, "steps": steps,
            })

    if len(dataset) != 100 or sum(row["core"] for row in dataset) != 30:
        raise ValueError("用例总数或核心用例数量不符")
    DESTINATION.parent.mkdir(parents=True, exist_ok=True)
    DESTINATION.write_text(json.dumps(dataset, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{DESTINATION.relative_to(ROOT)}: 6 sheets, 100 cases, 30 core, {sum(len(row['steps']) for row in dataset)} steps")


if __name__ == "__main__":
    main()
