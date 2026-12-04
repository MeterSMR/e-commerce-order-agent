#!/usr/bin/env python3
"""Build and verify the two local V1.0 snapshots using only the standard library."""

from __future__ import annotations

import datetime as dt
import json
import os
import tempfile
from pathlib import Path

import audit_v1_data as audit


ALIASES = {
    "GAME-01": ["英雄联盟", "LOL", "League of Legends", "撸啊撸"],
    "GAME-02": ["无畏契约", "瓦罗兰特", "Valorant", "瓦"],
    "GAME-03": ["原神", "Genshin", "Genshin Impact"],
    "GAME-04": ["黑神话：悟空", "黑神话悟空", "黑神话", "Black Myth: Wukong", "悟空"],
}
EXPECTED_THRESHOLDS = {
    ("GAME-01", "min"): (4929, 3900),
    ("GAME-01", "rec"): (12093, 11612),
    ("GAME-02", "min"): (1565, 339),
    ("GAME-02", "rec"): (3391, 820),
    ("GAME-02", "high"): (9462, 4478),
    ("GAME-03", "support"): (5183, 5056),
    ("GAME-03", "rec"): (8634, 10009),
    ("GAME-04", "min"): (9236, 8780),
}


def sheet(path, name, header):
    return audit.rows_to_dicts(audit.load_xlsx_sheet(path, name), header, header + 1)


def number(raw):
    if not raw:
        return None
    result = float(raw)
    return int(result) if result.is_integer() else result


def iso_date(raw):
    return dt.date.fromisoformat(audit.excel_serial_to_iso(raw)).isoformat()


def classify_os(raw):
    if raw in {"Windows 11 家庭版", "Windows 11家庭中文版", "预装Windows 11 Home Basic 64bit（64位家庭普通版）"}:
        return "windows_11", True
    if "Windows 10" in raw:
        return "windows_10", True if "64" in raw else None
    if raw == "macOS":
        return "macos", False
    if raw == "HarmonyOS 6.1":
        return "harmonyos", False
    return "other", None


def build_products(cpu_indices, gpu_indices):
    skus = sheet(audit.CATALOG_XLSX, "Product_SKU", 7)
    offers = sheet(audit.CATALOG_XLSX, "Price_Offers", 7)
    sources = sheet(audit.CATALOG_XLSX, "Data_Sources", 7)
    offer_by_sku = {o["sku_id"]: o for o in offers}
    assert len(offer_by_sku) == len(offers) == len(skus)
    sources_by_sku = {}
    for src in sources:
        sources_by_sku.setdefault(src["sku_id"], []).append({
            **{k: src[k] for k in ("source_id", "source_type", "publisher", "source_url")},
            "captured_at": iso_date(src["captured_at"]),
        })
    items = []
    for order, sku in enumerate(skus, 1):
        sid = sku["sku_id"]
        offer = offer_by_sku[sid]
        cpu = audit.lookup_cpu(sku["cpu_model"], *cpu_indices)
        gpu = audit.lookup_sku_gpu(sku["gpu_model"], sku["gpu_type_raw"], *gpu_indices)
        assert gpu["status"] != "FORBIDDEN_DESKTOP_MATCH", sid
        ce = cpu.get("entry") or {}
        ge = gpu.get("entry") or {}
        os_family, bits = classify_os(sku["os"])
        items.append({
            **{k: sku[k] for k in ("sku_id", "brand", "model_name", "catalog_type")},
            "catalog_order": order,
            "price": {
                **{k: offer[k] for k in ("offer_id", "price_type")},
                **{k: number(offer[k]) for k in ("price_min_cny", "price_max_cny")},
                "captured_at": iso_date(offer["captured_at"]),
                "price_conditions": offer["price_conditions"] or None,
            },
            "specs": {
                "os_raw": sku["os"] or None,
                "os_family": os_family,
                "os_64bit": bits,
                **{k: sku[k] or None for k in ("cpu_model", "gpu_model", "gpu_type_raw", "screen_resolution", "vram_raw")},
                **{k: number(sku[k]) for k in ("ram_gb", "storage_gb", "screen_size_in", "refresh_hz", "weight_kg", "battery_wh")},
                "is_dgpu": gpu["is_dgpu"],
                "vram_gb": audit.parse_vram_gb(sku["vram_raw"]),
            },
            "benchmarks": {
                "cpu_mark": ce.get("cpu_mark"),
                "cpu_match_status": cpu["status"].lower(),
                "cpu_benchmark_source": ce.get("source"),
                "cpu_matched_name": ce.get("raw_name"),
                "g3d_mark": ge.get("g3d_mark"),
                "gpu_match_status": "matched" if ge else gpu["status"].lower(),
                "gpu_reference_type": ge.get("reference_type"),
                "gpu_matched_name": ge.get("gpu_name"),
            },
            "sources": sources_by_sku[sid],
        })
    return {
        "meta": {
            "schema_version": "1.0", "catalog_version": "V1.0",
            "price_captured_at": items[0]["price"]["captured_at"],
            "source_snapshots": {
                "catalog_xlsx": f"{audit.CATALOG_XLSX.name} (2026-11-05)",
                "laptop_cpu_csv": f"{audit.LAPTOP_CPU_CSV.relative_to(audit.DATA_DIR)} (2026-11-16)",
                "desktop_cpu_xlsx": f"{audit.DESKTOP_CPU_XLSX.name} (2026-11-25)",
                "gpu_csv": audit.GPU_CSV.name,
            },
            "total_skus": len(items),
        },
        "items": items,
    }


def advisory(game_id, tier_id):
    instructions = {
        "GAME-01": "官方另列 SSE2" if tier_id == "min" else "官方另列 SSE4",
        "GAME-02": "官方另列 SSE4.2 或 AVX",
        "GAME-03": "官方另列 DirectX 11，并推荐 SSD",
        "GAME-04": "官方推荐 SSD",
    }
    return [instructions[game_id] + "，目录未采集，仅作提示。", "配置达标不代表实际画质与帧率保证。"]


def resolve_thresholds(tier, cpu_indices, gpu_by_name):
    cpus = []
    for raw in tier["cpu_branches"]:
        entry = audit.lookup_cpu(raw, *cpu_indices, prefer="desktop").get("entry") or {}
        cpus.append({"raw_model": raw, "cpu_mark": entry.get("cpu_mark"), "source": entry.get("source"),
                     "is_project_proxy": tier["game_id"] == "GAME-03"})
    gpus = []
    for raw in tier["gpu_branches"]:
        entry = audit.lookup_game_gpu(raw, gpu_by_name).get("entry") or {}
        gpus.append({"raw_model": raw, "g3d_mark": entry.get("g3d_mark"),
                     "reference_type": entry.get("reference_type"), "selected": False})
    available = [g for g in gpus if g["g3d_mark"] is not None]
    pool = [g for g in available if "dgpu" in g["reference_type"]] or available
    threshold = min((g["g3d_mark"] for g in pool), default=None)
    for g in pool:
        g["selected"] = g["g3d_mark"] == threshold
    return {
        "os_min": "win10_64", "require_dgpu": True,
        "cpu_mark_min": min((c["cpu_mark"] for c in cpus if c["cpu_mark"] is not None), default=None),
        "cpu_branches": cpus, "g3d_mark_min": threshold, "gpu_branches": gpus,
        "vram_gb_min": tier["vram_gb"], "ram_gb_min": tier["ram_gb"], "storage_gb_min": tier["storage_gb"],
    }


def build_rules(cpu_indices, gpu_by_name):
    rows = sheet(audit.RULES_XLSX, "用途适配依据", 5)
    official = sheet(audit.RULES_XLSX, "官方来源", 5)
    assert len(official) == 9
    sources = {row["来源编号"]: {
        "source_id": row["来源编号"], "page_title": row["官方页面"],
        "url": row["官方链接"], "verified_at": iso_date(row["核验日期"]),
    } for row in official}
    games = {}
    for row, tier in zip(rows, audit.GAME_TIERS_SPEC, strict=True):
        name, platform = row["游戏 / 平台"].splitlines()
        # Join the workbook rows to the audited project interpretations, never by serial position alone.
        label = row["官方档位"].splitlines()
        assert name == tier["game_name"]
        assert (label[0] if len(label) == 1 else f"{label[0]}（{label[1]}）") == tier["tier_name"]
        assert row["来源编号"].splitlines() == tier["source_ids"]
        gid = tier["game_id"]
        game = games.setdefault(gid, {
            "game_id": gid, "game_name": name, "aliases": ALIASES[gid],
            "platform": platform + " PC", "default_tier_id": "support" if gid == "GAME-03" else "min",
            "default_tier_note": "未指定或说“最低配置”时对应“支持配置（7.0公告）”。" if gid == "GAME-03" else "未指定时采用已收录的最低配置。",
            "tiers": [],
        })
        game["tiers"].append({
            "tier_id": tier["tier_id"], "tier_name": tier["tier_name"],
            "requirements": resolve_thresholds(tier, cpu_indices, gpu_by_name),
            "project_adopted_notes": [tier["project_note"]],
            "advisory_notes": advisory(gid, tier["tier_id"]),
            "sources": [sources[key] for key in tier["source_ids"]],
        })
    return {
        "meta": {
            "schema_version": "1.0", "rules_version": "V1.0", "confirmed_at": "2026-11-09",
            "supported_game_count": len(games), "supported_tier_count": len(rows),
        },
        "games": list(games.values()),
    }


def check_tier(item, requirements):
    s, b = item["specs"], item["benchmarks"]
    os_ok = s["os_64bit"] if s["os_family"] in {"windows_10", "windows_11"} else (
        None if s["os_family"] == "other" else False
    )
    def meets(value, threshold):
        return None if value is None or threshold is None else value >= threshold

    checks = {
        "os": os_ok,
        "cpu": meets(b["cpu_mark"], requirements["cpu_mark_min"]),
        "gpu": s["is_dgpu"] and meets(b["g3d_mark"], requirements["g3d_mark_min"]),
        "vram": requirements["vram_gb_min"] is None or
                (s["is_dgpu"] and meets(s["vram_gb"], requirements["vram_gb_min"])),
        "ram": meets(s["ram_gb"], requirements["ram_gb_min"]),
        "storage": meets(s["storage_gb"], requirements["storage_gb_min"]),
    }
    return "FAIL" if False in checks.values() else "UNKNOWN" if None in checks.values() else "PASS", checks


def verify(products, rules):
    items = products["items"]
    by_id = {i["sku_id"]: i for i in items}
    assert len(by_id) == len(items) == 28
    assert all(i["price"]["captured_at"] == "2026-11-05" for i in items)
    assert sum(len(i["sources"]) for i in items) == 102
    assert all(i["sources"] for i in items)
    unmatched = [i for i in items if i["benchmarks"]["cpu_match_status"] != "matched"]
    assert {i["sku_id"] for i in unmatched} == {"ZOL-2173486", "ZOL-2173891"}
    assert all(i["benchmarks"]["cpu_mark"] is None and i["benchmarks"]["cpu_match_status"] == "unmatched" for i in unmatched)
    discrete = [i for i in items if i["specs"]["is_dgpu"]]
    assert len(discrete) == 14 and all(i["benchmarks"]["gpu_match_status"] == "matched" for i in discrete)
    assert all(i["benchmarks"]["gpu_reference_type"] != "desktop_dgpu" for i in items)
    assert by_id["ZOL-2130961"]["specs"]["weight_kg"] == 1.2
    assert by_id["ZOL-2130961"]["specs"]["refresh_hz"] == 165
    assert by_id["ZOL-1295682"]["specs"]["os_64bit"] is None
    assert len(rules["games"]) == 4
    scores = {}
    for game in rules["games"]:
        for tier in game["tiers"]:
            key = game["game_id"], tier["tier_id"]
            req = tier["requirements"]
            scores[key] = req["cpu_mark_min"], req["g3d_mark_min"]
            matrix = {i["sku_id"]: check_tier(i, req) for i in items}
            assert sum(status == "PASS" for status, _ in matrix.values()) == 13, key
            unknown = {sid for sid, (status, _) in matrix.items() if status == "UNKNOWN"}
            if key in {("GAME-02", "min"), ("GAME-02", "rec")}:
                assert unknown == {"ZOL-1295682"}
                dims = matrix["ZOL-1295682"][1]
                assert [d for d, result in dims.items() if result is None] == ["os"]
            else:
                assert not unknown, key
    assert scores == EXPECTED_THRESHOLDS


def write_snapshot(path: Path, payload: dict, now: str):
    # Preserve the actual generation time when rebuilding an identical version.
    # A corrupt or missing artifact is recoverable from the original data.
    timestamp = now
    previous_content = None
    if path.exists():
        try:
            previous_content = path.read_text(encoding="utf-8")
            existing = json.loads(previous_content)
            old_time = existing["meta"].pop("generated_at")
            dt.datetime.fromisoformat(old_time.replace("Z", "+00:00"))
            if existing == payload:
                timestamp = old_time
        except (ValueError, KeyError, TypeError, AttributeError):
            pass
    payload["meta"]["generated_at"] = timestamp
    content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if previous_content == content:
        return
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        f.write(content)
        os.chmod(f.name, 0o644)
    os.replace(f.name, path)


def main():
    cpu_indices = audit.load_cpu_benchmarks()
    gpu_indices = audit.load_gpu_benchmarks()
    products = build_products(cpu_indices, gpu_indices)
    rules = build_rules(cpu_indices, gpu_indices[0])
    verify(products, rules)
    target = audit.DATA_DIR / "runtime"
    target.mkdir(exist_ok=True)
    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    write_snapshot(target / "products.json", products, now)
    write_snapshot(target / "game-rules.json", rules, now)
    print("ETL verified: 28 SKUs, 102 sources, 26 matched CPUs, 14/14 discrete GPUs, 4 games, 8 tiers × 13 PASS.")


if __name__ == "__main__":
    main()
