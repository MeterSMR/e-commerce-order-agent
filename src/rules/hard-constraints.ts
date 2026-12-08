import type {
  BudgetConstraint, DimensionCheckResult, EffectiveRequirements, HardConstraintEval,
  ProductItem, TriState,
} from '@/lib/types';

/** Convert binary TB and half-TB estimates from the parser to catalog GB. */
export function normalizeStorageGb(gb: number | null): number | null {
  if (gb !== null && gb >= 1024 && gb % 512 === 0) return (gb / 1024) * 1000;
  return gb;
}

export function combineChecks(states: TriState[]): TriState {
  if (states.includes('FAIL')) return 'FAIL';
  return states.includes('UNKNOWN') ? 'UNKNOWN' : 'PASS';
}

export function checkBounds(
  label: string, value: number | null, lower: number | null, upper: number | null,
): DimensionCheckResult {
  if (value == null || !Number.isFinite(value)) return { status: 'UNKNOWN', reason: label + '缺少可核验数据' };
  if (lower !== null && value < lower) return { status: 'FAIL', reason: label + '低于下限 ' + lower };
  if (upper !== null && value > upper) return { status: 'FAIL', reason: label + '超过上限 ' + upper };
  return { status: 'PASS', reason: label + '符合要求' };
}

export function targetCeiling(budget: BudgetConstraint): number | null {
  if (budget.kind === 'target' || budget.kind === 'target_with_hard_max') return budget.target_cny;
  return budget.kind === 'preferred_range' ? budget.high_cny : null;
}

function checkBudget(sku: ProductItem, budget: BudgetConstraint): {
  check: DimensionCheckResult; band: HardConstraintEval['budget_band']; note: string | null;
} {
  const { price_min_cny: low, price_max_cny: high } = sku.price;
  const result = (status: TriState, reason: string, band: HardConstraintEval['budget_band'] = 'none', note: string | null = null) =>
    ({ check: { status, reason }, band, note });
  if (low === null || high === null || !Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high <= 0 || low > high) {
    return result('UNKNOWN', '参考价区间缺失或无效');
  }
  const min = budget.kind === 'hard_min' ? budget.min_cny : 'hard_min_cny' in budget ? budget.hard_min_cny : null;
  const max = budget.kind === 'hard_max' ? budget.max_cny : budget.kind === 'target_with_hard_max' ? budget.hard_max_cny : null;
  if ((max !== null && low > max) || (min !== null && high < min)) return result('FAIL', '参考价区间超出硬性预算范围');
  if ((max !== null && high > max) || (min !== null && low < min)) return result('UNKNOWN', '参考价区间跨越硬性预算边界');
  const target = targetCeiling(budget);
  if (target === null) return result('PASS', '符合预算条件');
  if (high <= target) return result('PASS', '参考价在目标预算内', 'within_target');
  const difference = (high - target).toLocaleString('zh-CN');
  if (low <= target) return result('PASS', '参考价区间跨目标预算', 'crossing_target', '区间上限高出目标预算 ' + difference + ' 元');
  const band = budget.kind === 'target_with_hard_max' ? 'over_target_within_hard_max' : 'over_target_unbounded';
  return result('PASS', '参考价高于目标预算', band, '参考价上限高出目标预算 ' + difference + ' 元');
}

export function evaluateHardConstraints(sku: ProductItem, req: EffectiveRequirements): HardConstraintEval {
  const { check, band, note } = checkBudget(sku, req.budget);
  const dimensions: HardConstraintEval['dimensions'] = { budget: check };
  const h = req.hardware;
  const s = sku.specs;
  if (h.min_ram_gb !== null) dimensions.ram = checkBounds('内存', s.ram_gb, h.min_ram_gb, null);
  if (h.min_storage_gb !== null) dimensions.storage = checkBounds('存储', s.storage_gb, h.min_storage_gb, null);
  if (h.max_weight_kg !== null) dimensions.weight = checkBounds('重量', s.weight_kg, null, h.max_weight_kg);
  if (h.min_refresh_hz !== null) dimensions.refresh_hz = checkBounds('刷新率', s.refresh_hz, h.min_refresh_hz, null);
  if (h.screen_size_min_in !== null || h.screen_size_max_in !== null) {
    dimensions.screen_size = checkBounds('屏幕尺寸', s.screen_size_in, h.screen_size_min_in, h.screen_size_max_in);
  }
  if (h.os_family !== null) {
    const status = s.os_raw === null || s.os_family === 'other' ? 'UNKNOWN' : s.os_family === h.os_family ? 'PASS' : 'FAIL';
    dimensions.os = { status, reason: status === 'UNKNOWN' ? '无法核验操作系统' : status === 'PASS' ? '操作系统相符' : '操作系统不符' };
  }
  const checks = Object.values(dimensions);
  return {
    overall: combineChecks(checks.map(v => v.status)), budget_status: check.status, budget_band: band,
    price_note: note, dimensions, fail_reasons: checks.filter(v => v.status === 'FAIL').map(v => v.reason),
    unknown_reasons: checks.filter(v => v.status === 'UNKNOWN').map(v => v.reason),
  };
}
