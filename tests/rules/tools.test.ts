import { afterEach, describe, expect, it, vi } from "vitest";
import * as data from "@/lib/data-loader";
import { queryProducts } from "@/tools/query-products";
import { queryGameRules } from "@/tools/query-game-rules";

const revision = { requirement_revision: 2 };
const catalog = { ...revision, mode: "catalog_all" };
afterEach(() => vi.restoreAllMocks());

describe("只读工具返回契约", () => {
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
    expect(res.data?.not_found_sku_ids).toEqual(["unknown"]);
    const empty = await queryProducts({ ...revision, mode: "by_sku_ids", sku_ids: ["missing"] });
    expect(empty).toMatchObject({ status: "ok", error: null, data: { items: [] } });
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
