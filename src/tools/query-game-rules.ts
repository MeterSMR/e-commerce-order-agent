import "server-only";
import { loadGameRules } from "@/lib/data-loader";
import type { QueryGameRulesData, ToolEnvelope } from "@/lib/types";
import { QueryGameRulesInputSchema, readSnapshot } from "./types";
import { isoDate } from "./benchmark-sources";

export async function queryGameRules(input: unknown, signal?: AbortSignal): Promise<ToolEnvelope<QueryGameRulesData>> {
  const parsed = QueryGameRulesInputSchema.safeParse(input);
  return readSnapshot(input, parsed, signal, request => {
    const { games, meta } = loadGameRules();
    const data: QueryGameRulesData = {
      game_rules_confirmed_at: isoDate(meta.confirmed_at),
      matched: [],
      unsupported_games: [],
      supported_game_names: ["英雄联盟", "无畏契约", "原神", "黑神话：悟空"],
      unsupported_tiers: [],
    };
    const seen = new Set<string>();
    for (const query of request.queries) {
      const name = query.game_id.toLowerCase();
      const game = games.find(g => [g.game_id, ...g.aliases].some(alias => alias.toLowerCase() === name));
      if (!game) {
        if (!data.unsupported_games.includes(query.game_id)) data.unsupported_games.push(query.game_id);
        continue;
      }
      const tiers = query.tier_id === undefined ? game.tiers : game.tiers.filter(t => t.tier_id === query.tier_id);
      if (query.tier_id !== undefined && !tiers.length) {
        data.unsupported_tiers.push({
          game_id: game.game_id, requested_tier: query.tier_id,
          available_tiers: game.tiers.map(({ tier_id, tier_name }) => ({ tier_id, tier_name })),
        });
      }
      for (const tier of tiers) {
        const key = `${game.game_id}:${tier.tier_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        data.matched.push({ game_id: game.game_id, game_name: game.game_name, ...tier });
      }
    }
    return data;
  });
}
