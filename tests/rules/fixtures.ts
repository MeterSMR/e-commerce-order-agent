import { loadGameRules, loadProducts } from '@/lib/data-loader';
import type { BudgetConstraint, EffectiveRequirements, GameRuleTier, SupportedGameId } from '@/lib/types';

export const products = loadProducts().items;
export const games = loadGameRules().games;
export const productsById = new Map(products.map(p => [p.sku_id, p]));
export function product(id: string) {
  const p = productsById.get('ZOL-' + id);
  if (!p) throw new Error('Invalid test SKU ' + id);
  return p;
}
export const tiers = new Map<string, GameRuleTier>(games.flatMap(g =>
  g.tiers.map(t => [g.game_id + ':' + t.tier_id, { ...t, game_id: g.game_id, game_name: g.game_name }] as const)));
export const max = (value: number): BudgetConstraint => ({ kind: 'hard_max', max_cny: value, hard_min_cny: null });
export function needs(budget: BudgetConstraint = max(10000), game: SupportedGameId = 'GAME-01'): EffectiveRequirements {
  const info = games.find(g => g.game_id === game)!;
  return {
    requirement_revision: 1, budget,
    games: [{ game_id: game, raw_game_name: info.game_name, necessity: 'required', requested_tier_raw: null,
      resolved_tier_id: info.default_tier_id, used_default_tier: true, default_tier_explanation: info.default_tier_note, tier_supported: true }],
    hardware: { min_ram_gb: null, min_storage_gb: null, max_weight_kg: null, min_refresh_hz: null,
      screen_size_min_in: null, screen_size_max_in: null, os_family: null },
    soft_preferences: [], mentioned_attributes: { weight: false, screen: false }, experience_target: null,
    unsupported_non_gaming_use_raw: null, last_change_summary: null,
  };
}
