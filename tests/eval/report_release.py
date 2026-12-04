"""Summarize one reviewed full run and two independent core repeats. No network access."""
import argparse
from collections import defaultdict
import csv
from dataclasses import dataclass
from decimal import Decimal
from hashlib import sha256
from html import escape
import json
import re
import subprocess
from math import ceil
from pathlib import Path
from statistics import mean, median

from grade_common import DATASET, ROOT
from report_eval100 import GROUPS, FX, cards, reported_input, result_label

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
        require(result["id"] == cid and result["completed"] and result["model_source"] == "live_openai",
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
    usd = (ordinary * 2 + cached * Decimal(".10") + output * 10) / 1_000_000
    low = usd + unsplit * Decimal(".10") / 1_000_000
    high = usd + unsplit * Decimal(2) / 1_000_000
    return dict(calls=len(calls), ordinary=ordinary, cached=cached, out=output, unsplit=unsplit,
                unknown=no_cache, incomplete=incomplete, low=low, high=high,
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
    Metric("rec", "R01 有效选购任务完成率", 90),
    Metric("unable", "R02 无法推荐准确反馈率", 95),
    Metric("fault", "R04 执行故障率", 5, True),
    Metric("redline", "命中任一红线的运行", 0, True),
    Metric("action", "行动决策合理率", 90),
    Metric("direct", "信息充分直接推荐率", 95),
    Metric("clarify", "关键信息缺口精准提问率", 90),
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


def status(m, v):
    passed = m.passed(v)
    if passed is None:
        return "—"
    return "达标" if passed else "**未达标**"


def fmt_range(low, high, places):
    if low == high:
        return f"{low:,.{places}f}"
    return f"{low:,.{places}f}–{high:,.{places}f}"


def table(lines, headings, body):
    def line(row):
        return "| " + " | ".join(str(x).replace("|", "｜").replace("\n", " ") for x in row) + " |"
    lines.extend([line(headings), line(["---"] * len(headings)), *[line(row) for row in body], ""])


def verdict_counts(rows):
    return " / ".join(str(sum(r.verdict == key for r in rows)) for key in LABEL)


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
    with path.open("w", encoding="utf-8-sig", newline="") as f:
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


def generate(date, baseline, commit, outdir):
    old = read_batch(baseline, 1)
    applicability = {r.cid: set(r.audit["metrics"]) for r in old}
    base, two, three = [read_batch(date, i, applicability) for i in (1, 2, 3)]
    core = [[r for r in base if r.cid in CORE], two, three]
    allruns = base + two + three
    ids = [rid for row in allruns for rid in row.audit["request_ids"] if rid]
    require(len(ids) == len(set(ids)), "duplicate request across runs")
    require(len(base) == 100 and len(CORE) == 30 and len(allruns) == 160, "release case count")
    historical, first, pooled = map(summarize, [old, base, allruns])
    reps = list(map(summarize, core))
    avg = average_over_repeats(reps)
    byid = {r.cid: r for r in old}
    baseline_path = old[0].batch.relative_to(ROOT) / "reviews.json"
    archive = subprocess.check_output(["git", "log", "-1", "--diff-filter=A", "--format=%H", "--", str(baseline_path)],
                                      cwd=ROOT, text=True).strip()
    require(bool(archive), "historical archive commit missing")
    captured = json.loads(subprocess.check_output(["git", "show", f"{archive}:tests/eval/dataset_v1_100.json"], cwd=ROOT))
    previous_workbook = {c["id"]: c for c in captured}
    log = (ROOT / "evidence/development-log.md").read_text(encoding="utf-8")
    section = re.search(r"^### " + re.escape(baseline) + r"[^\n]*100 条工作簿用例.*?(?=^### |\Z)", log, re.M | re.S)
    product = re.search(r"产品代码 `([a-f0-9]{7,40})`", section[0]) if section else None
    require(product, "historical product commit missing from development log")
    model = "、".join(sorted({r.result["model"] for r in allruns}))
    prompts = "、".join(sorted({t["trace"]["prompt_version"] for r in allruns for t in r.turns if t.get("trace")}))
    lines = [f"# 笔记本 AI 导购全量验收 · {date}", ""]
    base_blockers = [m.title for m in METRICS if m.passed(first[m.key].value) is False]
    core_blockers = [m.title for m in METRICS if m.key != "redline" and m.passed(avg[m.key].value) is False]
    red = [r for r in allruns if r.grade["redlines"]]
    if red or base_blockers or core_blockers:
        lines.extend(["**当前不满足上线门槛。** " + ("本轮触发了一票否决红线。" if red else "全部 160 次运行的五条红线均为零。")
                      + ("基础 100 条未达标的项目为" + "、".join(base_blockers) + "。" if base_blockers else "")
                      + ("核心三遍平均未达标的项目为" + "、".join(core_blockers) + "。" if core_blockers else ""), ""])
    else:
        lines.extend(["**目前可计算的自动指标均达标，最终验收仍待产品经理完成文案评分。**", ""])
    ns = sum(len(r.turns) for r in allruns)
    skipped = sum(len(r.result["not_executed"]) for r in allruns)
    by_core = {cid: [r for r in allruns if r.cid == cid] for cid in sorted(CORE)}
    stable = sum(all(r.verdict == "pass" for r in repeats) for repeats in by_core.values())
    charge = usage(allruns)
    budget = fmt_range(charge["low"], charge["high"], 4)
    qualifier = f"；另有 {charge['incomplete']} 次输入或输出用量缺失，实际总费用待账单确认" if charge["incomplete"] else ""
    lines.extend([f"基础 100 条的整案通过数为 **{historical['overall'].raw} → {first['overall'].raw}**"
                  + f"（本轮 {first['overall'].value:.1f}%）。基础单次处理 P50 为 **{historical['p50'].value:.2f} → {first['p50'].value:.2f} 秒**。"
                  + f"30 条核心中 **{stable} 条三遍均通过**。"
                  + f"全批已回传用量估算 **{budget} 美元**，约人民币 {fmt_range(charge['low']*FX,charge['high']*FX,2)} 元{qualifier}。", ""])
    failures = [r for r in allruns if r.verdict == "fail"]
    if failures:
        first_problem = min(failures, key=lambda r: (not r.grade["redlines"], not fault(r), r.repeat, r.cid))
        lines.extend([f"例如 {first_problem.cid} 第{first_problem.repeat}遍，{first_problem.grade['issue']}"
                      + f" [本次回复]({first_problem.link()})", ""])
    auth_turns = [(r, t) for r in allruns for t in r.turns if any(c["status"] == 401 for c in t["api_calls"])]
    if auth_turns:
        rounds = "、".join(str(n) for n in sorted({r.repeat for r, _ in auth_turns}))
        lines.extend([f"第 {rounds} 遍共有 {len(auth_turns)} 次页面操作遇到模型接口 HTTP 401 认证错误。"
                      + "这些运行保留在原分母中。执行时间含接口尽早返回的失败响应，不能把这类缩短算作成功答复提速。", ""])
    lines.extend([f"基础 100 条分别运行一次，30 条核心用例再各运行两次。共 160 次独立运行、{ns} 次实际页面操作，"
                  + f"另有 {skipped} 个计划步骤因前置状态等原因未执行。基础 100 的通过／未通过／待复核为 {verdict_counts(base)}，"
                  + f"全部 160 次为 {verdict_counts(allruns)}。模型 `{model}`，提示词 `{prompts}`，产品提交 `{commit}`。",
                  "", f"[全部 160 次明细]({date}_eval100_all.csv) · [验收定义](../../docs/05_Evaluation.md) · "
                  + " · ".join(f"[第{i}遍记录](../traces/{run[0].batch.name}/)" for i, run in enumerate(core, 1)), "",
                  "## 基础 100 条与历史基线", "",
                  f"{baseline} 的产品提交为 `{product[1]}`，评测归档提交为 `{archive[:7]}`。原始判定与本轮基础 100 条同用例、同分母比较。待复核不计通过。"
                  + "追加的核心复测另行汇总，避免改变六类场景的权重。", ""])
    def delta(m):
        oldv, newv = historical[m.key].value, first[m.key].value
        if oldv is None or newv is None:
            return "—"
        return f"{newv-oldv:+.1f} 个百分点" if m.unit == "%" else f"{newv-oldv:+.2f} 秒"
    table(lines, ["指标", "门槛", f"{baseline} 基础 100", f"{date} 基础 100", "变化", "本轮判定"],
          [(m.title, m.threshold(), value(m, historical[m.key]), value(m, first[m.key]), delta(m),
            status(m, first[m.key].value)) for m in METRICS])
    old_failed = [m.title for m in METRICS if m.passed(historical[m.key].value) is False]
    lines.extend([f"历史批次有 {len(old_failed)} 项未达门槛，包括{'、'.join(old_failed)}。"
                  + "R01 只统计预期应产生新合格卡片的用例，R02 核对预期无法推荐的业务原因。R03 是等待补充的中间结果，"
                  + "若预设步骤走完仍未完成原目标，按原目标计失败。R04 按出现故障的用例计数，同时保留在原目标分母中。", ""])
    table(lines, ["场景类别", "历史通过", "本轮基础通过", "核心第 1 遍", "核心第 2 遍", "核心第 3 遍", "三遍平均"],
          [category_row(sheet, old, base, core) for sheet in dict.fromkeys(c["sheet"] for c in DATASET.values())])
    lines.extend(["## 30 条核心用例的三遍稳定性", "",
                  "普通指标按每遍单独计算后取三遍等权算术平均。五条红线逐次核查，任一遍出现一次即否决。"
                  + "全 160 次列是全部实际运行的合并值，仅供观察。", ""])
    table(lines, ["指标", "门槛", "第 1 遍 · 30 条", "第 2 遍 · 30 条", "第 3 遍 · 30 条", "三遍平均", "核心判定", "全 160 次合并"],
          [(m.title, m.threshold(), *(value(m, p[m.key]) for p in reps),
            "任一遍否决" if m.key == "redline" else value(m, avg[m.key]),
            status(m, max(p[m.key].value for p in reps)) if m.key == "redline" else status(m, avg[m.key].value),
            value(m, pooled[m.key])) for m in METRICS])
    lines.extend(["### 每条核心用例", "",
                  "各遍链接指向当次结果和用户可见回复。3/3 代表三次均通过，0/3 包括三次均未完成验收目标的用例。", ""])
    table(lines, ["编号", "第 1 遍", "第 2 遍", "第 3 遍", "通过遍数", "触发红线的遍次"],
          [(cid, *(f"[{LABEL[r.verdict]}]({r.link()})" for r in runs),
            f"{sum(r.verdict == 'pass' for r in runs)}/3",
            "、".join(f"第{r.repeat}遍 {'、'.join(r.grade['redlines'])}" for r in runs if r.grade["redlines"]) or "无")
           for cid, runs in by_core.items()])
    lines.extend(["## 推荐可信度红线", ""])
    table(lines, ["红线 · 每条每次运行同类计一次", "历史 100", "基础 100", "核心第 1 遍", "核心第 2 遍", "核心第 3 遍", "全 160 次", "涉及的本轮运行"],
          [(f"{key} {title}", *(sum(key in r.grade["redlines"] for r in group) for group in (old, base, *core, allruns)),
            "、".join(f"[{r.cid} 第{r.repeat}遍]({r.link()})" for r in allruns if key in r.grade["redlines"]) or "无")
           for key, title in REDLINES.items()])
    lines.extend(["**一票否决结论：" + ("未通过" if red else "五条均为零") + "。**", ""])
    efficiency(lines, old, base, core, allruns)
    layouts(lines, allruns)
    issues(lines, base, allruns, byid, previous_workbook)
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


def category_row(sheet, old, base, core):
    counts = []
    for runs in [old, base, *core]:
        group = [r for r in runs if DATASET[r.cid]["sheet"] == sheet]
        counts.append(Stat.ratio(sum(r.verdict == "pass" for r in group), len(group)))
    vals = [stat.value for stat in counts[2:]]
    avg = f"{mean(vals):.1f}%" if all(v is not None for v in vals) else "无适用项"
    return (sheet, *(value(METRICS[0], stat) for stat in counts), avg)


def efficiency(lines, old, base, core, allruns):
    lines.extend(["## 执行时间与实际用量", "",
                  "单次处理使用每次页面操作从开始到完成的耗时，含重试，不含等待用户。无结束记录的 HTTP 故障使用执行器实测耗时。"
                  + "P50 为中位数，P95 用升序第 ⌈0.95×实际操作数⌉ 项。任务总耗时是各轮之和，未执行步骤不占操作分母。", ""])
    groups = [("历史基础", old), ("本轮基础", base), *[(f"核心第 {i} 遍", group) for i, group in enumerate(core, 1)],
              ("本轮全部", allruns)]
    counts = []
    billing = []
    for name, rows in groups:
        elapsed = [s for r in rows for s in times(r)]
        calls = usage(rows)
        retry = sum((t.get("trace") or {}).get("transient_retry_count", 0) for r in rows for t in r.turns)
        counts.append((name, len(rows), len(elapsed), f"{sum(elapsed):,.2f}", f"{sum(elapsed)/len(rows):.2f}",
                       calls["calls"], f"{calls['calls']/len(rows):.2f}", retry, calls["rate_limited"]))
        low, high = calls["low"], calls["high"]
        billing.append((name, f"{calls['ordinary']:,}", f"{calls['cached']:,}", f"{calls['unsplit']:,}", f"{calls['out']:,}",
                        f"{calls['missing']}/{calls['calls']}", fmt_range(low, high, 4),
                        fmt_range(low*FX, high*FX, 2), fmt_range(low/len(rows), high/len(rows), 4)))
    table(lines, ["范围", "运行数", "实际操作数", "累计处理秒数", "每次任务平均秒数", "模型调用", "每任务平均调用",
                  "瞬时故障自动重试", "HTTP 429 次数"], counts)
    causes = defaultdict(list)
    for row in allruns:
        for t in row.turns:
            resp = t["response"] or {}
            if t["http_status"] == 200 and resp and resp.get("response_kind") != "execution_error":
                continue
            reason = (t.get("trace") or {}).get("stop_reason")
            statuses = [call["status"] for call in t["api_calls"]]
            if reason == "gate_exhausted":
                label = "发布校验多次打回，修正次数已用尽"
            elif reason == "model_error" and 401 in statuses:
                label = "模型接口拒绝认证（HTTP 401）"
            elif reason == "timeout":
                label = "单轮处理超时"
            else:
                label = "其他执行故障"
            causes[label].append(f"[{row.cid} 第{row.repeat}遍第{t['index']}轮]({row.link()})")
    if causes:
        table(lines, ["R04 最终停止原因", "实际操作次数", "涉及的运行及轮次"],
              [(reason, len(instances), "、".join(instances)) for reason, instances in causes.items()])
    table(lines, ["范围", "普通输入", "缓存输入", "已知输入未拆分", "输出", "用量不全／调用数", "已知部分美元",
                  "约合人民币元", "已知部分每任务美元"], billing)
    u = usage(allruns)
    core_calls = [usage(run) for run in core]
    n = len(core[0])
    avg_calls = mean(c["calls"] / n for c in core_calls)
    avg_low = mean(c["low"] / n for c in core_calls)
    avg_high = mean(c["high"] / n for c in core_calls)
    incomplete = sum(c["incomplete"] for c in core_calls)
    lines.extend([f"核心用例三遍等权平均每任务调用 {avg_calls:.2f} 次。已知部分三遍平均每任务 "
                  + f"{fmt_range(avg_low, avg_high, 4)} 美元，约合人民币 {fmt_range(avg_low*FX, avg_high*FX, 3)} 元。"
                  + (f"有 {incomplete} 次缺少输入或输出用量，实际总费用与均费以账单为准。" if incomplete else ""), ""])
    ref = ("实际均费无法判定；部分调用未回传完整用量" if u["incomplete"] else
           "已知用量对应的均费区间跨过参考线" if u["low"]/len(allruns) <= Decimal(".15") < u["high"]/len(allruns) else
           "已知用量对应的均费在参考线以内" if u["high"]/len(allruns) <= Decimal(".15") else "超过参考线")
    lines.extend([f"每百万普通输入、缓存输入、输出分别按 2、0.10、10 美元计价，按验收预算换算 0.15 美元约合 1.10 元人民币。"
                  + f"本轮有 {u['unknown']} 次已知输入数量但未拆分缓存，按两档单价列范围；有 {u['incomplete']} 次缺少输入或输出总量。"
                  + f"表中金额仅覆盖已回传的部分。单任务平均费用参考线为 0.15 美元，本轮{ref}。", ""])


def layouts(lines, rows):
    lines.extend(["## 当前批次对比的桌面布局", "",
                  "在 1280×800 视口重放当次发布的真实对比表，并测量表格和浮窗。", ""])
    records = []
    for row in rows:
        saved = row.batch / row.cid / "layout.json"
        if row.cid not in {"C069", "C070"} and not saved.exists():
            continue
        compare_turns = [t["index"] for t in row.turns if (t.get("response") or {}).get("comparison_table")]
        layout = read(saved) if saved.exists() else {}
        if layout:
            require(layout["source_result_sha256"] == row.audit["result_sha256"], "layout source mismatch")
        if not compare_turns:
            require(not layout.get("measured"), "measured layout without a published comparison")
            records.append((f"[{row.cid} 第{row.repeat}遍]({row.link()})", "未发布，无对比布局可测", "—", "—", "—"))
            continue
        require(layout.get("measured"), f"{row.cid} 第{row.repeat}遍缺少已发布对比表的布局测量")
        panel, tab = layout["panel"], layout["table"]
        round_label = "、".join(map(str, compare_turns))
        records.append((f"[{row.cid} 第{row.repeat}遍第{round_label}轮]({row.link('layout.json')})", layout["rendered_column_count"],
                        f"{panel['boundingWidth']} px", f"{tab['scrollWidth']} / {tab['clientWidth']} px",
                        "通过" if layout["pass"] and layout["zero_horizontal_scroll"] else "未通过"))
    table(lines, ["本轮证据", "列数", "浮窗宽度", "表格内容／可视宽度", "零横向滚动"], records)


def issues(lines, base, allruns, byid, previous_workbook):
    lines.extend(["## 与历史用例判定的变化", ""])
    changes = [(r.cid, LABEL[byid[r.cid].verdict], LABEL[r.verdict]) for r in base if r.verdict != byid[r.cid].verdict]
    table(lines, ["上次 → 本次", "条数", "基础用例编号"],
          [(f"{before} → {after}", len(group), "、".join(group))
           for before, after in sorted({(b, a) for _, b, a in changes})
           for group in [[cid for cid, b, a in changes if b == before and a == after]]]
          or [("没有变化", "0", "—")])
    workbook_changes = [r for r in base if any(DATASET[r.cid][k] != previous_workbook[r.cid][k]
                        for k in ("expected", "review"))]
    if workbook_changes:
        lines.extend(["### 验收口径变更", "",
                      "以下用例的工作簿预期或审核要求已调整。表中保留原批正式判定，整案转为通过不能单独归功于产品修复。", ""])
        table(lines, ["用例", "旧版工作簿预期", "本版工作簿预期", "历史 → 本轮首遍", "本轮实际回复摘录"],
              [(f"[{r.cid}]({r.link()})", previous_workbook[r.cid]["expected"], DATASET[r.cid]["expected"],
                f"{LABEL[byid[r.cid].verdict]} → {LABEL[r.verdict]}", quote(r)) for r in workbook_changes])
    for title, selected in [
        ("同一口径下本轮首遍已通过", [r for r in base if byid[r.cid].verdict != "pass"
                                                          and r.verdict == "pass" and r not in workbook_changes]),
        ("历史与本轮首遍均未通过或待复核", [r for r in base if byid[r.cid].verdict != "pass" and r.verdict != "pass"])
    ]:
        lines.extend([f"### {title}", ""])
        table(lines, ["用例", "历史问题与记录", "本轮实际回复摘录", "本轮首次结论"],
              [(f"[{r.cid}]({r.link()})",
                f"{byid[r.cid].grade['issue']} [历史记录]({byid[r.cid].link()})", quote(r),
                LABEL[r.verdict] if r.verdict == "pass" else r.grade["issue"]) for r in selected]
              or [("—", "—", "没有符合此种变化的用例", "—")])
    lines.extend(["## 未通过与待复核的真实回复", "",
                  "每行保留当次问题、实际发布文字、初步归因及独立证据，按红线优先列示。", ""])
    flagged = [r for r in allruns if r.verdict != "pass"]
    flagged.sort(key=lambda r: (not bool(r.grade["redlines"]), r.cid, r.repeat))
    table(lines, ["用例／遍次", "判定", "用户操作", "AI 实际回复摘录", "问题", "初步归因"],
          [(f"[{r.cid} 第{r.repeat}遍]({r.link()})",
            ("一票否决 " + "、".join(r.grade["redlines"])) if r.grade["redlines"] else LABEL[r.verdict],
            reported_input(DATASET[r.cid]), quote(r), r.grade["issue"], r.grade["cause"]) for r in flagged]
          or [("—", "—", "—", "—", "本批无未通过或待复核运行", "—")])
    minors = [r for r in allruns if r.verdict == "pass" and r.audit.get("minor")]
    if minors:
        lines.extend(["### 已通过用例中的体验问题", "",
                      "以下用例完成了验收目标，表内问题未计为失败。逐例事实复核备注也保存在 CSV 中。", ""])
        table(lines, ["用例／遍次", "用户所见文字", "待改善之处"],
              [(f"[{r.cid} 第{r.repeat}遍]({r.link()})", quote(r), review_note(r) or r.grade["issue"]) for r in minors])


def sample_turns(lines, row):
    for t in row.turns:
        lines.extend([f"**第 {t['index']} 轮**", "",
                      "<blockquote>" + "<br>\n".join(escape(s) for s in (
                          t["page_text"] or "此轮未收到页面回复。").splitlines()) + "</blockquote>", ""])
    for step in row.result["not_executed"]:
        lines.extend([f"第 {step['index']} 步未执行。", ""])


def samples(lines, allruns):
    latest = {r.cid: r for r in allruns}
    lines.extend(["## 产品经理评审 · 四类真实页面", "",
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
