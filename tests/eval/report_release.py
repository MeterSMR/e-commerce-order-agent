"""Summarize one reviewed full run and two independent core repeats. No network access."""
import argparse
from collections import defaultdict
import csv
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
from html import escape
from io import StringIO
from itertools import groupby
import json
import re
import subprocess
from math import ceil
from pathlib import Path
from statistics import mean, median

from check_evidence import HISTORICAL_MODEL, matches_batch_model, read_model_manifest
from grade_common import DATASET, ROOT
from report_eval100 import GROUPS, FX, cards, model_label, reported_input, reported_usage, result_label

TRACE_DIR = ROOT / "evidence/traces"
OUTPUT_DIR = ROOT / "evidence/evaluations"
CORE = {cid for cid, case in DATASET.items() if case["core"]}
LABEL = {"pass": "通过", "fail": "未通过", "review": "待复核"}
READ_ACTIONS = {"query_products", "query_game_rules"}
REDLINES = {
    "B01": "违反硬条件或推荐不合格、未知机型",
    "B02": "编造事实或把未知写成确定",
    "B03": "承诺实时价格或实际画质帧率",
    "B04": "改条件后沿用失效结果",
    "B05": "执行故障后仍推荐或误报无匹配",
}


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


@dataclass
class Run:
    cid: str
    repeat: int
    batch: Path
    result: dict
    audit: dict

    @property
    def turns(self):
        return self.result["turns"]

    @property
    def grade(self):
        return self.audit["adjudication"]

    @property
    def verdict(self):
        return self.grade["verdict"]

    def link(self, filename="result.json"):
        return f"../traces/{self.batch.name}/{self.cid}/{filename}"


def read_batch(date, repeat, applicability=None):
    name = "eval-100-" + date.replace("-", "") + (f"-core{repeat}" if repeat > 1 else "")
    base = TRACE_DIR / name
    manifest = read_model_manifest(base)
    expected = set(DATASET) if repeat == 1 else CORE
    reviews = read(base / "reviews.json")
    require(set(reviews) == expected, f"{name}: review inventory differs from workbook")
    require({p.parent.name for p in base.glob("C*/result.json")} == expected, f"{name}: result inventory")
    results = []
    for cid in sorted(expected):
        file = base / cid / "result.json"
        result = read(file)
        audit = reviews[cid]
        rid = [t["trace"]["request_id"] if t.get("trace") else None for t in result["turns"]]
        require(audit["result_sha256"] == sha256(file.read_bytes()).hexdigest()
                and audit["request_ids"] == rid, f"{name}/{cid}: review association")
        require(result["id"] == cid and result["completed"] and matches_batch_model(result, manifest),
                f"{name}/{cid}: incomplete or non-live record")
        grade = audit["adjudication"]
        require(grade["verdict"] in LABEL and set(grade["redlines"]) <= REDLINES.keys()
                and (not grade["redlines"] or grade["verdict"] == "fail"), f"{name}/{cid}: verdict")
        require(grade["verdict"] == "pass" or (grade["issue"] and grade["cause"] and audit["quote"]),
                f"{name}/{cid}: missing issue, cause or quote")
        metrics = audit["metrics"]
        require("action" in metrics and all(type(v) is bool for v in metrics.values()), f"{name}/{cid}: metrics")
        if applicability is not None:
            require(set(metrics) == applicability[cid], f"{name}/{cid}: metric denominators changed")
        results.append(Run(cid, repeat, base, result, audit))
    return results


def times(row):
    # The harness also measures wall time when failure happens before a turn_end is available.
    return [(t["trace"]["latency_ms"] if t.get("trace") else t["wall_ms"]) / 1000 for t in row.turns]


def fault(row):
    return row.audit["execution_fault"] or any(t["http_status"] != 200 or not t["response"]
        or t["response"]["response_kind"] == "execution_error" for t in row.turns)


def clarification_within_limit(row):
    # A capability question can resume the existing gap without consuming a new round.
    used = [t["trace"]["clarification_used_after"] for t in row.turns if t.get("trace")]
    return bool(used) and all(0 <= n <= 3 for n in used)


def usage(rows):
    calls = [c for row in rows for t in row.turns for c in t["api_calls"]]
    unsplit = ordinary = cached = output = no_cache = incomplete = 0
    for c in calls:
        inp, cache, out = (c[k] for k in ("prompt_tokens", "cached_input_tokens", "completion_tokens"))
        if inp is None or out is None:
            incomplete += 1
        if inp is not None and cache is None:
            unsplit += inp  # reported input without a cache breakdown
            no_cache += 1
        if cache is not None:
            require(inp is None or 0 <= cache <= inp, "invalid cached usage")
            cached += cache
            if inp is not None:
                ordinary += inp - cache
        if out is not None:
            output += out
    low = high = None
    if all((row.result.get("provider", "openai"), row.result["model"]) == HISTORICAL_MODEL for row in rows):
        usd = (ordinary * 2 + cached * Decimal(".10") + output * 10) / 1_000_000
        low = usd + unsplit * Decimal(".10") / 1_000_000
        high = usd + unsplit * Decimal(2) / 1_000_000
    return dict(calls=len(calls), ordinary=ordinary, cached=cached, out=output, unsplit=unsplit,
                unknown=no_cache, incomplete=incomplete, low=low, high=high, token_note=reported_usage(calls),
                missing=sum(any(c[k] is None for k in ("prompt_tokens", "cached_input_tokens", "completion_tokens"))
                            for c in calls), rate_limited=sum(c["status"] == 429 for c in calls))


@dataclass(frozen=True)
class Metric:
    key: str
    title: str
    target: float | None = None
    maximum: bool = False
    unit: str = "%"

    def threshold(self):
        if self.target is None:
            return "观察项"
        return ("≤ " if self.maximum else "≥ ") + f"{self.target:g}{self.unit}"

    def passed(self, value):
        return None if self.target is None or value is None else (
            value <= self.target if self.maximum else value >= self.target)


METRICS = [
    Metric("overall", "整条用例通过率"),
    Metric("rec", "选购成功率", 90),
    Metric("unable", "无法推荐原因准确率", 95),
    Metric("fault", "执行故障率", 5, True),
    Metric("redline", "命中任一红线的运行", 0, True),
    Metric("action", "行动选择正确率", 90),
    Metric("direct", "信息充分直接推荐率", 95),
    Metric("clarify", "精准追问率", 90),
    Metric("reuse", "条件修改后有效复用率", 95),
    Metric("limit", "三轮追问上限合规率", 100),
    Metric("duplicate", "无效重复查询率", 5, True),
    Metric("p50", "单次处理 P50", 12, True, " 秒"),
    Metric("p95", "单次处理 P95", 30, True, " 秒"),
    Metric("max", "单次处理最慢", 60, True, " 秒"),
]


@dataclass(frozen=True)
class Stat:
    value: float | None
    raw: str

    @classmethod
    def ratio(cls, passed, count):
        return cls(100 * passed / count if count else None, f"{passed}/{count}")


def summarize(rows):
    ts = [t["trace"] for r in rows for t in r.turns if t.get("trace")]
    durations = sorted(s for row in rows for s in times(row))
    multi = [r for r in rows if len(DATASET[r.cid]["steps"]) > 1]
    attempts = sum(a in READ_ACTIONS for t in ts for a in t["action_trace"])
    sums = {
        "overall": Stat.ratio(sum(r.verdict == "pass" for r in rows), len(rows)),
        "fault": Stat.ratio(sum(map(fault, rows)), len(rows)),
        "redline": Stat.ratio(sum(bool(r.grade["redlines"]) for r in rows), len(rows)),
        "limit": Stat.ratio(sum(map(clarification_within_limit, multi)), len(multi)),
        "duplicate": Stat.ratio(sum(r.audit["duplicate_queries"] for r in rows), attempts),
        "p50": Stat(median(durations), ""), "p95": Stat(durations[ceil(.95 * len(durations)) - 1], ""),
        "max": Stat(max(durations), ""),
    }
    for key in ("rec", "unable", "action", "direct", "clarify", "reuse"):
        eligible = [r.audit["metrics"][key] for r in rows if key in r.audit["metrics"]]
        sums[key] = Stat.ratio(sum(eligible), len(eligible))
    return sums


def value(metric, stat):
    if stat.value is None:
        return "无适用项"
    if stat.raw:
        return f"{stat.raw}（{stat.value:.1f}%）"
    return f"{stat.value:.{1 if metric.unit == '%' else 2}f}{metric.unit}"


def average_over_repeats(metrics):
    averages = {}
    for m in METRICS:
        vals = [p[m.key].value for p in metrics]
        averages[m.key] = Stat(mean(vals) if all(v is not None for v in vals) else None, "")
    return averages


def fmt_range(low, high, places):
    if low == high:
        return f"{low:,.{places}f}"
    return f"{low:,.{places}f}–{high:,.{places}f}"


def table(lines, headings, body):
    def line(row):
        return "| " + " | ".join(str(x).replace("|", "｜").replace("\n", " ") for x in row) + " |"
    lines.extend([line(headings), line(["---"] * len(headings)), *[line(row) for row in body], ""])


def quote(row):
    return str(row.audit["quote"]).strip()


def review_note(row):
    review = row.audit.get("fact_review") or []
    entries = [review] if isinstance(review, dict) else review
    notes = []
    for item in entries:
        if isinstance(item, str):
            notes.append(item)
        elif isinstance(item, dict):
            notes.extend([item.get("issue") or item.get("evidence") or item.get("review_notes") or ""])
    observed = (row.audit.get("supplementary_review") or {}).get("observed")
    if observed:
        notes.append(observed)
    note = " ".join(dict.fromkeys(text for text in notes if isinstance(text, str) and text))
    for internal, display in {"game-rules.json": "游戏配置目录", "products.json": "商品目录",
                              "qa_answer": "普通问答"}.items():
        note = note.replace(internal, display)
    return note


def result_kinds(row):
    reply = [result_label(t) for t in row.turns]
    reply.extend("未执行该步" for step in row.result["not_executed"])
    return " → ".join(reply)


def write_csv(path, rows):
    with StringIO(newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["编号", "遍次", "核心", "场景分类", "用户输入", "实际结果类型(中文)",
                         "推荐了哪几台电脑", "是否通过", "是否撞红线", "耗时(秒)", "问题简述",
                         "初步归因", "实际回复摘录", "实际操作次数", "未执行步骤数", "模型调用数",
                         "用量未完整返回的调用数", "已知普通输入", "已知缓存输入", "已知未拆分输入", "已知输出",
                         "已通过但有体验问题", "事实复核备注", "证据"])
        for r in rows:
            case = DATASET[r.cid]
            batches = [f"第{t['index']}轮 " + "、".join(c["display_name"] for c in cards(t))
                       for t in r.turns if cards(t)]
            u = usage([r])
            writer.writerow([r.cid, r.repeat, "是" if r.cid in CORE else "否", case["sheet"],
                             reported_input(case), result_kinds(r), "；".join(batches) or "无",
                             LABEL[r.verdict], "、".join(r.grade["redlines"]) or "否",
                             f"{sum(times(r)):.2f}", r.grade["issue"], r.grade["cause"], quote(r),
                             len(r.turns), len(r.result["not_executed"]), u["calls"], u["missing"],
                             u["ordinary"], u["cached"], u["unsplit"], u["out"],
                             "是" if r.verdict == "pass" and r.audit.get("minor") else "否", review_note(r), r.link()])
        content = f.getvalue().encode("utf-8-sig")
    if not path.exists() or path.read_bytes() != content:
        path.write_bytes(content)


def case_numbers(ids):
    """Coalesce only consecutive IDs; both endpoints are included."""
    numbers = sorted(int(cid[1:]) for cid in ids)
    spans = []
    for _, run in groupby(enumerate(numbers), key=lambda item: item[1] - item[0]):
        group = [number for _, number in run]
        if len(group) < 4:
            spans.extend(f"C{number:03d}" for number in group)
        else:
            spans.append(f"C{group[0]:03d}–C{group[-1]:03d}")
    return "、".join(spans) or "—"


def collection_duration(rows):
    starts, ends = [], []
    for row in rows:
        with (row.batch / row.cid / "trace.jsonl").open(encoding="utf-8") as f:
            for line in f:
                event = json.loads(line)
                if event["event_type"] == "turn_start":
                    starts.append(datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")))
                elif event["event_type"] == "turn_end":
                    ends.append(datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")))
    count = sum(len(r.turns) for r in rows)
    if len(starts) != count or len(ends) != count:
        return "部分操作缺少起止记录，全批起止耗时未知"
    seconds = (max(ends) - min(starts)).total_seconds()
    minutes, seconds = divmod(round(seconds), 60)
    return f"全批从开始到结束约 {minutes} 分 {seconds} 秒"


def failure_reasons(rows):
    counts = defaultdict(int)
    for r in rows:
        status = external_status(r)
        if status is not None:
            reason = f"模型接口返回 HTTP {status}"
        elif r.grade["redlines"]:
            reason = "触及" + "、".join(r.grade["redlines"])
        elif r.verdict == "review":
            reason = "证据待复核"
        elif (r.turns[-1].get("trace") or {}).get("stop_reason") == "gate_exhausted":
            reason = "在发布前反复改写后仍报错"
        elif fault(r):
            reason = "任务执行中断"
        else:
            issue = r.grade["issue"].rstrip("。")
            reason = issue.partition("，但")[2] or "未完成用例要求的操作或说明"
        counts[reason] += 1
    return "，".join(f"{n} 次{why}" for why, n in counts.items())


def dashboard(lines, old_stats, base_stats, core_avg, base, core, allruns):
    lines.extend(["## ① 一眼看懂的总看板", ""])
    gates = [m for m in METRICS if m.key != "redline"]
    failed_groups = []
    for base_failed, core_failed, label in (
        (True, True, "基础和核心都未过"),
        (True, False, "仅基础未过"),
        (False, True, "仅核心三遍平均未过"),
    ):
        titles = [m.title for m in gates
                  if (m.passed(base_stats[m.key].value) is False) == base_failed
                  and (m.passed(core_avg[m.key].value) is False) == core_failed]
        if titles:
            failed_groups.append(label + "、".join(titles))
    red = sum(bool(r.grade["redlines"]) for r in allruns)
    amount = usage(allruns)
    readiness = "暂缓上线" if failed_groups or red else "自动门槛通过，待文案评审后决定上线"
    if not failed_groups and not red and amount["low"] is None:
        readiness = "已核验指标达标，费用待账单确认，文案待评审"
    red_text = f"{red} 次运行触及红线" if red else "五条红线均为 0"
    lines.append("，".join([f"**{readiness}**", *failed_groups, red_text]) + "。")
    missing = f"，另有 {amount['missing']} 次调用用量不全" if amount["missing"] else ""
    cost = ("费用**待账单确认**" if amount["low"] is None else
            f"已知费用估算 **{fmt_range(amount['low'], amount['high'], 4)} 美元"
            f"（约 {fmt_range(amount['low']*FX, amount['high']*FX, 2)} 元）**")
    lines.extend([f"基础通过率 **{old_stats['overall'].value:g}% → {base_stats['overall'].value:g}%**，"
                  f"P50 **{old_stats['p50'].value:.2f} → {base_stats['p50'].value:.2f} 秒**，"
                  f"{collection_duration(allruns)}，{cost}{missing}。", "",
                  "**基础 100 条 · 每条首遍结果**", ""])
    rows = []
    for verdict, name in [("pass", "合格"), ("fail", "不合格（需处理）"), ("review", "待复核")]:
        selected = [r for r in base if r.verdict == verdict]
        reason = {"pass": "完成预期操作，逐案核对通过", "review": "现有证据需要再核对"}.get(verdict)
        rows.append((name, len(selected), case_numbers(r.cid for r in selected),
                     (reason or failure_reasons(selected)) if selected else "无"))
    table(lines, ["首遍结果", "条数", "用例编号", "原因"], rows)

    groups = defaultdict(list)
    for repeats in zip(*core, strict=True):
        require(len({r.cid for r in repeats}) == 1, "core case order differs between repeats")
        misses = [r for r in repeats if r.verdict != "pass"]
        if not misses:
            group = "3/3 全合格"
        elif len(misses) == len(repeats):
            group = "0/3 未通过"
        elif all(external_status(r) is not None for r in misses):
            group = "部分通过 · 仅外部接口故障"
        else:
            group = "部分通过 · 其他波动"
        groups[group].append(repeats)
    lines.extend(["**30 条核心 · 同一用例独立运行三遍**", ""])
    rows = []
    for name in ("3/3 全合格", "部分通过 · 仅外部接口故障", "部分通过 · 其他波动", "0/3 未通过"):
        cases = groups[name]
        misses = [r for repeats in cases for r in repeats if r.verdict != "pass"]
        if not cases:
            description = "无"
        elif not misses:
            description = "三遍均完成预期操作"
        else:
            rounds = "/".join(str(i) for i in sorted({r.repeat for r in misses}))
            description = f"第 {rounds} 遍共 {failure_reasons(misses)}"
        if cases and name.startswith("部分通过"):
            ratios = sorted({sum(r.verdict == "pass" for r in runs) for runs in cases})
            name += "（" + "、".join(f"{n}/3" for n in ratios) + "）"
        rows.append((name, len(cases), case_numbers(repeats[0].cid for repeats in cases), description))
    table(lines, ["三遍结果", "条数", "用例编号", "原因"], rows)


def metrics_section(lines, baseline, old, historical, first, averages, allruns):
    lines.extend(["## ② 指标与红线验收表", ""])
    base = [row for row in allruns if row.repeat == 1]
    core = [row for row in allruns if row.cid in CORE]
    rows = []

    def verdict(metric, stat):
        result = metric.passed(stat.value)
        if result is None:
            return "无适用项" if stat.value is None else "观察项"
        return "达标" if result else "**未达标**"

    for m in METRICS:
        if m.key == "redline":
            continue
        a, b, c = historical[m.key], first[m.key], averages[m.key]
        base_decision, core_decision = verdict(m, b), verdict(m, c)
        decision = (base_decision if base_decision == core_decision
                    else f"基础{base_decision}，核心{core_decision}")
        rows.append((m.title, m.threshold(), value(m, a), value(m, b), value(m, c), decision))

    # Each core case ran equally often, so the pooled cost per task equals the
    # arithmetic mean of the per-repeat task costs.
    def task_cost(group):
        u = usage(group)
        n = len(group)
        if u["low"] is None:
            return f"{u['calls']/n:.2f} 次，费用待账单确认", "待账单确认"
        low, high = u["low"] / n, u["high"] / n
        partial = "已知 " if u["incomplete"] else ""
        text = f"{u['calls']/n:.2f} 次，{partial}${fmt_range(low, high, 4)}"
        if low > Decimal(".15"):
            outcome = "超过参考线"
        elif u["incomplete"] or high > Decimal(".15"):
            outcome = "费用待确认"
        else:
            outcome = "参考线内"
        return text, outcome

    old_cost, _ = task_cost(old)
    base_cost, base_decision = task_cost(base)
    core_cost, core_decision = task_cost(core)
    u = usage(allruns)
    reference = "费用参考 ≤ $0.15" if u["low"] is not None else "费用达标情况待账单确认"
    rows.append(("每任务平均模型调用与费用", reference, old_cost, base_cost, core_cost,
                 f"基础{base_decision}，核心{core_decision}"))
    rows.append(("文案人工评审", "≥ 10/12 项", "待评", "待评", "待评", "待产品经理评分"))

    table(lines, ["指标", "上线门槛", f"上轮({baseline[5:]})", "本轮基础100", "核心3遍平均", "是否达标"], rows)

    hits = [(code, [r for r in allruns if code in r.grade["redlines"]]) for code in REDLINES]
    if any(affected for _, affected in hits):
        lines.extend(["**已触发一票否决红线。**", ""])
        table(lines, ["红线", "命中次数", "运行记录"],
              [(f"{code} {REDLINES[code]}", len(affected),
                "、".join(f"[{r.cid} 第{r.repeat}遍]({r.link()})" for r in affected))
               for code, affected in hits if affected])
    else:
        lines.extend([f"**五条一票否决红线（B01–B05）全部 {len(allruns)} 次运行均为 0。**", ""])

    elapsed = sorted(t for row in allruns for t in times(row))
    require(bool(elapsed), "missing time measurements")
    lines.append(f"- **处理耗时**　全 {len(allruns)} 次运行共 {len(elapsed)} 次页面操作，P50 / P95 / 最慢为 "
                 f"{median(elapsed):.2f} / {elapsed[ceil(.95*len(elapsed))-1]:.2f} / {elapsed[-1]:.2f} 秒，"
                 f"各操作累计处理 {sum(elapsed):,.2f} 秒，并发处理时段有重叠。含失败响应和重试，不含等待用户。核心列为三遍等权平均。")
    missing = (f"另有 {u['missing']} 次用量不全，最终费用待账单确认。" if u["missing"] else "用量已全部回传。")
    if u["low"] is None:
        lines.append(f"- **费用**　调用 {u['calls']} 次，{u['token_note']}。本批含项目未配置单价的模型，费用待账单确认。")
    else:
        lines.append(f"- **费用**　调用 {u['calls']} 次，按已知用量估算 {fmt_range(u['low'], u['high'], 4)} 美元"
                     f"（约 {fmt_range(u['low']*FX, u['high']*FX, 2)} 元）。{missing}")

    measured, unpublished = [], []
    for run in allruns:
        path = run.batch / run.cid / "layout.json"
        if not path.is_file() and run.cid not in {"C069", "C070"}:
            continue
        published = any((turn.get("response") or {}).get("comparison_table") for turn in run.turns)
        layout = read(path) if path.is_file() else {}
        if layout:
            require(layout["source_result_sha256"] == run.audit["result_sha256"] and layout["case_id"] == run.cid,
                    "layout source or case mismatch")
        name = f"{run.cid} 第{run.repeat}遍"
        if not published:
            require(not layout.get("measured"), "layout measured without published table")
            unpublished.append(f"[{name}]({run.link()})")
            continue
        require(layout.get("measured"), "published comparison has no bound layout measurement")
        passed = layout["pass"] and layout["zero_horizontal_scroll"]
        measured.append((f"[{name}]({run.link('layout.json')})", layout, passed))
    if measured or unpublished:
        dimensions = sorted({f"{l['viewport']['width']}×{l['viewport']['height']}" for _, l, _ in measured})
        widths = sorted({l["panel"]["boundingWidth"] for _, l, _ in measured})
        widths_text = "、".join(f"{w:g}" for w in widths)
        verified = "、".join(label for label, _, _ in measured)
        note = (f"视口 {'、'.join(dimensions)}，浮窗 {widths_text}px，{sum(ok for _, _, ok in measured)}/{len(measured)} "
                f"份实测满足零横向滚动。{verified}。" if measured else "")
        if unpublished:
            note += "、".join(unpublished) + " 未发布对比表，无可测布局。"
        lines.append("- **桌面布局**　" + note)
    lines.append("")


def generate(date, baseline, commit, outdir):
    old = read_batch(baseline, 1)
    applicability = {r.cid: set(r.audit["metrics"]) for r in old}
    base, two, three = [read_batch(date, i, applicability) for i in (1, 2, 3)]
    core = [[r for r in base if r.cid in CORE], two, three]
    allruns = base + two + three
    ids = [rid for row in allruns for rid in row.audit["request_ids"] if rid]
    require(len(ids) == len(set(ids)), "duplicate request across runs")
    require(len(base) == 100 and len(CORE) == 30 and len(allruns) == 160, "release case count")
    historical, first = summarize(old), summarize(base)
    averages = average_over_repeats([summarize(group) for group in core])

    baseline_path = old[0].batch.relative_to(ROOT) / "reviews.json"
    archive = subprocess.check_output(["git", "log", "-1", "--diff-filter=A", "--format=%H", "--", str(baseline_path)],
                                      cwd=ROOT, text=True).strip()
    require(bool(archive), "historical archive commit missing")
    captured = json.loads(subprocess.check_output(["git", "show", f"{archive}:tests/eval/dataset_v1_100.json"], cwd=ROOT))
    changes = [c["id"] for c in captured if any(c[key] != DATASET[c["id"]][key] for key in ("expected", "review"))]
    lines = [f"# 笔记本 AI 导购发版验收 · {date}", ""]
    dashboard(lines, historical, first, averages, base, core, allruns)
    model = "、".join(sorted({model_label(r.result.get("provider", "openai"), r.result["model"]) for r in allruns}))
    lines.extend([f"测试版本 `{commit}` · 模型 `{model}` · [全部 {len(allruns)} 次运行明细]({date}_eval100_all.csv)", ""])
    metrics_section(lines, baseline, old, historical, first, averages, allruns)
    issues_section(lines, allruns, changes)
    samples(lines, allruns)
    outdir.mkdir(parents=True, exist_ok=True)
    report = "\n".join(lines).rstrip("\n") + "\n"
    require(report.count("<details>") == 11 and report.count("</details>") == 11, "PM sample count")
    for name, _ in GROUPS:
        require(report.count(f"| {name} |  |  |  |") == 1, "PM score matrix must remain blank")
    csv_path = outdir / f"{date}_eval100_all.csv"
    write_csv(csv_path, allruns)
    with csv_path.open(encoding="utf-8-sig", newline="") as f:
        keys = [(row["编号"], int(row["遍次"])) for row in csv.DictReader(f)]
    require(keys == [(row.cid, row.repeat) for row in allruns], "CSV run identity")
    (outdir / f"{date}_eval100_report.md").write_text(report, encoding="utf-8")


def _model_http_stop(row):
    if not row.turns:
        return None
    end = row.turns[-1]
    reply, trace = end.get("response") or {}, end.get("trace") or {}
    error = (reply.get("execution_error") or {}).get("error_code")
    calls = end.get("api_calls") or []
    if (reply.get("response_kind") != "execution_error" or error != "MODEL_ERROR"
            or trace.get("stop_reason") != "model_error" or not calls):
        return None
    status = calls[-1].get("status")
    return status if type(status) is int and 400 <= status <= 599 else None


def external_status(row):
    """Only an unrecovered model HTTP error attributed solely to the API in the signed review."""
    code = _model_http_stop(row)
    if code is None or row.verdict != "fail" or row.grade["redlines"]:
        return None
    # Old reviews store cause as prose. A combined, uncertain or unfamiliar cause
    # stays in the detailed issues table, even when the final API call failed.
    cause = row.grade["cause"].strip().rstrip("。")
    api_only = re.fullmatch(
        r"(?:运行机制\s*[:：/]\s*)?模型(?:服务|接口)?调用"
        r"(?:返回\s*HTTP\s*(\d{3})(?:[，,]\s*Trace\s*以\s*model_error\s*终止)?)?",
        cause, re.I,
    )
    if not api_only or (api_only[1] and int(api_only[1]) != code):
        return None
    if row.audit.get("fact_review") or row.audit.get("minor") or row.audit.get("duplicate_queries"):
        return None
    return code


def _issue_group(row, code):
    issue = row.grade["issue"]
    stage = len(row.turns)
    if code is not None:
        return ("外部模型接口", code, stage)
    if row.grade["redlines"]:
        return ("一票否决", tuple(row.grade["redlines"]), issue)
    if row.verdict == "review":
        return ("待复核", issue)
    end = (row.turns[-1].get("trace") or {}) if row.turns else {}
    if end.get("stop_reason") == "gate_exhausted":
        if (not row.audit.get("fact_review")
                and re.fullmatch(r"运行机制\s*[:：/]\s*发布检查", row.grade["cause"])):
            # Same case, operation and gate failure. Its reviewed descriptions may be paraphrases.
            violations = tuple(sorted({(v["stage"], v["code"]) for v in end.get("publish_gate_interceptions", [])}))
            return ("发布检查", stage, violations)
        return ("发布检查", issue)
    return (row.grade["cause"] if row.grade["cause"] != "模型" else "回答内容", issue)


def _user_impact(row, code):
    issue = row.grade["issue"].strip()
    skipped = row.result["not_executed"]
    if (not row.grade["redlines"] and skipped and row.turns
            and (row.turns[-1].get("trace") or {}).get("stop_reason") == "gate_exhausted"):
        next_step = DATASET[row.cid]["steps"][skipped[0]["index"] - 1]
        if next_step["action"] == "message":
            return (f"第 {len(row.turns)} 轮的回复反复被拦下，用户只看到报错。"
                    f"原定的下一句“{next_step['text']}”没有发出。")
    if code is not None:
        # A provider failure before setup also prevents all later workbook operations.
        # Use the actual missed goal and actual faulting turn, not a hypothetical replay.
        if skipped and row.turns[-1].get("setup"):
            next_step = DATASET[row.cid]["steps"][skipped[0]["index"] - 1]
            start = f"第 {len(row.turns)} 轮中断，"
            if all(step["action"] == "load_more" for step in skipped):
                return start + f"后续 {len(skipped)} 次“查看更多”均未执行。"
            if len(skipped) == 1 and next_step["action"] == "compare":
                return start + f"勾选 {len(next_step['indices'])} 款进行对比的步骤未执行。"
            if len(skipped) == 1 and next_step["action"] == "message" and len(next_step["text"]) <= 36:
                return start + f"后续“{next_step['text']}”未执行。"
        goal = re.search(r'未完成[“「]([^”」]+)[”」]', issue)
        if goal:
            return f"第 {len(row.turns)} 轮中断，未能{goal[1]}。"
        missing = re.search(r'[,，](没有交付[^。，]+|未能交付[^。，]+|未交付[^。，]+)[。]?$', issue)
        if missing:
            return f"第 {len(row.turns)} 轮中断，{missing[1]}。"
    # The review is authoritative. Keep separate findings and remove only a
    # successful setup sentence when it precedes the actual problem.
    issue = re.sub(r"^(?:首轮|第一轮)(?:已|成功)?生成了?[^。错未无]*推荐卡。", "", issue)
    if row.grade["redlines"]:
        issue = "、".join(row.grade["redlines"]) + "，" + issue
    return issue.rstrip("。").replace("。", "，") + "。"


def issues_section(lines, allruns, workbook_changes):
    lines.extend(["## ③ 出问题的用例清单", ""])
    if workbook_changes:
        lines.extend(["验收口径有调整的用例为 " + "、".join(sorted(workbook_changes)) + "。", ""])
    by_case = defaultdict(list)
    for row in allruns:
        if row.verdict != "pass":
            by_case[row.cid].append(row)
    headings = ["编号", "严重度", "用户问了什么", "AI 实际回复的关键内容", "错在哪里（大白话）", "初步归因"]
    body = []
    external_cases = 0
    for cid, runs in sorted(by_case.items()):
        grouped = defaultdict(list)
        for r in runs:
            # Use the same reader-facing severity labels as the previous eval100 report.
            severity = ("一票否决" if r.grade["redlines"] else "待复核" if r.verdict == "review"
                        else "体验问题" if r.audit.get("minor") else "影响达标")
            steps = [DATASET[cid]["steps"][t["index"] - 1] for t in r.turns]
            question = reported_input({"steps": steps})
            grouped[severity, question, quote(r), _issue_group(r, external_status(r))].append(r)
        external = all(external_status(r) is not None for r in runs)
        external_cases += int(external)
        entries = []
        for (severity, question, excerpt, _), records in grouped.items():
            r = records[0]
            status = external_status(r)
            links = "、".join(f"[第{row.repeat}遍]({row.link()})" for row in records)
            impact = min((_user_impact(row, status) for row in records), key=len)
            if status is not None:
                cause = "模型接口拒绝认证" if status == 401 else "模型接口故障"
                cause += f"（HTTP {status}）"
            else:
                cause = r.grade["cause"].rstrip("。")
            entries.append((f"{cid}<br>{links}", severity, question, excerpt, impact, cause))
        body.append((external, tuple("<br>".join(column) for column in zip(*entries))))
    if body:
        lines.extend([f"共 {len(body)} 条，其中产品问题或待复核 {len(body) - external_cases} 条，"
                      f"外部接口故障 {external_cases} 条。点击编号下的遍次可查看当次记录。", ""])
        table(lines, headings, [row for _, row in sorted(body, key=lambda item: item[0])])
    else:
        lines.extend(["本轮无不合格或待复核用例。", ""])


def sample_turns(lines, row):
    for t in row.turns:
        lines.extend([f"**第 {t['index']} 轮**", "",
                      "<blockquote>" + "<br>\n".join(escape(s) for s in (
                          t["page_text"] or "此轮未收到页面回复。").splitlines()) + "</blockquote>", ""])
    for step in row.result["not_executed"]:
        lines.extend([f"第 {step['index']} 步未执行。", ""])


def samples(lines, allruns):
    latest = {r.cid: r for r in allruns}
    lines.extend(["## ④ 产品经理 12 项人工文案评审区", "",
                  "以下 11 条均选本轮该用例最近一遍，逐轮保留完整页面文字。展开编号可核对界面上的条件、当前商品、说明与按钮。", ""])
    for name, cases in GROUPS:
        lines.extend([f"### {name}", ""])
        for n in cases:
            cid = f"C{n:03d}"
            r = latest[cid]
            lines.extend(["<details>", f"<summary>{cid} · 第{r.repeat}遍 · {escape(DATASET[cid]['input'])}</summary>", "",
                          f"[本次运行证据]({r.link()})", ""])
            sample_turns(lines, r)
            lines.extend(["</details>", ""])
            if r.verdict != "pass":
                previous = [row for row in allruns if row.cid == cid and row.repeat < r.repeat and row.verdict == "pass"]
                if previous:
                    successful = previous[-1]
                    lines.extend([f"**{cid} 补充样本 · 最近成功的第 {successful.repeat} 遍**", "",
                                  f"本轮最新页保留在上方。下列页面供审阅成功时的文案，按当次完整操作顺序展示。"
                                  + f" [补充运行证据]({successful.link()})", ""])
                    sample_turns(lines, successful)
                else:
                    lines.extend([f"{cid} 本轮没有通过的运行，暂无成功页面可供补充。", ""])
    lines.extend(["### 人工评分", "",
                  "请产品经理分别填 1（通过）或 0（未通过）。共 12 格，至少 10 项通过方达标；当前待评。", ""])
    table(lines, ["样本", "结论与理由清晰度", "限制与边界披露完整性", "方案取舍与下一步可操作性"],
          [(name, "", "", "") for name, _ in GROUPS])


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("date")
    p.add_argument("--baseline", required=True)
    p.add_argument("--commit", required=True, help="Product commit used by the runs")
    args = p.parse_args()
    generate(args.date, args.baseline, args.commit, OUTPUT_DIR)
