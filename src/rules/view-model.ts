import type {
  BudgetConstraint, CandidateEvaluation, ComparisonTableRowVM, ComparisonTableVM, ConditionSummaryVM,
  EffectiveRequirements, GameRequirement, ProductCardVM, ProductItem, RecommendationBatchVM, TriState,
} from '@/lib/types';
import { formatDisplayName, formatGpu, formatPrice, formatRam, formatScreen, formatStorage, formatWeight } from '@/lib/formatters';

import { comparisonFooter, safeConditionLabel } from './publish-gate';

const gameNames = { 'GAME-01': '英雄联盟', 'GAME-02': '无畏契约', 'GAME-03': '原神', 'GAME-04': '黑神话：悟空' };
const tierNames = { min: '最低配置', rec: '推荐配置', support: '支持配置', high: '高等配置' };
const osNames = { windows_11: 'Windows 11', windows_10: 'Windows 10', macos: 'macOS', harmonyos: 'HarmonyOS', other: '其他系统' };

const preferenceLabels = {
  lighter_weight: '更看重轻薄', lower_price: '更看重低价', higher_refresh: '偏好高刷新率',
  higher_performance: '更看重性能', larger_screen: '偏好大屏', smaller_screen: '偏好小屏', brand_preference: '品牌偏好',
};
const money = (n: number) => n.toLocaleString('zh-CN');
const score = (n: number | null) => n === null ? '暂无法比较' : '性能分 ' + n.toLocaleString('zh-CN');

function budgetLabel(budget: BudgetConstraint): string | null {
  const floor = 'hard_min_cny' in budget && budget.hard_min_cny !== null ? '，不低于 ' + money(budget.hard_min_cny) + ' 元' : '';
  switch (budget.kind) {
    case 'none': return null;
    case 'hard_max': return '最高 ' + money(budget.max_cny) + ' 元' + floor;
    case 'hard_min': return '不低于 ' + money(budget.min_cny) + ' 元';
    case 'target': return money(budget.target_cny) + ' 元左右' + (budget.accepted_over_target ? '（可超出）' : '');
    case 'target_with_hard_max': return money(budget.target_cny) + ' 元左右，最高 ' + money(budget.hard_max_cny) + ' 元' + floor;
    case 'preferred_range': return '期望 ' + money(budget.low_cny) + '–' + money(budget.high_cny) + ' 元' + floor + (budget.accepted_over_target ? '（可超出）' : '');
  }
}

function gameLabel(game: GameRequirement): string {
  const name = game.game_id ? gameNames[game.game_id] : safeConditionLabel(game.raw_game_name, '未收录游戏');
  const tier = game.resolved_tier_id ? tierNames[game.resolved_tier_id] : safeConditionLabel(game.requested_tier_raw ?? '', '未收录档位');
  return name + (tier ? '（' + tier + (game.used_default_tier ? '·默认' : '') + '）' : '');
}

export function buildConditionSummaryVM(req: EffectiveRequirements, isEmptyHome: boolean): ConditionSummaryVM {
  const h = req.hardware;
  const hardware: string[] = [];
  if (h.min_ram_gb !== null) hardware.push('内存 ≥ ' + formatRam(h.min_ram_gb));
  if (h.min_storage_gb !== null) hardware.push('存储 ≥ ' + formatStorage(h.min_storage_gb));
  if (h.max_weight_kg !== null) hardware.push('重量 ≤ ' + formatWeight(h.max_weight_kg));
  if (h.min_refresh_hz !== null) hardware.push('刷新率 ≥ ' + h.min_refresh_hz + 'Hz');
  if (h.screen_size_min_in !== null) hardware.push('屏幕 ≥ ' + h.screen_size_min_in + ' 英寸');
  if (h.screen_size_max_in !== null) hardware.push('屏幕 ≤ ' + h.screen_size_max_in + ' 英寸');
  if (h.os_family !== null) hardware.push(osNames[h.os_family]);
  return {
    visible: !isEmptyHome, budget_label: budgetLabel(req.budget),
    required_games: req.games.filter(g => g.necessity === 'required').map(gameLabel),
    optional_games: req.games.filter(g => g.necessity === 'optional').map(gameLabel),
    hardware_constraints: hardware,
    soft_preferences: req.soft_preferences.map(p => p.key === 'brand_preference' && p.brand_values?.length
      ? '偏好品牌：' + p.brand_values.map(v => safeConditionLabel(v, '指定品牌')).join('、')
      : preferenceLabels[p.key]),
  };
}

function suitabilityNote(evaluation: CandidateEvaluation | undefined, req: EffectiveRequirements): string | null {
  const labels: Record<TriState, string> = { PASS: '满足', UNKNOWN: '证据不足', FAIL: '不满足' };
  const notes = req.games.filter(g => g.necessity === 'optional').map(g => {
    const checked = evaluation?.optional_game_evals?.[g.game_id + ':' + g.resolved_tier_id];
    return '附加游戏 ' + gameLabel(g) + '：' + (checked ? labels[checked.overall] : '未覆盖');
  });
  for (const item of evaluation?.higher_tier_headroom ?? []) {
    notes.push('同时满足《' + gameNames[item.game_id] + '》' + item.tier_name);
  }
  return notes.length ? notes.join('；') : null;
}

type VmFacts = {
  productsById: Map<string, ProductItem>; evaluations: Record<string, CandidateEvaluation>; req: EffectiveRequirements;
};
type CardCopy = Pick<ProductCardVM, 'sku_id' | 'highlights' | 'limitations'>;
export function buildRecommendationBatchVM(args: VmFacts & {
  batchSkuIds: string[]; batchIndex: number; totalQualifiedCount: number; hasMore: boolean; cardCopies: CardCopy[];
}): RecommendationBatchVM {
  const { batchSkuIds, req, evaluations } = args;
  const cards = batchSkuIds.map(id => {
    const p = args.productsById.get(id)!;
    const copy = args.cardCopies.find(c => c.sku_id === id);
    const priceNote = evaluations[id]?.hard_eval.price_note;
    const limitations = [...(copy?.limitations ?? [])];
    if (priceNote && !limitations.includes(priceNote)) {
      if (limitations.length === 2) limitations[1] += '。' + priceNote;
      else limitations.push(priceNote);
    }
    return {
      sku_id: id, display_name: formatDisplayName(p), price_label: formatPrice(p.price),
      price_condition_note: p.price.price_conditions,
      specs: {
        cpu: p.specs.cpu_model, gpu_with_vram: formatGpu(p.specs), ram: formatRam(p.specs.ram_gb), storage: formatStorage(p.specs.storage_gb),
        ...(req.mentioned_attributes.weight ? { weight: formatWeight(p.specs.weight_kg) } : {}),
        ...(req.mentioned_attributes.screen ? { screen: formatScreen(p.specs) } : {}),
      },
      game_suitability_note: suitabilityNote(evaluations[id], req), highlights: [...(copy?.highlights ?? [])], limitations,
    };
  });
  const required = req.games.filter(g => g.necessity === 'required').map(gameLabel).join('、');
  return {
    batch_index: args.batchIndex, total_qualified_count: args.totalQualifiedCount, has_more: args.hasMore,
    batch_header_summary: '本批展示 ' + cards.length + ' 款（共 ' + args.totalQualifiedCount + ' 款符合条件）｜' + required +
      '｜按项目配置与综合性能分口径核验，不代表实际画质与帧率保证。',
    change_notice: args.batchIndex === 1 && req.last_change_summary ? safeConditionLabel(req.last_change_summary, '已按新条件重新核验') : null, cards,
  };
}

export function buildComparisonTableVM(args: VmFacts & {
  skuIds: string[]; comparisonCopies: Array<{ sku_id: string; drawbacks: string; selection_advice: string }>;
}): ComparisonTableVM {
  const items = args.skuIds.map(id => args.productsById.get(id)!);
  const rows: ComparisonTableRowVM[] = [];
  function add(key: ComparisonTableRowVM['key'], label: string, render: (p: ProductItem) => string) {
    rows.push({ key, label, values: items.map(render) });
  }
  add('price', '价格', p => formatPrice(p.price) + (p.price.price_conditions ? '；条件价备注：' + p.price.price_conditions : ''));
  add('cpu', '处理器', p => p.specs.cpu_model + '（' + score(p.benchmarks.cpu_mark) + '）');
  add('gpu', '显卡', p => formatGpu(p.specs) + '（' + score(p.benchmarks.g3d_mark) + '）');
  add('ram', '内存', p => formatRam(p.specs.ram_gb));
  add('storage', '存储', p => formatStorage(p.specs.storage_gb));
  if (args.req.mentioned_attributes.weight) add('weight', '重量', p => formatWeight(p.specs.weight_kg));
  if (args.req.mentioned_attributes.screen) add('screen', '屏幕', p => formatScreen(p.specs));
  const gameNotes = items.map(p => suitabilityNote(args.evaluations[p.sku_id], args.req) ?? '仅满足本次必玩档位');
  if (new Set(gameNotes).size > 1) rows.push({ key: 'game_suitability', label: '游戏适配', values: gameNotes });
  const copies = new Map(args.comparisonCopies.map(c => [c.sku_id, c]));
  add('drawbacks', '主要不足', p => copies.get(p.sku_id)?.drawbacks || '—');
  add('selection_advice', '选择建议', p => copies.get(p.sku_id)?.selection_advice ?? '');
  return { sku_ids: [...args.skuIds], columns: items.map(p => ({ sku_id: p.sku_id, display_name: formatDisplayName(p) })), rows, footer_note: comparisonFooter };
}
