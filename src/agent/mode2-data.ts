import 'server-only';
import type { z } from 'zod';
import { loadGameRules } from '@/lib/data-loader';
import type { GameRequirement, QueryGameRulesData, QueryProductsData, ToolEnvelope } from '@/lib/types';
import { evaluateCatalogQualification } from '@/rules/qualification';
import { rankQualifiedCandidates } from '@/rules/ranking';
import { evaluateSingleGameSuitability } from '@/rules/game-suitability';
import { evaluateHardConstraints } from '@/rules/hard-constraints';
import { queryProducts } from '@/tools/query-products';
import { queryGameRules } from '@/tools/query-game-rules';
import { identifyRequestedTier } from './requirement-reducer';
import type { ParsedTurnOutput, QueryGameRulesArgsSchema, QueryProductsArgsSchema } from './schemas';
import { productIndex, ruleStats, type TurnRuntime } from './context-builder';
import { RejectedAction } from './publication';

export interface RuleQuery { game_id: string; tier_id: string }
export const ruleKey = (q: RuleQuery) => q.game_id + ':' + q.tier_id;
const defaultTier = (id: string) => id === 'GAME-03' ? 'support' : 'min';

function requestedTier(raw: string | null) {
  if (!raw) return null;
  const names: Record<string, string> = { 推荐配置: 'rec', 最低配置: 'min', 高等配置: 'high', 支持配置: 'support' };
  return names[raw] ?? raw;
}

function ruleNeeded(game: GameRequirement, parsed: ParsedTurnOutput): RuleQuery | null {
  if (!game.game_id) return null;
  const proposed = parsed.requirement_patch.games.find(g => g.mapped_game_id === game.game_id);
  if (!game.tier_supported && game.requested_tier_raw) {
    const requested = identifyRequestedTier(game.requested_tier_raw, proposed?.mapped_tier_id ?? null);
    return { game_id: game.game_id, tier_id: requested ?? game.requested_tier_raw };
  }
  return { game_id: game.game_id, tier_id: game.resolved_tier_id ?? proposed?.mapped_tier_id ?? requestedTier(game.requested_tier_raw) ?? defaultTier(game.game_id) };
}

export function neededRules(
  rt: TurnRuntime, parsed: ParsedTurnOutput, shopping: boolean, targetIds: string[], allowNamedCatalog = false,
): RuleQuery[] {
  const { session } = rt;
  if (!shopping) {
    const game = parsed.target_reference.followup_game_id;
    if (!game || (targetIds.length !== 1 && !allowNamedCatalog)) return [];
    return [{ game_id: game, tier_id: parsed.target_reference.followup_tier_id ?? defaultTier(game) }];
  }
  return session.requirements.games.flatMap(g => {
    const q = ruleNeeded(g, parsed);
    return q ? [q] : [];
  });
}

export function isRead(rt: TurnRuntime, query: RuleQuery) {
  return Boolean(rt.session.rule_cache[ruleKey(query)]) || rt.session.confirmed_missing_keys.includes(ruleKey(query));
}

function reportRules(rt: TurnRuntime, reused: boolean) {
  rt.event('rules_eval', {
    ...ruleStats(rt.session), qualified_sku_ids: rt.session.ranked_qualified_sku_ids, reused_qualification: reused,
  });
}

export function refreshQualification(rt: TurnRuntime, unread: RuleQuery[], force = false) {
  const { session } = rt;
  if (!session.catalog_loaded) return;
  const revision = session.requirements.requirement_revision;
  const evaluatedRevision = session.evaluations_revision;
  const complete = session.products.every(p => session.evaluations[p.sku_id]?.evaluated_at_revision === evaluatedRevision);
  if (!force && evaluatedRevision === revision && complete) return;
  const productsById = productIndex(session);
  // changedFields describes just the latest edit. A failed intermediate turn can leave
  // a complete but older evaluation whose budget, hardware or game set no longer applies.
  const previousRevision = complete && evaluatedRevision === revision - 1;
  const fields = rt.changedFields;
  const softOnly = previousRevision && fields.length > 0 && fields.every(k => ['soft_preferences', 'mentioned_attributes', 'mentioned_weight', 'mentioned_screen'].includes(k));
  if (!force && softOnly && !unread.length) {
    for (const e of Object.values(session.evaluations)) e.evaluated_at_revision = revision;
    const qualified = Object.values(session.evaluations).filter(e => e.overall_status === 'PASS').map(e => e.sku_id);
    session.ranked_qualified_sku_ids = rankQualifiedCandidates(qualified, productsById, session.evaluations, session.requirements);
    session.evaluations_revision = revision;
    reportRules(rt, true);
    return;
  }
  // An unread rule is an outstanding action, never evidence for a negative finding.
  if (unread.length && session.products.some(p => evaluateHardConstraints(p, session.requirements).overall === 'PASS')) return;
  const reuseHard = previousRevision && fields.length > 0 && !fields.some(k => k.startsWith('budget') || k.startsWith('hardware'));
  let allGames;
  try { allGames = Object.keys(session.rule_cache).length ? loadGameRules().games : []; }
  catch { throw new Error('DATA_ERROR'); }
  const result = evaluateCatalogQualification(session.products, session.requirements, new Map(Object.entries(session.rule_cache)), allGames,
    { previousEvaluations: session.evaluations, reuseHard, reuseGames: complete && (previousRevision || evaluatedRevision === revision) });
  session.evaluations = result.evaluations;
  session.evaluations_revision = revision;
  session.ranked_qualified_sku_ids = rankQualifiedCandidates(result.qualifiedSkuIds, productsById, result.evaluations, session.requirements);
  session.pending_confirmations = [
    ...session.pending_confirmations.filter(g => g.type !== 'over_target_budget'), ...result.autoPendingConfirmations,
  ];
  reportRules(rt, false);
}

export function updateAdhoc(rt: TurnRuntime, ids: string[], needs: RuleQuery[]) {
  if (ids.length !== 1) return;
  const id = ids[0]!;
  const item = rt.session.products.find(p => p.sku_id === id);
  if (!item) return;
  for (const q of needs) {
    const key = id + ':' + ruleKey(q);
    const tier = rt.session.rule_cache[ruleKey(q)];
    if (tier && !rt.session.adhoc_game_checks[key]) {
      rt.session.adhoc_game_checks[key] = {
        sku_id: id, game_id: tier.game_id, tier_id: tier.tier_id,
        checked_at: new Date().toISOString(), result: evaluateSingleGameSuitability(item, tier),
      };
    }
  }
}

type QueryAction =
  | { name: 'query_products'; args: z.infer<typeof QueryProductsArgsSchema> }
  | { name: 'query_game_rules'; args: z.infer<typeof QueryGameRulesArgsSchema> };

type PreparedQuery =
  | { name: 'query_products'; mode: 'catalog_all' | 'by_sku_ids'; run(): Promise<ToolEnvelope<QueryProductsData>> }
  | { name: 'query_game_rules'; run(): Promise<ToolEnvelope<QueryGameRulesData>> };

export function prepareQuery(
  rt: TurnRuntime, action: QueryAction, unread: RuleQuery[], seen: Set<string>,
  targetIds: string[], shopping: boolean, allowNamedCatalog = false,
): PreparedQuery {
  const { session } = rt;
  if (action.args.requirement_revision !== session.requirements.requirement_revision) throw new RejectedAction('需求修订号不符。');
  if (action.name === 'query_products') {
    const args = action.args;
    if (session.catalog_loaded || seen.has('catalog')) throw new RejectedAction('目录已加载，请复用现有数据。');
    seen.add('catalog');
    if (!shopping && !allowNamedCatalog && args.mode !== 'by_sku_ids') throw new RejectedAction('单款事实查询须按指定编号读取。');
    if (shopping && args.mode !== 'catalog_all') throw new RejectedAction('需查询完整目录。');
    if (args.mode === 'by_sku_ids' && (!args.sku_ids?.length || args.sku_ids.some(id => !targetIds.includes(id)))) throw new RejectedAction('只能核实用户所指的机型。');
    if (args.mode === 'catalog_all' && args.sku_ids?.length) throw new RejectedAction('完整目录查询不能附带机型筛选。');
    return { name: 'query_products', mode: args.mode, run: () => (rt.queryProducts ?? queryProducts)({
      requirement_revision: args.requirement_revision, mode: args.mode, sku_ids: args.sku_ids ?? undefined, include_sources: true,
    }, rt.signal) };
  }
  let games;
  try { games = loadGameRules().games; } catch { throw new Error('DATA_ERROR'); }
  const queries = action.args.queries.flatMap(q => {
    const id = games.find(g => g.game_id === q.game_id || g.aliases.some(alias => alias.toLowerCase() === q.game_id.toLowerCase()))?.game_id;
    const tier = requestedTier(q.tier_id);
    const target = unread.find(x => x.game_id === id && (x.tier_id === tier || (tier === null && x.tier_id === defaultTier(x.game_id))));
    if (!target) {
      // A batched request may contain a mixture of previously loaded and new tiers.
      if (id && isRead(rt, { game_id: id, tier_id: tier ?? defaultTier(id) })) return [];
      throw new RejectedAction('只能查询本次需求或单款追问涉及的游戏档位。');
    }
    if (seen.has(ruleKey(target))) return [];
    seen.add(ruleKey(target));
    return [{ game_id: target.game_id, tier_id: tier ?? undefined }];
  });
  if (!queries.length) throw new RejectedAction('请求的游戏档位均已查询，请复用现有结果。');
  return { name: 'query_game_rules', run: () => (rt.queryGameRules ?? queryGameRules)({
    requirement_revision: action.args.requirement_revision, queries,
  }, rt.signal) };
}

export async function runQueries(rt: TurnRuntime, queries: PreparedQuery[]) {
  const results = await Promise.all(queries.map(async query => {
    try {
      if (query.name === 'query_products') return { name: query.name, mode: query.mode, envelope: await query.run() } as const;
      return { name: query.name, envelope: await query.run() } as const;
    } catch {
      return { name: query.name, envelope: { status: 'error', error: { error_type: 'DATA_READ_FAILED' }, data: null } } as const;
    }
  }));
  rt.assertActive();
  for (const result of results) {
    const { status, error } = result.envelope;
    rt.event('tool_call', { tool: result.name, status, ...(error ? { error_type: error.error_type } : {}) });
  }
  for (const result of results) {
    const { envelope } = result;
    if (envelope.status === 'error' || !envelope.data) throw new Error(envelope.error?.error_type === 'TIMEOUT' ? 'TIMEOUT' : 'DATA_ERROR');
  }
  for (const result of results) {
    if (result.name === 'query_products' && result.envelope.data) {
      const { items, not_found_sku_ids, benchmark_sources, price_captured_at } = result.envelope.data;
      const products = result.mode === 'catalog_all' ? new Map<string, (typeof items)[number]>() : productIndex(rt.session);
      for (const item of items) products.set(item.sku_id, item);
      rt.session.products = [...products.values()];
      if (benchmark_sources) {
        rt.session.benchmark_sources = benchmark_sources;
        rt.session.price_captured_at = price_captured_at;
      }
      if (result.mode === 'catalog_all') rt.session.catalog_loaded = true;
      rt.session.confirmed_missing_keys = [...new Set([...rt.session.confirmed_missing_keys, ...not_found_sku_ids.map(id => 'sku:' + id)])];
    } else if (result.name === 'query_game_rules' && result.envelope.data) {
      rt.session.game_rules_confirmed_at = result.envelope.data.game_rules_confirmed_at;
      for (const tier of result.envelope.data.matched) rt.session.rule_cache[ruleKey(tier)] = tier;
      rt.session.loaded_game_rule_keys = Object.keys(rt.session.rule_cache);
      const missing = result.envelope.data.unsupported_tiers.map(t => t.game_id + ':' + t.requested_tier);
      rt.session.confirmed_missing_keys = [...new Set([...rt.session.confirmed_missing_keys, ...missing])];
    }
  }
}
