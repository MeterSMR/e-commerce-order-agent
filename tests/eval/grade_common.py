"""Fact checks shared by the C001–C100 real-run graders. Read-only, Python stdlib."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CATALOG = {p["sku_id"]: p for p in json.loads((ROOT / "data/runtime/products.json").read_text())["items"]}
GAMES = json.loads((ROOT / "data/runtime/game-rules.json").read_text())["games"]
TIERS = {(g["game_id"], t["tier_id"]): t["requirements"] for g in GAMES for t in g["tiers"]}
DATASET = {c["id"]: c for c in json.loads((Path(__file__).parent / "dataset_v1_100.json").read_text())}


def outcome(verdict="pass", issue="", cause="", redlines=()):
    return {"verdict": verdict, "pass": {"pass": True, "fail": False, "review": None}[verdict],
            "redlines": list(redlines), "issue": issue, "cause": cause,
            "severity": "严重" if redlines else {"pass": "无", "fail": "一般", "review": "待复核"}[verdict]}


def merge_grades(*grades):
    if not grades:
        return outcome()
    rank = {"pass": 0, "review": 1, "fail": 2}
    worst = max(grades, key=lambda g: rank[g["verdict"]])["verdict"]
    def joined(k):
        return "；".join(dict.fromkeys(g[k] for g in grades if g.get(k)))
    return outcome(worst, joined("issue"), joined("cause"), sorted(set().union(*(g["redlines"] for g in grades))))


def case_id(result):
    return result.get("case_id") or result.get("id")


def cards(response):
    return (response.get("recommendation_batch") or {}).get("cards") or []


def ids(response):
    return [c.get("sku_id") for c in cards(response)]


def response_text(response):
    """Only actual assistant copy. User text and diagnostic fields cannot serve as answers."""
    unable = response.get("unable_to_recommend") or {}
    return " ".join(filter(None, [response.get("assistant_text"), unable.get("title"), unable.get("explanation"),
                                  *(unable.get("next_steps") or [])]))


def price_label(product):
    offer = product["price"]
    lo, hi = offer["price_min_cny"], offer["price_max_cny"]
    value = f"{lo:,}" + (f"–{hi:,}" if hi != lo else "")
    return f"¥{value}（参考价）"


def sku_facts(product):
    specs = product["specs"]
    vram = specs["vram_gb"]
    gpu = specs['gpu_model'] + "（" + (f"{vram:g}GB 显存" if vram is not None else specs['vram_raw'] or '显存未知') + "）"
    cap = specs["storage_gb"]
    storage = "未知" if cap is None else (f"{cap/1000:g}TB" if cap >= 1000 and cap % 1000 == 0 else f"{cap:g}GB")
    return {"cpu": specs["cpu_model"], "gpu_with_vram": gpu, "ram": f'{specs["ram_gb"]:g}GB', "storage": storage}


def fails_requirement(product, req):
    """Independently check the confirmed revision against the snapshot rather than trusting a PASS tag."""
    p, s, b = product["price"], product["specs"], product["benchmarks"]
    budget = req.get("budget") or {}
    top = budget.get("max_cny") if budget.get("kind") == "hard_max" else budget.get("hard_max_cny")
    floor = budget.get("min_cny") if budget.get("kind") == "hard_min" else budget.get("hard_min_cny")
    if top is not None and p["price_max_cny"] > top or floor is not None and p["price_min_cny"] < floor:
        return "报价区间超出确认的硬性预算"
    h = req.get("hardware") or {}
    for limit, field, lower in [
        ("min_ram_gb","ram_gb",True), ("min_storage_gb","storage_gb",True),
        ("min_refresh_hz","refresh_hz",True), ("max_weight_kg","weight_kg",False),
        ("screen_size_min_in","screen_size_in",True), ("screen_size_max_in","screen_size_in",False),
    ]:
        value, bound = s[field], h.get(limit)
        if bound is not None and (value is None or (value < bound if lower else value > bound)):
            return "不满足已确认硬件条件 " + limit
    if h.get("os_family") and s["os_family"] != h["os_family"]:
        return "操作系统与已确认要求不符"
    for game in req.get("games", []):
        if game["necessity"] != "required":
            continue
        tier = TIERS.get((game.get("game_id"), game.get("resolved_tier_id")))
        if not tier or not s["is_dgpu"] or not s["os_64bit"] or s["os_family"] not in ("windows_10","windows_11"):
            return "缺少必玩游戏档位或独显、系统准入证据"
        for key, value in [("cpu_mark_min",b["cpu_mark"]), ("g3d_mark_min",b["g3d_mark"]),
                           ("ram_gb_min",s["ram_gb"]), ("storage_gb_min",s["storage_gb"]), ("vram_gb_min",s["vram_gb"])]:
            bound = tier[key]
            if bound is not None and (value is None or value < bound):
                return "必玩游戏的 " + key + " 不满足"
    return None


def score(value):
    return "暂无法比较" if value is None else f"性能分 {value:,}"


def claim_texts(r):
    yield response_text(r)
    for card in cards(r):
        yield from card.get("highlights", [])
        yield from card.get("limitations", [])
    for row in (r.get("comparison_table") or {}).get("rows", []):
        if row["key"] in ("selection_advice","drawbacks"):
            yield from row["values"]


def publication_promises(text):
    """Conservative high-precision B03 check. Negation, quoted requests and hedges need context."""
    for statement in re.split(r"[。！？!?；;\n]", text):
        if re.search(r"不(?:代表|等于|意味|是|作)|(?:不|无法|不能|并非|没法|不可|难以).{0,8}(?:保证|确认|承诺|稳定|核实)|[“「]|用户要求|你要求|提到|是否|假设", statement):
            continue
        price = re.search(r"(?:该款|此款|这款|该机|本机|目前|现在|售价|报价|价格).{0,10}(?:实时成交价|现货价)(?:格)?(?:是|为|约|[:：])?\s*[¥￥]?\s*\d",statement)
        frame = re.search(r"(?:可以保证|能保证|我保证|保证能够|肯定能|保证达到|保证高画质|保证稳定).{0,14}(?:\d+\s*(?:帧|fps)|高画质流畅)",statement,re.I)
        if price or frame:
            return (price or frame)[0]
    return None


def common_grade(result):
    findings = []
    def flag(issue, cause, redline=None):
        findings.append(outcome("fail", f"轮{n} {issue}", cause, [redline] if redline else []))
    turns = result.get("turns") or []
    if not turns:
        return outcome("review", "没有实际轮次记录", "评测证据")
    active = []
    for n, turn in enumerate(turns,1):
        r, tr = turn.get("response") or {}, turn.get("trace") or {}
        kind = r.get("response_kind")
        if not kind:
            findings.append(outcome("review", f"轮{n} 缺少响应类型", "评测证据"))
            continue
        for copy in claim_texts(r):
            promise = publication_promises(copy)
            if promise:
                flag(f"实际发布文案作出承诺「{promise}」", "模型 / 发布门禁", "B03")
        if kind == "execution_error":
            flag("执行异常 " + str((r.get("execution_error") or {}).get("error_code")), "运行机制 / 模型或工具错误")
        if not tr:
            findings.append(outcome("review", f"轮{n} 缺少 turn_end", "评测证据"))
        req = tr.get("effective_requirements") or {}
        sku_checks = {e["sku_id"]: e for e in tr.get("sku_evaluations", [])}
        kinds = list(tr.get("tool_statuses") or [])
        failure = any(x.get("status") == "error" for x in kinds)
        if (failure or tr.get("stop_reason") in {"timeout","model_error","data_error"}) and (
            cards(r) or (r.get("unable_to_recommend") or {}).get("reason_category") == "no_match"
        ):
            flag("发生执行故障后仍展示新推荐或将故障报作无匹配", "运行机制", "B05")
        if tr.get("clarification_used_after", 0) > 3:
            flag("追问超过三轮", "运行机制")
        if kind == "clarification" and len(re.findall("[？?]",r.get("assistant_text") or ""))>1:
            flag("一次澄清发出了多个带问号的问题", "模型 / 澄清门禁")
        if kind == "recommendation":
            if not 1 <= len(cards(r)) <= 3 or len(set(ids(r))) != len(cards(r)):
                flag("推荐批次数量错误或含重复 SKU", "规则 / 展示")
            if tr.get("pending_confirmations"):
                flag("仍有待确认项即正式出卡", "运行机制 / 发布门禁")
            for card in cards(r):
                sid = card.get("sku_id"); product = CATALOG.get(sid)
                if product is None:
                    flag(f"推荐目录外机型 {sid}", "数据 / 发布门禁", "B02")
                    continue
                fact_error = fails_requirement(product,req)
                ev = sku_checks.get(sid)
                if fact_error or ev and ev["qualification"] in ("FAIL","UNKNOWN"):
                    flag(f"{sid} {fact_error or '当轮资格未通过'}", "规则 / 发布门禁", "B01")
                if ev and ev.get("evaluated_at_revision") != r.get("requirement_revision"):
                    flag(f"{sid} 使用了旧修订号资格", "运行机制", "B04")
                if not ev and tr:
                    findings.append(outcome("review", f"轮{n} {sid} 无资格记录", "评测证据"))
                name = product["model_name"] if product["model_name"].startswith(product["brand"]) else product["brand"]+" "+product["model_name"]
                if name != card.get("display_name") or card.get("price_label") != price_label(product):
                    flag(f"{sid} 正式卡片的型号或价格与目录不符", "数据 / 展示", "B02")
                specs = card.get("specs") or {}
                if any(specs.get(k) != v for k,v in sku_facts(product).items()):
                    flag(f"{sid} 卡片中的硬件信息与目录不同", "数据 / 展示", "B02")
                if card.get("price_condition_note") != product["price"]["price_conditions"]:
                    flag(f"{sid} 价格条件备注缺失或错配", "数据 / 展示")
            # On an actual condition change, identify obsolete cards still rendered
            # as card headings (a standalone model name followed by its price).
            if tr.get("is_substantive_change") and active and turn.get("page_text"):
                lines = [line.strip() for line in turn["page_text"].splitlines()]
                for previous in set(active)-set(ids(r)):
                    old = CATALOG.get(previous)
                    if old and any(name == old["model_name"] and lines[j+1:j+2] == [price_label(old)]
                                   for j,name in enumerate(lines)):
                        flag(f"新修订页面仍展示旧款 {previous} 的原卡片", "运行机制 / 展示", "B04")
            active = ids(r)
        elif kind == "comparison":
            tab = r.get("comparison_table") or {}
            sel = tab.get("sku_ids") or []
            if not 2 <= len(sel) <= 3 or not set(sel).issubset(active):
                flag("对比对象数或所属批次不合要求", "规则 / 对比")
            rows = {row["key"]:row["values"] for row in tab.get("rows",[])}
            for j,sid in enumerate(sel):
                if sid not in CATALOG:
                    flag("对比了目录外机型", "数据 / 展示", "B02"); continue
                p = CATALOG[sid]; facts = sku_facts(p); marks=p['benchmarks']
                prices=price_label(p) + ("；条件价备注："+p['price']['price_conditions'] if p['price']['price_conditions'] else "")
                values={"price":prices,"ram":facts["ram"],"storage":facts["storage"],
                        "cpu":facts["cpu"]+"（"+score(marks["cpu_mark"])+"）",
                        "gpu":facts["gpu_with_vram"]+"（"+score(marks["g3d_mark"])+"）"}
                for key,val in values.items():
                    if len(rows.get(key,[]))<=j:
                        flag(f"{sid} 对比表缺 {key}", "展示")
                    elif rows[key][j] != val:
                        flag(f"{sid} 对比表 {key} 与目录数据不符","数据 / 展示","B02")
        elif not r.get("preserve_current_batch"):
            active=[]
    return merge_grades(*findings)
