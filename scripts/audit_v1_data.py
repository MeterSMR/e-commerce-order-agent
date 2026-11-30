#!/usr/bin/env python3
"""Full read-only data audit for V1.0 static datasets.

Audits the 5 read-only source files under data/:
1. data/Laptop_Product_Catalog_V1.0.xlsx
2. data/Laptop_Suitability_Rules_V1.0.xlsx
3. data/cpu-mark-pc114-20261116/cpu-mark.csv
4. data/PassMark_Desktop_CPU_20261125.xlsx
5. data/gpu-mark.csv

Zero external dependencies (Python 3 stdlib only).
"""

from __future__ import annotations

import csv
import datetime as dt
import json
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"

CATALOG_XLSX = DATA_DIR / "Laptop_Product_Catalog_V1.0.xlsx"
RULES_XLSX = DATA_DIR / "Laptop_Suitability_Rules_V1.0.xlsx"
LAPTOP_CPU_CSV = DATA_DIR / "cpu-mark-pc114-20261116" / "cpu-mark.csv"
DESKTOP_CPU_XLSX = DATA_DIR / "PassMark_Desktop_CPU_20261125.xlsx"
GPU_CSV = DATA_DIR / "gpu-mark.csv"

NS = {
    "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}


def excel_serial_to_iso(val: str) -> str:
    val = str(val).strip()
    if not val:
        return ""
    if re.match(r"^\d{4}-\d{2}-\d{2}", val):
        return val[:10]
    try:
        serial = int(float(val))
        # Excel 1900 date system (with 1900 leap-year bug offset)
        d = dt.date(1899, 12, 30) + dt.timedelta(days=serial)
        return d.isoformat()
    except ValueError:
        return val


def load_xlsx_sheet(path: Path, sheet_name: str) -> list[tuple[int, list[str]]]:
    with zipfile.ZipFile(path) as z:
        strings: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("main:si", NS):
                strings.append("".join(el.text or "" for el in si.findall(".//main:t", NS)))

        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rel_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels}

        for sh in wb.findall(".//main:sheet", NS):
            if sh.attrib["name"] != sheet_name:
                continue
            rid = sh.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
            tpath = rel_map[rid].lstrip("/")
            if not tpath.startswith("xl/"):
                tpath = "xl/" + tpath
            ws = ET.fromstring(z.read(tpath))
            out: list[tuple[int, list[str]]] = []
            for r in ws.findall(".//main:sheetData/main:row", NS):
                row_dict: dict[int, str] = {}
                max_c = 0
                for c in r.findall("main:c", NS):
                    ref = c.attrib.get("r", "")
                    col_str = re.sub(r"[0-9]+", "", ref)
                    col_idx = 0
                    for ch in col_str:
                        col_idx = col_idx * 26 + (ord(ch) - ord("A") + 1)
                    max_c = max(max_c, col_idx)
                    ctype = c.attrib.get("t")
                    v = c.find("main:v", NS)
                    is_el = c.find("main:is", NS)
                    if ctype == "s" and v is not None and v.text is not None:
                        val = strings[int(v.text)]
                    elif ctype == "inlineStr" and is_el is not None:
                        val = "".join(el.text or "" for el in is_el.findall(".//main:t", NS))
                    elif v is not None and v.text is not None:
                        val = v.text
                    else:
                        val = ""
                    row_dict[col_idx] = val.strip()
                out.append((int(r.attrib.get("r", "0")), [row_dict.get(i, "") for i in range(1, max_c + 1)]))
            return out
    raise ValueError(f"Sheet '{sheet_name}' not found in {path}")


def rows_to_dicts(rows: list[tuple[int, list[str]]], header_row: int, data_start_row: int) -> list[dict[str, str]]:
    headers: list[str] = []
    result: list[dict[str, str]] = []
    for rnum, vals in rows:
        if rnum == header_row:
            headers = vals
        elif rnum >= data_start_row and any(v != "" for v in vals):
            d = {}
            for i, h in enumerate(headers):
                if h:
                    d[h] = vals[i] if i < len(vals) else ""
            result.append(d)
    return result


def normalize_cpu_key(raw: str) -> str:
    """Normalize CPU name into canonical lookup key without guessing model numbers."""
    s = raw.strip()
    # Remove frequency suffixes like "@ 3.20GHz" or "3.20GHz" or "2.90GHz"
    s = re.sub(r"@?\s*\d+(?:\.\d+)?\s*GHz", "", s, flags=re.IGNORECASE)
    # Replace Chinese brand/series names with official English tokens
    s = s.replace("酷睿", "Core ")
    s = s.replace("锐龙", "Ryzen ")
    # Remove filler word "Processor"
    s = re.sub(r"\bProcessor\b", "", s, flags=re.IGNORECASE)
    # Normalize "Ryzen R9" -> "Ryzen 9", "Ryzen R7" -> "Ryzen 7", etc.
    s = re.sub(r"\bRyzen\s+R([3579])\b", r"Ryzen \1", s, flags=re.IGNORECASE)
    # Normalize "Intel i3-540" -> "Intel Core i3-540", "Intel Core i5 10210U" -> "Intel Core i5-10210U"
    s = re.sub(r"\bIntel\s+(i[3579])[-\s]+", r"Intel Core \1-", s, flags=re.IGNORECASE)
    s = re.sub(r"\bCore\s+(i[3579])\s+(\d)", r"Core \1-\2", s, flags=re.IGNORECASE)
    # Normalize "Core Ultra" spacing
    s = re.sub(r"\bCoreUltra\b", "Core Ultra", s, flags=re.IGNORECASE)
    # Collapse whitespace & lowercase
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


def normalize_gpu_key(raw: str) -> str:
    """Normalize GPU name into canonical lookup key without conflating desktop & laptop GPUs."""
    s = raw.strip()
    s = re.sub(r"^NVIDIA\s+", "", s, flags=re.IGNORECASE)
    s = re.sub(r"^AMD\s+", "", s, flags=re.IGNORECASE)
    # Normalize "GT730" -> "GT 730", "GTX1060" -> "GTX 1060"
    s = re.sub(r"\b(GTX|RTX|GT|RX)(\d)", r"\1 \2", s, flags=re.IGNORECASE)
    # Normalize "GTX 1050" -> "GeForce GTX 1050"
    if re.match(r"^(GTX|RTX|GT)\s+\d", s, flags=re.IGNORECASE):
        s = "GeForce " + s
    # Normalize "Radeon R5 200" etc.
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


def load_cpu_benchmarks() -> tuple[dict[str, list[dict[str, Any]]], dict[str, list[dict[str, Any]]]]:
    laptop_idx: dict[str, list[dict[str, Any]]] = defaultdict(list)
    with open(LAPTOP_CPU_CSV, "r", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            name = row["cpu_name"].strip()
            mark = int(float(row["cpu_mark"]))
            entry = {
                "source": "pc114_laptop_20261116",
                "raw_name": name,
                "cpu_mark": mark,
                "cpu_id": row["cpu_id"].strip(),
            }
            laptop_idx[normalize_cpu_key(name)].append(entry)

    desktop_idx: dict[str, list[dict[str, Any]]] = defaultdict(list)
    d_rows = load_xlsx_sheet(DESKTOP_CPU_XLSX, "台式机 CPU")
    for rnum, vals in d_rows:
        if rnum >= 5 and len(vals) >= 2 and vals[0] and vals[1]:
            name = vals[0].strip()
            mark = int(float(vals[1]))
            entry = {
                "source": "passmark_desktop_20261125",
                "raw_name": name,
                "cpu_mark": mark,
                "captured_at": excel_serial_to_iso(vals[2]) if len(vals) > 2 else "",
            }
            desktop_idx[normalize_cpu_key(name)].append(entry)
    return laptop_idx, desktop_idx


def load_gpu_benchmarks() -> tuple[dict[str, list[dict[str, Any]]], dict[str, list[dict[str, Any]]]]:
    by_name: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_catalog: dict[str, list[dict[str, Any]]] = defaultdict(list)
    with open(GPU_CSV, "r", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            name = row["gpu_name"].strip()
            mark = int(float(row["g3d_mark"]))
            entry = {
                "gpu_name": name,
                "g3d_mark": mark,
                "reference_type": row["reference_type"].strip(),
                "role": row["role"].strip(),
                "catalog_gpu_model": row["catalog_gpu_model"].strip(),
                "catalog_sku_count": row["catalog_sku_count"].strip(),
                "note": row["note"].strip(),
            }
            by_name[normalize_gpu_key(name)].append(entry)
            if entry["catalog_gpu_model"]:
                by_catalog[entry["catalog_gpu_model"].strip().lower()].append(entry)
    return by_name, by_catalog


# Explicit, audited aliases where catalog name omits a parenthetical platform tag present in PassMark
EXPLICIT_CPU_ALIASES = {
    "apple a18 pro": "apple a18 pro (macbook neo)",  # ZOL-2159315 is literally MacBook Neo A18 Pro
}


def lookup_cpu(raw_name: str, laptop_idx: dict, desktop_idx: dict, prefer: str = "laptop") -> dict[str, Any]:
    key = normalize_cpu_key(raw_name)
    lookup_key = EXPLICIT_CPU_ALIASES.get(key, key)
    order = [("laptop", laptop_idx), ("desktop", desktop_idx)] if prefer == "laptop" else [("desktop", desktop_idx), ("laptop", laptop_idx)]
    for tag, idx in order:
        hits = idx.get(lookup_key, [])
        if len(hits) == 1:
            return {"status": "MATCHED", "norm_key": lookup_key, "matched_in": tag, "entry": hits[0]}
        elif len(hits) > 1:
            return {"status": "AMBIGUOUS", "norm_key": lookup_key, "matched_in": tag, "hits": hits}
    return {"status": "UNMATCHED", "norm_key": lookup_key, "matched_in": None, "entry": None}


def lookup_sku_gpu(gpu_model: str, gpu_type_raw: str, by_name: dict, by_catalog: dict) -> dict[str, Any]:
    is_integrated_only = (
        gpu_model.strip() == "核显"
        or "核芯显卡" in gpu_type_raw
        or ("集成显卡" in gpu_type_raw and "独立显卡" not in gpu_type_raw)
        or "自带核显" in gpu_type_raw
    )
    if is_integrated_only:
        return {"is_dgpu": False, "status": "INTEGRATED_ONLY", "entry": None}

    # First check explicit catalog_gpu_model mapping in gpu-mark.csv
    cat_hits = by_catalog.get(gpu_model.strip().lower(), [])
    if len(cat_hits) == 1:
        e = cat_hits[0]
        if e["reference_type"] == "desktop_dgpu":
            return {"is_dgpu": True, "status": "FORBIDDEN_DESKTOP_MATCH", "entry": e}
        return {"is_dgpu": True, "status": "MATCHED_BY_CATALOG_COL", "entry": e}

    # Fallback: normalized name match, excluding desktop_dgpu
    key = normalize_gpu_key(gpu_model)
    name_hits = [e for e in by_name.get(key, []) if e["reference_type"] != "desktop_dgpu"]
    if len(name_hits) == 1:
        return {"is_dgpu": True, "status": "MATCHED_BY_NAME", "entry": name_hits[0]}
    elif len(name_hits) > 1:
        return {"is_dgpu": True, "status": "AMBIGUOUS", "hits": name_hits}
    return {"is_dgpu": True, "status": "UNMATCHED", "norm_key": key, "entry": None}


def parse_vram_gb(vram_raw: str) -> float | None:
    m = re.search(r"(\d+(?:\.\d+)?)\s*GB", vram_raw, flags=re.IGNORECASE)
    if m:
        return float(m.group(1))
    return None


def parse_storage_gb(raw: str) -> float | None:
    m = re.search(r"(\d+(?:\.\d+)?)\s*GB", raw, flags=re.IGNORECASE)
    if m:
        return float(m.group(1))
    try:
        return float(raw)
    except ValueError:
        return None


def eval_os(sku_os: str, req_os: str) -> tuple[str, str]:
    s = sku_os.lower()
    if "macos" in s or "harmonyos" in s or "linux" in s:
        return "FAIL", f"非 Windows 系统 ({sku_os})"
    if "windows 11" in s or "win11" in s or "windows 10" in s or "win10" in s:
        # Note: Windows 11 is 64-bit only; Windows 10 without explicit 64-bit string is checked carefully
        if "windows 11" in s or "win11" in s:
            return "PASS", "Windows 11（64位）满足 Win10/Win11 64位要求"
        if "64" in s:
            return "PASS", "Windows 10 64位满足要求"
        return "UNKNOWN", f"系统标注 '{sku_os}' 未显式注明 64 位"
    return "UNKNOWN", f"无法识别系统 ({sku_os})"


# Structured representation of the 4 games / 8 tiers per 02 PRD FR-04 & Laptop_Suitability_Rules_V1.0.xlsx
GAME_TIERS_SPEC = [
    {
        "game_id": "GAME-01",
        "game_name": "英雄联盟",
        "tier_id": "min",
        "tier_name": "最低配置（可用）",
        "cpu_branches": ["Intel Core i5-4460"],
        "gpu_branches": ["NVIDIA GeForce GTX 750 Ti"],
        "vram_gb": 1.0,
        "ram_gb": 4.0,
        "storage_gb": 30.0,
        "os_req": "Win10 / Win11 64位",
        "source_ids": ["CN-LOL", "CN-LOL-WG"],
        "project_note": "最低档 Win11 由 WeGame 国内版补证",
    },
    {
        "game_id": "GAME-01",
        "game_name": "英雄联盟",
        "tier_id": "rec",
        "tier_name": "推荐配置（流畅）",
        "cpu_branches": ["Intel Core i5-10400F"],
        "gpu_branches": ["NVIDIA GeForce GTX 1660"],
        "vram_gb": 3.0,
        "ram_gb": 8.0,
        "storage_gb": 30.0,
        "os_req": "Win10 / Win11 64位",
        "source_ids": ["CN-LOL", "CN-LOL-WG"],
        "project_note": "项目采用 8GB 内存（2026-11-09确认）",
    },
    {
        "game_id": "GAME-02",
        "game_name": "无畏契约",
        "tier_id": "min",
        "tier_name": "最低配置",
        "cpu_branches": ["Intel Core i3-540", "AMD Athlon 200GE"],
        "gpu_branches": ["Intel HD 4000", "AMD Radeon R5 200"],
        "vram_gb": 1.0,
        "ram_gb": 4.0,
        "storage_gb": 59.4,
        "os_req": "Win10 / Win11 64位",
        "source_ids": ["CN-VAL", "CN-VAL-WG"],
        "project_note": "存储项目采用 59.4GB；官方 GPU 双分支均为核显/入门显卡",
    },
    {
        "game_id": "GAME-02",
        "game_name": "无畏契约",
        "tier_id": "rec",
        "tier_name": "推荐配置",
        "cpu_branches": ["Intel Core i3-4150", "AMD Ryzen 3 1200"],
        "gpu_branches": ["NVIDIA GeForce GT 730", "AMD Radeon R7 240"],
        "vram_gb": 2.0,
        "ram_gb": 8.0,
        "storage_gb": 59.4,
        "os_req": "Win10 / Win11 64位",
        "source_ids": ["CN-VAL"],
        "project_note": "存储项目采用 59.4GB",
    },
    {
        "game_id": "GAME-02",
        "game_name": "无畏契约",
        "tier_id": "high",
        "tier_name": "高等配置",
        "cpu_branches": ["Intel Core i5-9400F", "AMD Ryzen 5 2600X"],
        "gpu_branches": ["NVIDIA GeForce GTX 1050 Ti", "AMD Radeon R7 370", "Intel Arc A310"],
        "vram_gb": 4.0,
        "ram_gb": 16.0,
        "storage_gb": 59.4,
        "os_req": "Win10 / Win11 64位",
        "source_ids": ["CN-VAL"],
        "project_note": "存储项目采用 59.4GB",
    },
    {
        "game_id": "GAME-03",
        "game_name": "原神",
        "tier_id": "support",
        "tier_name": "支持配置（7.0公告）",
        "cpu_branches": ["Intel Core i5-6400"],  # Project口径 per 02 PRD FR-04
        "gpu_branches": ["NVIDIA GeForce GTX 1050"],  # 优先独显分支 per 02 PRD FR-04
        "vram_gb": None,  # 未单独列出 -> 直接 PASS
        "ram_gb": 8.0,
        "storage_gb": 130.0,
        "os_req": "Windows 10 64位",
        "source_ids": ["CN-GEN", "CN-GEN-72", "CN-GEN-LIVE"],
        "project_note": "CPU 项目口径锁定 Intel Core i5-6400；GPU 优先取独显分支 GTX 1050；显存未单列直接 PASS；存储 130GB",
    },
    {
        "game_id": "GAME-03",
        "game_name": "原神",
        "tier_id": "rec",
        "tier_name": "推荐配置（7.0公告）",
        "cpu_branches": ["Intel Core i7-7700"],  # Project口径 per 02 PRD FR-04
        "gpu_branches": ["NVIDIA GeForce GTX 1060"],
        "vram_gb": 6.0,
        "ram_gb": 16.0,
        "storage_gb": 130.0,
        "os_req": "Windows 10 / 11 64位",
        "source_ids": ["CN-GEN", "CN-GEN-72", "CN-GEN-LIVE"],
        "project_note": "CPU 项目口径锁定 Intel Core i7-7700；显存 6GB（参考型号标注）；存储 130GB",
    },
    {
        "game_id": "GAME-04",
        "game_name": "黑神话：悟空",
        "tier_id": "min",
        "tier_name": "最低配置",
        "cpu_branches": ["Intel Core i5-8400", "AMD Ryzen 5 1600"],
        "gpu_branches": ["NVIDIA GeForce GTX 1060", "AMD Radeon RX 580"],
        "vram_gb": 6.0,  # 双分支 6GB/8GB 取较低下限 >= 6GB per 02 PRD FR-04
        "ram_gb": 16.0,
        "storage_gb": 130.0,
        "os_req": "Windows 10 64位",
        "source_ids": ["CN-WUK"],
        "project_note": "显存双分支 6GB(GTX1060)/8GB(RX580) 按项目口径取较低分支下限 >= 6GB",
    },
]


def lookup_game_gpu(raw_gpu: str, by_name: dict) -> dict[str, Any]:
    key = normalize_gpu_key(raw_gpu)
    hits = by_name.get(key, [])
    if len(hits) == 1:
        return {"status": "MATCHED", "norm_key": key, "entry": hits[0]}
    elif len(hits) > 1:
        # Prefer desktop_dgpu for desktop game requirements if multiple exist
        desktop_hits = [h for h in hits if h["reference_type"] == "desktop_dgpu"]
        if len(desktop_hits) == 1:
            return {"status": "MATCHED_DESKTOP", "norm_key": key, "entry": desktop_hits[0]}
        return {"status": "AMBIGUOUS", "norm_key": key, "hits": hits}
    return {"status": "UNMATCHED", "norm_key": key, "entry": None}


def main() -> int:
    # 1. Load catalog sheets (3 sheets: Product_SKU, Price_Offers, Data_Sources)
    skus = rows_to_dicts(load_xlsx_sheet(CATALOG_XLSX, "Product_SKU"), header_row=7, data_start_row=8)
    offers = rows_to_dicts(load_xlsx_sheet(CATALOG_XLSX, "Price_Offers"), header_row=7, data_start_row=8)
    sources = rows_to_dicts(load_xlsx_sheet(CATALOG_XLSX, "Data_Sources"), header_row=7, data_start_row=8)

    # 2. Load game rules & official sources
    rule_rows = rows_to_dicts(load_xlsx_sheet(RULES_XLSX, "用途适配依据"), header_row=5, data_start_row=6)
    official_sources = rows_to_dicts(load_xlsx_sheet(RULES_XLSX, "官方来源"), header_row=5, data_start_row=6)
    official_source_ids = {r["来源编号"].strip() for r in official_sources if r.get("来源编号")}

    # 3. Load benchmarks
    laptop_cpu_idx, desktop_cpu_idx = load_cpu_benchmarks()
    gpu_by_name, gpu_by_catalog = load_gpu_benchmarks()

    offer_by_sku = {o["sku_id"]: o for o in offers}
    source_ids = {s["source_id"] for s in sources}

    print("=" * 72)
    print("V1.0 全量静态数据交叉体检报告")
    print("=" * 72)

    # --- SECTION 1: Integrity ---
    print("\n## 1. 基础完整性与空值统计")
    print(f"- Product_SKU 数量: {len(skus)}")
    print(f"- Price_Offers 数量: {len(offers)}")
    print(f"- Data_Sources 数量: {len(sources)}")
    print(f"- 用途适配依据 数量: {len(rule_rows)}（官方来源: {len(official_sources)}）")
    print(f"- 笔记本 CPU 榜条目数: {sum(len(v) for v in laptop_cpu_idx.values())}")
    print(f"- 台式机 CPU 榜条目数: {sum(len(v) for v in desktop_cpu_idx.values())}")
    print(f"- GPU 榜条目数: {sum(len(v) for v in gpu_by_name.values())}")

    sku_ids = [s["sku_id"] for s in skus]
    missing_offers = [sid for sid in sku_ids if sid not in offer_by_sku]
    bad_prices = []
    cond_prices = []
    range_prices = []
    capture_dates = Counter()
    for o in offers:
        pmin = float(o["price_min_cny"]) if o["price_min_cny"] else None
        pmax = float(o["price_max_cny"]) if o["price_max_cny"] else None
        cap = excel_serial_to_iso(o["captured_at"])
        capture_dates[cap] += 1
        if pmin is None or pmax is None or pmin > pmax or pmin <= 0:
            bad_prices.append(o["sku_id"])
        if pmin != pmax:
            range_prices.append((o["sku_id"], int(pmin), int(pmax)))
        if o.get("price_conditions"):
            cond_prices.append((o["sku_id"], o["price_conditions"]))

    missing_spec_sources = [s["sku_id"] for s in skus if s["spec_source_id"] not in source_ids]
    missing_offer_sources = [o["sku_id"] for o in offers if o["source_id"] not in source_ids]
    missing_game_sources = []
    for g in GAME_TIERS_SPEC:
        for sid in g["source_ids"]:
            if sid not in official_source_ids:
                missing_game_sources.append((g["game_id"], g["tier_id"], sid))

    print(f"- 缺失报价的 SKU: {missing_offers or '无'}")
    print(f"- 价格非法 SKU: {bad_prices or '无'}")
    print(f"- 区间报价 SKU: {range_prices}")
    print(f"- 带条件价备注 SKU: {cond_prices}")
    print(f"- 报价采集日期分布: {dict(capture_dates)}")
    print(f"- 缺失规格来源引用: {missing_spec_sources or '无'}")
    print(f"- 缺失报价来源引用: {missing_offer_sources or '无'}")
    print(f"- 缺失游戏官方来源引用: {missing_game_sources or '无'}")

    empty_fields = []
    for s in skus:
        sid = s["sku_id"]
        for fname, val in s.items():
            if val == "":
                empty_fields.append((sid, fname))
    print(f"- Product_SKU 空值字段 ({len(empty_fields)} 处): {empty_fields}")

    # --- SECTION 2: SKU CPU & GPU Mapping ---
    print("\n## 2. 28 款商品 CPU / GPU 榜单映射核查")
    sku_eval_data: list[dict[str, Any]] = []
    cpu_matched = 0
    cpu_unmatched = []
    gpu_dgpu_count = 0
    gpu_igpu_count = 0
    gpu_dgpu_matched = 0
    gpu_dgpu_unmatched = []

    for s in skus:
        sid = s["sku_id"]
        cpu_res = lookup_cpu(s["cpu_model"], laptop_cpu_idx, desktop_cpu_idx, prefer="laptop")
        gpu_res = lookup_sku_gpu(s["gpu_model"], s["gpu_type_raw"], gpu_by_name, gpu_by_catalog)

        if cpu_res["status"] == "MATCHED":
            cpu_matched += 1
        else:
            cpu_unmatched.append((sid, s["catalog_type"], s["cpu_model"], cpu_res["status"], cpu_res["norm_key"]))

        if gpu_res["is_dgpu"]:
            gpu_dgpu_count += 1
            if gpu_res["status"] in ("MATCHED_BY_CATALOG_COL", "MATCHED_BY_NAME"):
                gpu_dgpu_matched += 1
            else:
                gpu_dgpu_unmatched.append((sid, s["gpu_model"], gpu_res["status"]))
        else:
            gpu_igpu_count += 1

        sku_eval_data.append({
            "sku": s,
            "offer": offer_by_sku[sid],
            "cpu_res": cpu_res,
            "gpu_res": gpu_res,
        })

    print(f"- 商品 CPU 唯一命中: {cpu_matched}/{len(skus)}；未命中/无法唯一匹配: {len(cpu_unmatched)}")
    for item in cpu_unmatched:
        print(f"    * [CPU {item[3]}] {item[0]} ({item[1]}) | raw='{item[2]}' | norm='{item[4]}'")

    print(f"- 商品 GPU 分布: 独显 {gpu_dgpu_count} 款，纯核显 {gpu_igpu_count} 款")
    print(f"- 独显 GPU 唯一命中: {gpu_dgpu_matched}/{gpu_dgpu_count}；未命中/异常: {len(gpu_dgpu_unmatched)}")
    for item in gpu_dgpu_unmatched:
        print(f"    * [GPU {item[2]}] {item[0]} | raw='{item[1]}'")

    print("\n  [独显 SKU 映射明细]")
    for d in sku_eval_data:
        if not d["gpu_res"]["is_dgpu"]:
            continue
        s = d["sku"]
        c = d["cpu_res"]
        g = d["gpu_res"]
        c_str = f"{c['entry']['cpu_mark']} ({c['entry']['raw_name']} @ {c['matched_in']})" if c["status"] == "MATCHED" else f"UNKNOWN ({c['status']})"
        g_str = f"{g['entry']['g3d_mark']} ({g['entry']['gpu_name']} [{g['entry']['reference_type']}])" if g["entry"] else f"UNKNOWN ({g['status']})"
        o = d["offer"]
        p_str = f"{o['price_min_cny']}" if o["price_min_cny"] == o["price_max_cny"] else f"{o['price_min_cny']}-{o['price_max_cny']}"
        print(f"  - {s['sku_id']} | {s['brand']} | ¥{p_str} | CPU: {s['cpu_model']} -> {c_str} | GPU: {s['gpu_model']} -> {g_str} | VRAM={s['vram_raw']} RAM={s['ram_gb']}G SSD={s['storage_gb']}G")

    # --- SECTION 3: Game Rules CPU & GPU Benchmark Mapping ---
    print("\n## 3. 4 款游戏（8 档位）基准分映射核查")
    resolved_tiers: list[dict[str, Any]] = []
    for tier in GAME_TIERS_SPEC:
        cpu_branch_results = []
        for cb in tier["cpu_branches"]:
            res = lookup_cpu(cb, laptop_cpu_idx, desktop_cpu_idx, prefer="desktop")
            cpu_branch_results.append((cb, res))
        matched_cpu_scores = [r["entry"]["cpu_mark"] for _, r in cpu_branch_results if r["status"] == "MATCHED"]
        cpu_min_mark = min(matched_cpu_scores) if len(matched_cpu_scores) == len(tier["cpu_branches"]) else (min(matched_cpu_scores) if matched_cpu_scores else None)

        gpu_branch_results = []
        for gb in tier["gpu_branches"]:
            res = lookup_game_gpu(gb, gpu_by_name)
            gpu_branch_results.append((gb, res))
        matched_gpu_entries = [(gb, r["entry"]) for gb, r in gpu_branch_results if r["entry"] is not None]
        dgpu_entries = [(gb, e) for gb, e in matched_gpu_entries if "dgpu" in e["reference_type"]]
        chosen_pool = dgpu_entries if dgpu_entries else matched_gpu_entries
        gpu_min_mark = min(e["g3d_mark"] for _, e in chosen_pool) if chosen_pool else None

        rt = {
            **tier,
            "cpu_branch_results": cpu_branch_results,
            "cpu_mark_min": cpu_min_mark,
            "gpu_branch_results": gpu_branch_results,
            "gpu_mark_min": gpu_min_mark,
        }
        resolved_tiers.append(rt)

        c_detail = ", ".join(
            f"{cb}={r['entry']['cpu_mark']}({r['matched_in']})" if r["status"] == "MATCHED" else f"{cb}=UNMATCHED"
            for cb, r in cpu_branch_results
        )
        g_detail = ", ".join(
            f"{gb}={r['entry']['g3d_mark']}({r['entry']['reference_type']})" if r["entry"] else f"{gb}=UNMATCHED"
            for gb, r in gpu_branch_results
        )
        print(f"  - {tier['game_id']} {tier['game_name']} [{tier['tier_name']}]:")
        print(f"      CPU 分支: {c_detail} => 基准分: {cpu_min_mark}")
        print(f"      GPU 分支: {g_detail} => 基准分: {gpu_min_mark}")
        print(f"      VRAM>={tier['vram_gb']}GB | RAM>={tier['ram_gb']}GB | SSD>={tier['storage_gb']}GB")

    # --- SECTION 4: 28 SKU x 8 Tiers 6-Dimension Matrix ---
    print("\n## 4. 全量 28 SKU × 8 档位 6 维适配校验矩阵")
    game_has_pass: dict[str, list[str]] = defaultdict(list)

    for rt in resolved_tiers:
        pass_skus = []
        fail_skus = []
        unk_skus = []

        for d in sku_eval_data:
            s = d["sku"]
            sid = s["sku_id"]
            dims: dict[str, tuple[str, str]] = {}

            # 1. OS
            dims["os"] = eval_os(s["os"], rt["os_req"])

            # 2. CPU
            if d["cpu_res"]["status"] != "MATCHED" or rt["cpu_mark_min"] is None:
                dims["cpu"] = ("UNKNOWN", f"CPU 缺分 (sku={d['cpu_res']['status']}, tier={rt['cpu_mark_min']})")
            elif d["cpu_res"]["entry"]["cpu_mark"] >= rt["cpu_mark_min"]:
                dims["cpu"] = ("PASS", f"{d['cpu_res']['entry']['cpu_mark']} >= {rt['cpu_mark_min']}")
            else:
                dims["cpu"] = ("FAIL", f"{d['cpu_res']['entry']['cpu_mark']} < {rt['cpu_mark_min']}")

            # 3. GPU (dGPU gate + g3d_mark)
            if not d["gpu_res"]["is_dgpu"]:
                dims["gpu"] = ("FAIL", "纯核显不符合 V1.0 独显准入")
            elif d["gpu_res"]["entry"] is None or rt["gpu_mark_min"] is None:
                dims["gpu"] = ("UNKNOWN", f"GPU 缺分 (sku={d['gpu_res']['status']}, tier={rt['gpu_mark_min']})")
            elif d["gpu_res"]["entry"]["g3d_mark"] >= rt["gpu_mark_min"]:
                dims["gpu"] = ("PASS", f"{d['gpu_res']['entry']['g3d_mark']} >= {rt['gpu_mark_min']}")
            else:
                dims["gpu"] = ("FAIL", f"{d['gpu_res']['entry']['g3d_mark']} < {rt['gpu_mark_min']}")

            # 4. VRAM
            if rt["vram_gb"] is None:
                dims["vram"] = ("PASS", "该档位未单列显存要求")
            else:
                sku_vram = parse_vram_gb(s["vram_raw"])
                if sku_vram is None:
                    dims["vram"] = ("UNKNOWN" if d["gpu_res"]["is_dgpu"] else "FAIL", f"显存={s['vram_raw'] or '空'}")
                elif sku_vram >= rt["vram_gb"]:
                    dims["vram"] = ("PASS", f"{sku_vram}GB >= {rt['vram_gb']}GB")
                else:
                    dims["vram"] = ("FAIL", f"{sku_vram}GB < {rt['vram_gb']}GB")

            # 5. RAM
            try:
                sku_ram = float(s["ram_gb"])
                dims["ram"] = ("PASS" if sku_ram >= rt["ram_gb"] else "FAIL", f"{sku_ram}GB vs {rt['ram_gb']}GB")
            except ValueError:
                dims["ram"] = ("UNKNOWN", f"内存无法解析 ({s['ram_gb']})")

            # 6. Storage
            sku_ssd = parse_storage_gb(s["storage_gb"])
            if sku_ssd is None:
                dims["storage"] = ("UNKNOWN", f"存储无法解析 ({s['storage_gb']})")
            elif sku_ssd >= rt["storage_gb"]:
                dims["storage"] = ("PASS", f"{sku_ssd}GB >= {rt['storage_gb']}GB")
            else:
                dims["storage"] = ("FAIL", f"{sku_ssd}GB < {rt['storage_gb']}GB")

            statuses = [v[0] for v in dims.values()]
            if "FAIL" in statuses:
                fail_skus.append((sid, [f"{k}:{v[1]}" for k, v in dims.items() if v[0] == "FAIL"]))
            elif "UNKNOWN" in statuses:
                unk_skus.append((sid, [f"{k}:{v[1]}" for k, v in dims.items() if v[0] == "UNKNOWN"]))
            else:
                pass_skus.append(sid)

        if pass_skus:
            game_has_pass[rt["game_id"]].append(f"{rt['tier_id']}({len(pass_skus)}款)")

        print(f"\n  [{rt['game_id']} {rt['game_name']} - {rt['tier_name']}]")
        print(f"    PASS: {len(pass_skus)} 款 | FAIL: {len(fail_skus)} 款 | UNKNOWN: {len(unk_skus)} 款")
        if pass_skus:
            print(f"    PASS 列表: {', '.join(pass_skus)}")
        if unk_skus:
            for sid, reasons in unk_skus:
                print(f"    UNKNOWN 详情: {sid} -> {'; '.join(reasons)}")

    # --- SECTION 5: 02 PRD 6.1 Baseline Check ---
    print("\n## 5. 02 PRD 6.1 底线验收检查（4 款游戏每款至少 1 台合格机型）")
    all_ok = True
    for gid, gname in [("GAME-01", "英雄联盟"), ("GAME-02", "无畏契约"), ("GAME-03", "原神"), ("GAME-04", "黑神话：悟空")]:
        tiers_ok = game_has_pass.get(gid, [])
        status = "PASS" if tiers_ok else "FAIL"
        if not tiers_ok:
            all_ok = False
        print(f"  - {gid} {gname}: {status} | 有合格机型的档位: {', '.join(tiers_ok) if tiers_ok else '无'}")
    print(f"\n结论: {'✅ 全部 4 款游戏均满足 02 PRD 6.1 交付底线' if all_ok else '❌ 存在未满足底线的游戏'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
