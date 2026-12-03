import 'server-only';
import type {
  AgentTurnRequest, CandidateEvaluation, ChatTurnResponse, GameRuleTier, ProductItem, SessionState, TurnResponseKind,
} from '@/lib/types';
import { loadProducts } from '@/lib/data-loader';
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

export function buildWriteContext(session: SessionState, ids: string[], includeSources = false) {
  const byId = productIndex(session);
  const products = ids.slice(0, 3).map(id => {
    const item = byId.get(id);
    if (!item) throw new Error('DATA_ERROR');
    const cached = session.evaluations[id];
    const evaluation = cached?.evaluated_at_revision === session.requirements.requirement_revision ? cached : undefined;
    return {
      sku_id: id, display_name: item.model_name, price: item.price, specs: item.specs,
      cpu_score: item.benchmarks.cpu_mark ?? '暂无法比较', gpu_score: item.benchmarks.g3d_mark ?? '暂无法比较',
      budget_band: evaluation?.hard_eval.budget_band, price_note: evaluation?.hard_eval.price_note,
      required_games: gameResults(evaluation?.required_game_evals ?? null),
      optional_games: gameResults(evaluation?.optional_game_evals ?? null),
      higher_tier_headroom: evaluation?.higher_tier_headroom ?? [],
      ...(includeSources ? { sources: item.sources } : {}),
    };
  });
  return { requirements: session.requirements, target_sku_ids: ids, products };
}

export function relevantRules(session: SessionState, parsed: ParsedTurnOutput): GameRuleTier[] {
  const ids = new Set(session.requirements.games.map(g => g.game_id));
  if (parsed.target_reference.followup_game_id) ids.add(parsed.target_reference.followup_game_id);
  return Object.values(session.rule_cache).filter(rule => ids.has(rule.game_id));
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
    game_fail_reasons: summarizeGameFailures(items),
    unknown_candidate_count: items.filter(e => e.overall_status === 'UNKNOWN').length, unknown_reasons: [...new Set(unknown)],
  };
}

export function makeResponse(rt: Pick<TurnRuntime, 'session' | 'req'>, kind: TurnResponseKind): ChatTurnResponse {
  const { session, req } = rt;
  const home = kind === 'reset_done';
  // Even if the data file is unreadable, the error card must still be deliverable.
  let date = session.products[0]?.price.captured_at ?? '';
  try { date = loadProducts().meta.price_captured_at; } catch { /* No disclosed date without evidence. */ }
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
