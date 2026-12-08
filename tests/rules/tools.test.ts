import { afterEach, describe, expect, it, vi } from "vitest";
import * as data from "@/lib/data-loader";
import { queryProducts } from "@/tools/query-products";
import { queryGameRules } from "@/tools/query-game-rules";
import { availableGameTiers } from "@/agent/requirement-reducer";

const revision = { requirement_revision: 2 };
const catalog = { ...revision, mode: "catalog_all" };
afterEach(() => vi.restoreAllMocks());

describe("只读工具返回契约", () => {
  it("决策上下文的游戏名和档名与四款游戏的运行时目录逐项一致，只投影名称", () => {
    const games = data.loadGameRules().games;
    expect(games).toHaveLength(4);
    for (const game of games) {
      // The catalog appends usage notes or an announcement version in brackets to some tier names.
      const tierNames = game.tiers.map(tier => tier.tier_name.replace(/（[^（）]*）$/u, ""));
      expect(availableGameTiers([], game.game_id)).toStrictEqual([{
        game_id: game.game_id, game_name: game.game_name, available_tiers: tierNames,
      }]);
    }
  });

  it("读取全量目录、102 条来源和原始缺失值，隔离调用方的修改", async () => {
    const res = await queryProducts(catalog);
    expect(res.status).toBe("ok");
    expect(res.meta).toMatchObject({ ...revision, data_version: "V1.0" });
    expect(Date.parse(res.meta.read_at)).not.toBeNaN();
    expect(res.data!.total_catalog_count).toBe(28);
    expect(res.data!.items.flatMap(i => i.sources)).toHaveLength(102);
    expect(res.data!.items.find(i => i.sku_id === "ZOL-1992889")?.specs.weight_kg).toBeNull();
    res.data!.items[0]!.sources.length = 0;
    expect(data.loadProducts().items[0]!.sources.length).toBeGreaterThan(0);
  });

  it("按 SKU 保持请求顺序、列出缺项并支持省略来源", async () => {
    const ids = ["ZOL-2137392", "unknown", "ZOL-1295682"];
    const res = await queryProducts({ ...revision, mode: "by_sku_ids", sku_ids: ids, include_sources: false });
    expect(res.data?.items.map(i => i.sku_id)).toEqual([ids[0], ids[2]]);
    expect(res.data?.items.every(i => !i.sources.length)).toBe(true);
    expect(res.data).toMatchObject({ price_captured_at: null, benchmark_sources: null });
    expect(res.data?.not_found_sku_ids).toEqual(["unknown"]);
    const empty = await queryProducts({ ...revision, mode: "by_sku_ids", sku_ids: ["missing"] });
    expect(empty).toMatchObject({ status: "ok", error: null, data: { items: [] } });
  });

  it("C076 传播本次运行时快照的日期与公开榜单名称，不借用其他来源的日期", async () => {
    const products = structuredClone(data.loadProducts());
    const games = structuredClone(data.loadGameRules());
    products.meta.price_captured_at = "2031-04-01";
    const snapshots = products.meta.source_snapshots;
    snapshots.laptop_cpu_csv = snapshots.laptop_cpu_csv.replaceAll("20261116", "20310402").replaceAll("2026-11-16", "2031-04-02");
    snapshots.desktop_cpu_xlsx = snapshots.desktop_cpu_xlsx.replaceAll("20261125", "20310403").replaceAll("2026-11-25", "2031-04-03");
    games.meta.confirmed_at = "2031-04-04";
    vi.spyOn(data, "loadProducts").mockReturnValue(products);
    vi.spyOn(data, "loadGameRules").mockReturnValue(games);

    const product = await queryProducts(catalog);
    expect(product.data).toMatchObject({
      price_captured_at: "2031-04-01",
      benchmark_sources: {
        laptop_cpu: { name: expect.stringContaining("PC114"), snapshot_date: "2031-04-02" },
        desktop_cpu: { name: expect.stringContaining("PassMark"), snapshot_date: "2031-04-03" },
        gpu: { name: expect.stringContaining("PassMark"), snapshot_date: null },
      },
    });
    expect(JSON.stringify(product.data!.benchmark_sources)).not.toMatch(/\.csv|\.xlsx|pc114_laptop_|passmark_desktop_/i);
    const tiers = await queryGameRules({ ...revision, queries: [{ game_id: "英雄联盟", tier_id: "min" }] });
    expect(tiers.data).toMatchObject({ game_rules_confirmed_at: "2031-04-04" });
    expect(tiers.data?.matched[0]?.sources[0]?.verified_at).toBe("2026-11-06");

    snapshots.laptop_cpu_csv = "private/PassMark_laptop_20310406.csv";
    snapshots.gpu_csv = "private/unidentified-list.csv";
    const changed = await queryProducts(catalog);
    expect(changed.data?.benchmark_sources).toMatchObject({
      laptop_cpu: { name: expect.stringContaining("PassMark"), snapshot_date: "2031-04-06" },
      gpu: { name: null, snapshot_date: null },
    });
  });

  it("按别名读取已收录档位，省略档位返回全档，重复请求合并", async () => {
    const res = await queryGameRules({ ...revision, queries: [{ game_id: "gEnShIn" }, { game_id: "原神", tier_id: "support" }] });
    expect(res.data?.matched.map(r => r.tier_id)).toEqual(["support", "rec"]);
    expect(res.data?.matched[0]?.sources[0]?.verified_at).toBe("2026-11-06");
  });

  it("未收录档位和游戏分开报告，绝不自动降档", async () => {
    const res = await queryGameRules({ ...revision, queries: [{ game_id: "悟空", tier_id: "rec" }, { game_id: "其他游戏" }] });
    expect(res.status).toBe("ok");
    expect(res.data?.matched).toEqual([]);
    expect(res.data?.unsupported_games).toEqual(["其他游戏"]);
    expect(res.data?.supported_game_names).toHaveLength(4);
    expect(res.data?.unsupported_tiers).toEqual([{
      game_id: "GAME-04", requested_tier: "rec", available_tiers: [{ tier_id: "min", tier_name: "最低配置" }],
    }]);
  });

  it("非法参数保留有效修订号，拒绝空列表和额外字段", async () => {
    const invalid = await queryProducts({ ...revision, mode: "by_sku_ids" });
    expect(invalid).toMatchObject({ status: "error", data: null, meta: revision, error: { error_type: "INVALID_PARAMS", retryable: false } });
    expect((await queryGameRules({ ...revision, queries: [] })).error?.error_type).toBe("INVALID_PARAMS");
    expect((await queryProducts({ ...catalog, rewrite: true })).error?.error_type).toBe("INVALID_PARAMS");
  });

  it("已中止查询和读取失败使用不同错误，不带堆栈和路径", async () => {
    expect((await queryProducts(catalog, AbortSignal.abort())).error?.error_type).toBe("TIMEOUT");
    vi.spyOn(data, "loadProducts").mockImplementation(() => { throw new Error("/private/path"); });
    const result = await queryProducts(catalog);
    expect(result).toMatchObject({ status: "error", data: null, error: { error_type: "DATA_READ_FAILED", retryable: true } });
    expect(JSON.stringify(result)).not.toContain("/private/path");
  });
});
