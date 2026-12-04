import type { CandidateEvaluation, EffectiveRequirements, ProductItem, SoftPreference } from '@/lib/types';

function ascending(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function negative(value: number | null): number | null {
  return value === null ? null : -value;
}

function preferenceValue(sku: ProductItem, pref: SoftPreference): number | null {
  switch (pref.key) {
    case 'lighter_weight': return sku.specs.weight_kg;
    case 'lower_price': return sku.price.price_max_cny;
    case 'higher_refresh': return negative(sku.specs.refresh_hz);
    case 'higher_performance': return negative(sku.benchmarks.cpu_mark);
    case 'larger_screen': return negative(sku.specs.screen_size_in);
    case 'smaller_screen': return sku.specs.screen_size_in;
    case 'brand_preference': return pref.brand_values?.some(b => b.toLowerCase() === sku.brand.toLowerCase()) ? 0 : 1;
  }
}

export function rankQualifiedCandidates(
  qualifiedSkuIds: string[], productsById: Map<string, ProductItem>,
  evaluations: Record<string, CandidateEvaluation>, req: EffectiveRequirements,
): string[] {
  const pref = [...req.soft_preferences].sort((a, b) => a.priority - b.priority);
  const bands = { none: 0, within_target: 0, crossing_target: 1, over_target_within_hard_max: 2, over_target_unbounded: 2 };
  // CPU fallback is a property of the entire equal-priority group, not a pairwise rule.
  const groups = new Map<string, { keys: Array<number | null>; items: ProductItem[] }>();
  for (const id of new Set(qualifiedSkuIds)) {
    const sku = productsById.get(id);
    const evaluation = evaluations[id];
    if (!sku || evaluation?.overall_status !== 'PASS' || evaluation.evaluated_at_revision !== req.requirement_revision) continue;
    const keys = [bands[evaluation.hard_eval.budget_band], ...pref.map(p => preferenceValue(sku, p))];
    const groupId = JSON.stringify(keys);
    const group = groups.get(groupId) ?? { keys, items: [] };
    group.items.push(sku);
    groups.set(groupId, group);
  }
  const ordered = [...groups.values()].sort((a, b) => {
    for (let i = 0; i < a.keys.length; i++) {
      const order = ascending(a.keys[i]!, b.keys[i]!);
      if (order !== 0) return order;
    }
    return 0;
  });
  return ordered.flatMap(group => {
    const byCpu = group.items.every(sku => sku.benchmarks.cpu_mark !== null);
    return group.items.sort((a, b) =>
      (byCpu ? b.benchmarks.cpu_mark! - a.benchmarks.cpu_mark! : 0)
      || ascending(a.price.price_max_cny, b.price.price_max_cny)
      || a.catalog_order - b.catalog_order).map(sku => sku.sku_id);
  });
}

export function sliceNextBatch(rankedSkuIds: string[], shownSkuIds: string[], batchSize = 3) {
  const size = Number.isInteger(batchSize) && batchSize > 0 ? Math.min(3, batchSize) : 3;
  const shown = new Set(shownSkuIds);
  const ranked = [...new Set(rankedSkuIds)];
  const remaining = ranked.filter(id => !shown.has(id));
  return {
    batchSkuIds: remaining.slice(0, size), batchIndex: Math.floor((ranked.length - remaining.length) / size) + 1,
    hasMore: remaining.length > size,
  };
}
