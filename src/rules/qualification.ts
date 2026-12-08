import type {
  CandidateEvaluation, EffectiveRequirements, GameRequirement, GameRule, GameRuleTier,
  PendingConfirmation, ProductItem, SingleGameSuitabilityEval, TriState,
} from '@/lib/types';
import { evaluateHardConstraints, combineChecks, targetCeiling } from './hard-constraints';
import { evaluateSingleGameSuitability } from './game-suitability';

export interface QualificationSummary {
  evaluations: Record<string, CandidateEvaluation>;
  qualifiedSkuIds: string[];
  hardPassCount: number;
  hardFailCount: number;
  hardUnknownCount: number;
  unknownCandidateSkuIds: string[];
  autoPendingConfirmations: PendingConfirmation[];
  zeroCandidateCategory: 'none' | 'insufficient_evidence' | 'no_match';
}

interface EvaluationReuse {
  previousEvaluations: Record<string, CandidateEvaluation>;
  reuseHard?: boolean;
  reuseGames?: boolean;
}

function headroom(
  sku: ProductItem, needs: GameRequirement[], games: GameRule[],
): CandidateEvaluation['higher_tier_headroom'] {
  return needs.flatMap(need => {
    const game = games.find(item => item.game_id === need.game_id);
    if (!game) return [];
    const index = game.tiers.findIndex(tier => tier.tier_id === need.resolved_tier_id);
    if (index < 0) return [];
    return game.tiers.slice(index + 1).flatMap(tier => {
      const result = evaluateSingleGameSuitability(sku, { ...tier, game_id: game.game_id, game_name: game.game_name });
      return result.overall === 'PASS' ? [{ game_id: game.game_id, tier_id: tier.tier_id, tier_name: tier.tier_name }] : [];
    });
  });
}

export function evaluateCatalogQualification(
  products: ProductItem[], req: EffectiveRequirements, loadedRules: Map<string, GameRuleTier>, allGameRules: GameRule[],
  reuse?: EvaluationReuse,
): QualificationSummary {
  const evaluations: Record<string, CandidateEvaluation> = {};
  const qualifiedSkuIds: string[] = [];
  const unknownCandidateSkuIds: string[] = [];
  const counts = { PASS: 0, FAIL: 0, UNKNOWN: 0 };
  const required = req.games.filter(g => g.necessity === 'required');
  for (const sku of products) {
    const previous = reuse?.previousEvaluations[sku.sku_id];
    const hard = reuse?.reuseHard && previous ? previous.hard_eval : evaluateHardConstraints(sku, req);
    counts[hard.overall]++;
    const evaluation: CandidateEvaluation = {
      sku_id: sku.sku_id, evaluated_at_revision: req.requirement_revision, hard_eval: hard,
      required_game_evals: null, optional_game_evals: null, higher_tier_headroom: [], overall_status: hard.overall,
    };
    if (hard.overall === 'PASS') {
      const requiredChecks: Record<string, SingleGameSuitabilityEval> = {};
      const optionalChecks: Record<string, SingleGameSuitabilityEval> = {};
      const requiredStatuses: TriState[] = [];
      for (const game of req.games) {
        const key = game.game_id + ':' + game.resolved_tier_id;
        const tier = game.game_id && game.tier_supported ? loadedRules.get(key) : null;
        if (!tier) {
          if (game.necessity === 'required') requiredStatuses.push('UNKNOWN');
          continue;
        }
        const cached = reuse?.reuseGames ? previous?.required_game_evals?.[key] ?? previous?.optional_game_evals?.[key] : undefined;
        const check = cached ?? evaluateSingleGameSuitability(sku, tier);
        if (game.necessity === 'required') {
          requiredChecks[key] = check;
          requiredStatuses.push(check.overall);
        } else if (game.necessity === 'optional') {
          optionalChecks[key] = check;
        }
      }
      evaluation.required_game_evals = requiredChecks;
      evaluation.optional_game_evals = optionalChecks;
      evaluation.overall_status = required.length ? combineChecks(requiredStatuses) : 'UNKNOWN';
      if (evaluation.overall_status === 'PASS') evaluation.higher_tier_headroom = headroom(sku, required, allGameRules);
    }
    evaluations[sku.sku_id] = evaluation;
    if (evaluation.overall_status === 'PASS') qualifiedSkuIds.push(sku.sku_id);
    if (evaluation.overall_status === 'UNKNOWN') unknownCandidateSkuIds.push(sku.sku_id);
  }
  const autoPendingConfirmations: PendingConfirmation[] = [];
  const target = targetCeiling(req.budget);
  if (target !== null && 'accepted_over_target' in req.budget && !req.budget.accepted_over_target &&
    qualifiedSkuIds.length && qualifiedSkuIds.every(id => evaluations[id]?.hard_eval.budget_band === 'over_target_unbounded')) {
    const prices = products.filter(p => qualifiedSkuIds.includes(p.sku_id)).map(p => p.price.price_min_cny!);
    const min = Math.min(...prices);
    autoPendingConfirmations.push({
      id: 'auto_over_target_budget', type: 'over_target_budget', blocking_r01: true,
      summary: '合格机型最低参考价为 ' + min.toLocaleString('zh-CN') + ' 元，超出目标预算，需确认。',
      metadata: { min_qualified_price_cny: min, target_budget_cny: target },
    });
  }
  return {
    evaluations, qualifiedSkuIds, hardPassCount: counts.PASS, hardFailCount: counts.FAIL, hardUnknownCount: counts.UNKNOWN,
    unknownCandidateSkuIds, autoPendingConfirmations,
    zeroCandidateCategory: qualifiedSkuIds.length ? 'none' : unknownCandidateSkuIds.length ? 'insufficient_evidence' : 'no_match',
  };
}
