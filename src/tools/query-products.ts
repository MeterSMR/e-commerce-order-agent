import "server-only";
import { loadProducts } from "@/lib/data-loader";
import type { QueryProductsData, ToolEnvelope } from "@/lib/types";
import { QueryProductsInputSchema, readSnapshot } from "./types";
import { benchmarkSources, isoDate } from "./benchmark-sources";

export async function queryProducts(input: unknown, signal?: AbortSignal): Promise<ToolEnvelope<QueryProductsData>> {
  const parsed = QueryProductsInputSchema.safeParse(input);
  return readSnapshot(input, parsed, signal, request => {
    const catalog = loadProducts();
    const index = new Map(catalog.items.map(item => [item.sku_id, item]));
    const ids = [...new Set(request.sku_ids)];
    const match = request.mode === "catalog_all" ? catalog.items : ids.flatMap(id => index.get(id) ?? []);
    return {
      items: request.include_sources ? match : match.map(item => ({ ...item, sources: [] })),
      not_found_sku_ids: request.mode === "catalog_all" ? [] : ids.filter(id => !index.has(id)),
      total_catalog_count: catalog.meta.total_skus,
      price_captured_at: request.include_sources ? isoDate(catalog.meta.price_captured_at) : null,
      benchmark_sources: request.include_sources ? benchmarkSources(catalog.meta.source_snapshots) : null,
    };
  });
}
