import 'server-only';
import type {
  AgentTurnRequest, CandidateEvaluation, ChatTurnResponse, GameRuleTier, HardConstraintEval, OsFamily,
  ProductItem, SessionState, TurnResponseKind,
} from '@/lib/types';
import { loadProducts } from '@/lib/data-loader';
import { formatDisplayName } from '@/lib/formatters';
import { buildConditionSummaryVM } from '@/rules/view-model';
import type { queryProducts } from '@/tools/query-products';
import type { queryGameRules } from '@/tools/query-game-rules';
import type { ActionName, ParsedTurnOutput } from './schemas';

export interface TurnRuntime {
  session: SessionState;
  req: AgentTurnRequest;
  config: { MAX_ACTION_STEPS: number; MAX_DUPLICATE_QUERY_INTERCEPTS: number };
  call(mode: 'decide' | 'batch' | 'compare', context: Record<string, unknown>, allowed?: ActionName[], answerCapabilities?: boolean): Promise<unknown>;
  signal: AbortSignal;
  correct(reason: string): void;
  assertActive(): void;
  changedFields: string[];
  event(type: 'mode2_step' | 'tool_call' | 'rules_eval' | 'action_intercept' | 'mode3_write' | 'publish_gate', details: Record<string, unknown>): void;
  queryProducts?: typeof queryProducts;
  queryGameRules?: typeof queryGameRules;
}

export function buildParseContext(session: SessionState, text: string) {
  return {
    user_text: text,
    recent_history: session.history.slice(-12).map(({ role, text: message }) => ({ role, text: message.slice(0, 1000) })),
    requirements: session.requirements,
    pending_confirmations: session.pending_confirmations,
    current_batch: session.current_batch_cards?.map(({ sku_id, display_name }) => ({ sku_id, display_name })) ?? [],
  };
}

export function productIndex(session: SessionState) {
  return new Map(session.products.map(product => [product.sku_id, product]));
}

function gameResults(checks: SessionState['evaluations'][string]['required_game_evals']) {
  return Object.values(checks ?? {}).map(check => ({
    game_id: check.game_id, tier: check.tier_name, status: check.overall,
    fail_dimensions: check.fail_dimensions, unknown_dimensions: check.unknown_dimensions,
  }));
}

function cpuScoreSource(item: ProductItem, session: SessionState) {
  if (item.benchmarks.cpu_mark === null || !session.benchmark_sources) return null;
  const parts = /^(?<publisher>[a-z0-9]+)_(?<role>laptop|desktop)_(?<date>\d{8})$/
    .exec(item.benchmarks.cpu_benchmark_source?.toLowerCase() ?? '')?.groups;
  if (!parts?.publisher) return null;
  const { publisher, role, date } = parts;
  const snapshot = session.benchmark_sources[role === 'laptop' ? 'laptop_cpu' : 'desktop_cpu'];
  if (snapshot.snapshot_date && snapshot.snapshot_date.replaceAll('-', '') !== date) return null;
  return snapshot.name?.toLowerCase().startsWith(publisher + ' ') ? snapshot.name : null;
}

export function buildWriteContext(
  session: SessionState,
  ids: string[],
  { includeScores, includeSources = false }: { includeScores: boolean; includeSources?: boolean },
) {
  const byId = productIndex(session);
  const products = ids.slice(0, 3).map(id => {
    const item = byId.get(id);
    if (!item) throw new Error('DATA_ERROR');
    const cached = session.evaluations[id];
    const evaluation = cached?.evaluated_at_revision === session.requirements.requirement_revision ? cached : undefined;
    return {
      sku_id: id, display_name: formatDisplayName(item), price: item.price, specs: item.specs,
      ...(includeScores ? {
        cpu_score: item.benchmarks.cpu_mark ?? '暂无法比较',
        gpu_score: item.benchmarks.g3d_mark ?? '暂无法比较',
      } : {}),
      budget_band: evaluation?.hard_eval.budget_band, price_note: evaluation?.hard_eval.price_note,
      required_games: gameResults(evaluation?.required_game_evals ?? null),
      optional_games: gameResults(evaluation?.optional_game_evals ?? null),
      higher_tier_headroom: evaluation?.higher_tier_headroom ?? [],
      ...(includeSources ? {
        sources: item.sources.map(({ publisher, source_type, source_url, captured_at }) =>
          ({ publisher, source_type, source_url, captured_at })),
        cpu_score_source: cpuScoreSource(item, session),
      } : {}),
    };
  });
  return { requirements: session.requirements, target_sku_ids: ids, products };
}

export function relevantRules(session: SessionState, parsed: ParsedTurnOutput): GameRuleTier[] {
  const { followup_game_id, followup_tier_id } = parsed.target_reference;
  return Object.values(session.rule_cache).filter(rule =>
    session.requirements.games.some(game => game.game_id === rule.game_id && game.resolved_tier_id === rule.tier_id) ||
    (rule.game_id === followup_game_id && (!followup_tier_id || rule.tier_id === followup_tier_id)));
}

export function asksSources(parsed: ParsedTurnOutput) {
  return parsed.intents.includes('ask_data_source');
}

function summarizeGameFailures(evaluations: CandidateEvaluation[]) {
  const counts: Record<string, number> = {};
  const overlaps: Record<string, number> = {};
  for (const candidate of evaluations) {
    if (candidate.hard_eval.overall !== 'PASS' || candidate.overall_status !== 'FAIL') continue;
    // GPU and VRAM can both fail for lack of a discrete GPU. Count a laptop once
    // per cause, even when multiple required games report that same failure.
    const reasons = new Set<string>();
    for (const game of Object.values(candidate.required_game_evals ?? {})) {
      for (const dimension of game.fail_dimensions) {
        const reason = game.dimensions[dimension].reason.replace(/低于下限 [\d.]+$/, '低于要求');
        reasons.add(reason);
      }
    }
    for (const reason of reasons) counts[reason] = (counts[reason] ?? 0) + 1;
    if (reasons.size > 1) {
      const combination = [...reasons].sort().join('；');
      overlaps[combination] = (overlaps[combination] ?? 0) + 1;
    }
  }
  return { counts, overlaps };
}

type HardDimension = keyof HardConstraintEval['dimensions'];
type NumericDimension = Exclude<HardDimension, 'os'>;
interface NumericFailureSummary {
  failed_sku_count: number;
  required_min: number | null;
  required_max: number | null;
  catalog_min: number | null;
  catalog_max: number | null;
  unit: string;
}

function summarizeHardFailures(session: SessionState, evaluations: CandidateEvaluation[]) {
  const summary: Partial<Record<NumericDimension, NumericFailureSummary>> & {
    os?: {failed_sku_count: number; required_family: OsFamily; catalog_families: OsFamily[]};
  } = {};
  if (!session.catalog_loaded || !evaluations.length || session.ranked_qualified_sku_ids.length) return summary;
  const {budget, hardware} = session.requirements;
  const failCount = (dimension: HardDimension) =>
    evaluations.filter(e => e.hard_eval.dimensions[dimension]?.status === 'FAIL').length;

  function addNumeric(
    dimension: NumericDimension, min: number | null, max: number | null, unit: string,
    read: (product: ProductItem) => (number | null)[],
  ) {
    if (min === null && max === null) return;
    const failed = failCount(dimension);
    if (!failed) return;
    // The extrema describe the whole loaded catalog, including products that passed this condition.
    const known = session.products.flatMap(read).filter((v): v is number => v !== null && Number.isFinite(v));
    summary[dimension] = {
      failed_sku_count: failed, required_min: min, required_max: max, unit,
      catalog_min: known.length ? Math.min(...known) : null,
      catalog_max: known.length ? Math.max(...known) : null,
    };
  }

  const floor = budget.kind === 'hard_min' ? budget.min_cny : 'hard_min_cny' in budget ? budget.hard_min_cny : null;
  const ceiling = budget.kind === 'hard_max' ? budget.max_cny : 'hard_max_cny' in budget ? budget.hard_max_cny : null;
  addNumeric('budget', floor, ceiling, '元', ({price}) => {
    const {price_min_cny: low, price_max_cny: high} = price;
    return low !== null && high !== null && Number.isFinite(low) && Number.isFinite(high) && low > 0 && high >= low ? [low, high] : [];
  });
  addNumeric('ram', hardware.min_ram_gb, null, 'GB', p => [p.specs.ram_gb]);
  addNumeric('storage', hardware.min_storage_gb, null, 'GB', p => [p.specs.storage_gb]);
  addNumeric('refresh_hz', hardware.min_refresh_hz, null, 'Hz', p => [p.specs.refresh_hz]);
  addNumeric('screen_size', hardware.screen_size_min_in, hardware.screen_size_max_in, '英寸', p => [p.specs.screen_size_in]);
  addNumeric('weight', null, hardware.max_weight_kg, 'kg', p => [p.specs.weight_kg]);
  if (hardware.os_family !== null) {
    const failed = failCount('os');
    if (failed) {
      const known = session.products.filter(p => p.specs.os_raw && p.specs.os_family !== 'other');
      summary.os = {failed_sku_count: failed, required_family: hardware.os_family,
        catalog_families: [...new Set(known.map(p => p.specs.os_family))].sort()};
    }
  }
  return summary;
}

export function ruleStats(session: SessionState) {
  const items = Object.values(session.evaluations).filter(e => e.evaluated_at_revision === session.requirements.requirement_revision);
  const unknown = items.filter(e => e.overall_status === 'UNKNOWN').flatMap(e => [
    ...e.hard_eval.unknown_reasons,
    ...Object.values(e.required_game_evals ?? {}).flatMap(result => result.unknown_dimensions.map(key => result.dimensions[key].reason)),
  ]);
  return {
    catalog_count: session.products.length, hard_pass_count: items.filter(e => e.hard_eval.overall === 'PASS').length,
    hard_fail_count: items.filter(e => e.hard_eval.overall === 'FAIL').length,
    hard_unknown_count: items.filter(e => e.hard_eval.overall === 'UNKNOWN').length,
    qualified_count: session.ranked_qualified_sku_ids.length,
    hard_fail_reasons: summarizeHardFailures(session, items),
    game_fail_reasons: summarizeGameFailures(items),
    unknown_candidate_count: items.filter(e => e.overall_status === 'UNKNOWN').length, unknown_reasons: [...new Set(unknown)],
  };
}

export function priceCapturedAt(session: Pick<SessionState, 'price_captured_at' | 'products'>): string {
  if (session.price_captured_at) return session.price_captured_at;
  try {
    return loadProducts().meta.price_captured_at;
  } catch {
    // Keep error responses available even if the catalog cannot be read.
    return session.products[0]?.price.captured_at ?? '';
  }
}

export function makeResponse(rt: Pick<TurnRuntime, 'session' | 'req'>, kind: TurnResponseKind): ChatTurnResponse {
  const { session, req } = rt;
  const home = kind === 'reset_done';
  const date = priceCapturedAt(session);
  return {
    request_id: req.request_id, session_id: session.session_id, session_epoch: session.session_epoch,
    requirement_revision: session.requirements.requirement_revision,
    ui_badge: kind === 'clarification' ? 'waiting_user' : kind === 'unable_to_recommend' ? 'unable_to_recommend'
      : kind === 'execution_error' ? 'execution_error' : 'idle',
    response_kind: kind, preserve_current_batch: session.current_batch_sku_ids.length > 0,
    assistant_text: null, condition_summary: buildConditionSummaryVM(session.requirements, home),
    recommendation_batch: null, comparison_table: null, unable_to_recommend: null, execution_error: null,
    price_disclaimer: {
      visible: !home, captured_at: date,
      text: date ? `历史参考价（${date} 采集），仅供参考，实际购买价格以销售平台为准。` : '历史参考价仅供参考，实际购买价格以销售平台为准。',
    },
  };
}

export function sourceUrls(products: ProductItem[], rules: GameRuleTier[], ids: string[]) {
  return [
    ...products.filter(p => ids.includes(p.sku_id)).flatMap(p => p.sources.map(s => s.source_url)),
    ...rules.flatMap(t => t.sources.map(s => s.url)),
  ];
}
