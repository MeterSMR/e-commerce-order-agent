import 'server-only';
import pinyin from 'tiny-pinyin';
import type {
  BudgetConstraint, EffectiveRequirements, GameRequirement, GameTierId, HardwareConstraints,
  PendingConfirmation, PendingConfirmationType, SessionState, SoftPreference, SupportedGameId,
} from '@/lib/types';
import type { ParsedTurnOutput } from './schemas';
import { normalizeStorageGb } from '@/rules/hard-constraints';
import { freshSession } from './session-store';

type Patch = ParsedTurnOutput['requirement_patch'];
type Shortcut = 'reset' | 'end_task' | 'load_more' | 'cancel_comparison' | null;
type Reduction = {substantiveChange: boolean; changedFields: string[]; shortcut: Shortcut};

// This vocabulary resolves user-facing names and tiers. Benchmark data and
// suitability evidence can enter the active task only through the two tools.
const scopes: Record<SupportedGameId, {name: string; tiers: GameTierId[]; aliases: string[]}> = {
  'GAME-01': {name: '英雄联盟', tiers: ['min', 'rec'], aliases: ['英雄联盟', 'lol', 'league of legends', '撸啊撸']},
  'GAME-02': {name: '无畏契约', tiers: ['min', 'rec', 'high'], aliases: ['无畏契约', '瓦罗兰特', 'valorant', '瓦']},
  'GAME-03': {name: '原神', tiers: ['support', 'rec'], aliases: ['原神', 'genshin', 'genshin impact']},
  'GAME-04': {name: '黑神话：悟空', tiers: ['min'], aliases: ['黑神话：悟空', '黑神话悟空', '黑神话', 'black myth: wukong', '悟空', '黑猴']},
};
const tierNames: Record<GameTierId, string> = {min: '最低配置', support: '支持配置', rec: '推荐配置', high: '高等配置'};

function tierScope(game_id: SupportedGameId) {
  const { name, tiers } = scopes[game_id];
  return { game_id, game_name: name, available_tiers: tiers.map(tier => tierNames[tier]) };
}

export function availableGameTiers(games: GameRequirement[], followupGameId: SupportedGameId | null = null) {
  const ids = new Set([...games.map(game => game.game_id), followupGameId]);
  return [...ids].filter(id => id !== null).map(tierScope);
}

const normalizeName = (name: string) => name.normalize('NFKC').trim().toLowerCase();
const gameKey = (game: GameRequirement) => game.game_id ?? normalizeName(game.raw_game_name);

const compactTitle = (name: string) => normalizeName(name).replace(/[\s:《》“”"]/gu, '');

// Only corroborate the parser's proposed game. Never pick the closest game from the catalog.
function corroboratesTitle(name: string, alias: string): boolean {
  if (/^[a-z]{5,}$/.test(alias) && /^[a-z]+$/.test(name)) {
    if (name.length !== alias.length) return name.length >= Math.max(4, alias.length / 2) && alias.startsWith(name);
    return [...name].filter((letter, i) => letter !== alias[i]).length <= 1;
  }
  if (!/^\p{Script=Han}{2,}$/u.test(alias)) return false;
  // Keep both ends when shortening a title (黑神话悟空 → 黑悟空).
  if (name.length >= 3 && name.length < alias.length && name[0] === alias[0] && alias.endsWith(name.slice(1))) return true;
  if (!pinyin.isSupported()) return false;
  const pronunciation = pinyin.convertToPinyin(alias, ' ', true);
  if (/^[a-z]+$/.test(name)) {
    const syllables = pronunciation.split(' ');
    return name === syllables.join('') || (syllables.length >= 3 && name === syllables.map(s => s[0]).join(''));
  }
  return name.length === alias.length && /^\p{Script=Han}+$/u.test(name) &&
    pinyin.convertToPinyin(name, ' ', true) === pronunciation;
}

function gameId(patch: Patch['games'][number]) {
  const raw = normalizeName(patch.raw_game_name);
  if (/手游|手机版|wild-?rift|mobile/.test(raw.replace(/\s+/g, ''))) return null;
  // Ignore a separate email address but keep extra title words that can identify a different game.
  const name = compactTitle(raw.replace(/(?:^|\s)[\w.+%-]+@[\w.-]+\.[a-z]+(?=\s|$)/g, ' '));
  const exact = (Object.keys(scopes) as SupportedGameId[]).find(id =>
    scopes[id].aliases.some(alias => compactTitle(alias) === name));
  if (exact) return exact;
  const proposed = patch.mapped_game_id;
  if (!proposed || !scopes[proposed]) return null;
  return scopes[proposed].aliases.some(alias => corroboratesTitle(name, compactTitle(alias))) ? proposed : null;
}

// A known requested tier is authoritative even if a parser proposes a lower one.
export function identifyRequestedTier(requested: string | null, mapped: GameTierId | null) {
  if (!requested) return mapped;
  if (/官方未收录|最高|极致|超高/.test(requested)) return null;
  if (/推荐|recommended/i.test(requested)) return 'rec';
  if (/最低|minimum/i.test(requested)) return 'min';
  if (/支持配置/.test(requested)) return 'support';
  if (/高等配置/.test(requested)) return 'high';
  return mapped;
}

function resolveTier(game: GameRequirement, requested: string | null, mapped: GameTierId | null): GameRequirement {
  const scope = game.game_id && scopes[game.game_id];
  const namedTier = identifyRequestedTier(requested, mapped);
  const usedDefault = !requested || (game.game_id === 'GAME-03' && namedTier === 'min');
  const tier = usedDefault ? scope?.tiers[0] : namedTier;
  const supported = Boolean(scope && tier && scope.tiers.includes(tier));
  return {
    ...game, requested_tier_raw: requested, resolved_tier_id: supported && tier ? tier : null,
    tier_supported: supported, used_default_tier: usedDefault && supported,
    default_tier_explanation: usedDefault && supported && tier ? `按已收录的${tierNames[tier]}核验` : null,
  };
}

function applyGames(previous: GameRequirement[], patch: Patch, confirmations: ParsedTurnOutput['confirmations']) {
  const action = patch.games_action;
  const games = new Map((action === 'clear' || action === 'replace' ? [] : previous).map(g => [gameKey(g), g]));
  if (action === 'merge' || action === 'replace') {
    for (const game of patch.games) {
      const id = gameId(game);
      const key = id ?? normalizeName(game.raw_game_name);
      const existing = previous.find(g => gameKey(g) === key);
      const updated = {
        raw_game_name: existing?.raw_game_name ?? game.raw_game_name, game_id: id,
        necessity: game.necessity, requested_tier_raw: null, resolved_tier_id: null,
        used_default_tier: false, default_tier_explanation: null, tier_supported: false,
      };
      // Changing necessity alone must not erase a previously specified tier.
      const merged = existing && game.requested_tier_raw === null
        ? {...existing, necessity: game.necessity}
        : resolveTier(updated, game.requested_tier_raw, game.mapped_tier_id);
      games.set(key, merged);
    }
  }
  return [...games.values()].map(game => {
    if (game.game_id && !game.tier_supported && confirmations.accept_fallback_tier_game_ids.includes(game.game_id)) {
      return resolveTier(game, null, null);
    }
    return game;
  });
}

export function applyBudget(old: BudgetConstraint, patch: Patch): BudgetConstraint {
  if (patch.budget_action === 'clear') return {kind: 'none'};
  if (patch.budget_action !== 'set') return old;
  const first = patch.budget_value_1, second = patch.budget_value_2;
  if (first === null) throw new Error('缺少本轮预算数值');
  const preserve = patch.budget_preserves_existing_nature && second === null && old.kind !== 'none';
  const kind = preserve ? old.kind : patch.budget_kind;
  const floor = 'hard_min_cny' in old ? old.hard_min_cny : old.kind === 'hard_min' ? old.min_cny : null;
  switch (kind) {
    case 'hard_max': return {kind, max_cny: first, hard_min_cny: second ?? floor};
    case 'hard_min':
      if (old.kind === 'hard_max' || old.kind === 'target_with_hard_max' || old.kind === 'preferred_range') {
        return {...old, hard_min_cny: first};
      }
      return {kind, min_cny: first};
    case 'target': return {kind, target_cny: first, accepted_over_target: old.kind === kind && old.target_cny === first && old.accepted_over_target};
    case 'preferred_range': {
      const low = second === null && old.kind === kind ? old.low_cny : first;
      const high = second ?? (old.kind === kind ? first : null);
      if (high === null) throw new Error('缺少期望区间另一端');
      return {kind, low_cny: low, high_cny: high, hard_min_cny: floor, accepted_over_target:
        old.kind === kind && low === old.low_cny && high === old.high_cny && old.accepted_over_target};
    }
    case 'target_with_hard_max': {
      const max = second ?? (old.kind === kind ? old.hard_max_cny : old.kind === 'hard_max' ? old.max_cny : null);
      if (max === null) throw new Error('缺少硬上限');
      return {kind, target_cny: first, hard_max_cny: max, hard_min_cny: floor};
    }
    default: throw new Error('缺少预算性质');
  }
}

function applyPreferences(previous: SoftPreference[], patch: Patch): SoftPreference[] {
  if (patch.soft_preferences_action === 'keep') return previous;
  if (patch.soft_preferences_action === 'clear') return [];
  const map = new Map((patch.soft_preferences_action === 'merge' ? previous : []).map(p => [p.key, p]));
  for (const pref of patch.soft_preferences) {
    map.set(pref.key, {
      key: pref.key, raw_text: pref.raw_text,
      ...(pref.key === 'brand_preference' ? {brand_values: [...new Set(pref.brand_values ?? [])].sort()} : {}),
      priority: 0,
    });
  }
  return [...map.values()].map((pref, index) => ({...pref, priority: index + 1}));
}

function applyHardware(previous: HardwareConstraints, patch: Patch['hardware_patch']): HardwareConstraints {
  const take = <T>(clear: boolean, updated: T | null, prior: T | null) => clear ? null : updated ?? prior;
  return {
    min_ram_gb: take(patch.clear_ram, patch.min_ram_gb, previous.min_ram_gb),
    min_storage_gb: take(patch.clear_storage, normalizeStorageGb(patch.min_storage_gb), previous.min_storage_gb),
    max_weight_kg: take(patch.clear_weight, patch.max_weight_kg, previous.max_weight_kg),
    min_refresh_hz: take(patch.clear_refresh_hz, patch.min_refresh_hz, previous.min_refresh_hz),
    screen_size_min_in: take(patch.clear_screen_size, patch.screen_size_min_in, previous.screen_size_min_in),
    screen_size_max_in: take(patch.clear_screen_size, patch.screen_size_max_in, previous.screen_size_max_in),
    os_family: take(patch.clear_os, patch.os_family, previous.os_family),
  };
}

function comparable(req: EffectiveRequirements) {
  return {
    budget: req.budget, hardware: req.hardware,
    games: req.games.map(g => [gameKey(g), g.necessity, g.resolved_tier_id,
      g.tier_supported ? null : g.requested_tier_raw]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
    unsupported_non_gaming_use_raw: req.unsupported_non_gaming_use_raw ?? null,
    soft_preferences: req.soft_preferences.map(p => [p.key, p.priority, p.brand_values ?? []]),
    mentioned_attributes: req.mentioned_attributes, experience_target: req.experience_target,
  };
}

function rangeConflict(req: EffectiveRequirements): string | null {
  const budget = req.budget;
  if ((budget.kind === 'hard_max' && budget.hard_min_cny !== null && budget.hard_min_cny > budget.max_cny)
     || (budget.kind === 'target_with_hard_max' && (budget.target_cny > budget.hard_max_cny || (budget.hard_min_cny ?? 0) > budget.hard_max_cny))
     || (budget.kind === 'preferred_range' && budget.low_cny > budget.high_cny)) {
    return '请确认预算边界，当前金额区间有冲突。';
  }
  const {screen_size_min_in: min, screen_size_max_in: max} = req.hardware;
  return min !== null && max !== null && min > max ? '请确认屏幕尺寸的最小值与最大值。' : null;
}

function collectGaps(req: EffectiveRequirements, conflict: string | null) {
  const gaps: PendingConfirmation[] = [];
  function add(type: PendingConfirmationType, summary: string, suffix = '', metadata?: PendingConfirmation['metadata']) {
    gaps.push({id: type + suffix, type, summary, blocking_r01: true, ...(metadata ? {metadata} : {})});
  }
  if (!req.unsupported_non_gaming_use_raw && !req.games.some(g => g.necessity !== 'optional')) {
    add('missing_game', '需要确认必玩游戏，支持英雄联盟、无畏契约、原神、黑神话：悟空。');
  }
  for (const game of req.games) {
    if (game.necessity === 'ambiguous') add('game_necessity_ambiguity', `请确认${game.raw_game_name}是否必玩。`, ':' + gameKey(game), {game_name: game.raw_game_name});
    if (game.necessity === 'required' && game.game_id && !game.tier_supported) {
      const { game_name, available_tiers } = tierScope(game.game_id);
      add('unsupported_tier', `${game_name}未收录该档位，目前可核验${available_tiers.join('、')}。`, ':' + game.game_id,
        {game_name, requested_tier: game.requested_tier_raw ?? '', available_tiers});
    }
  }
  if (req.experience_target && !req.experience_target.accepted_verifiable_scope) {
    const available = availableGameTiers(req.games).map(scope => `《${scope.game_name}》仅收录${scope.available_tiers.join('、')}。`);
    add('experience_scope', `需要确认是否接受仅按配置门槛核验。${available.join('')}`);
  }
  if (conflict) add('requirement_conflict', conflict, '', {conflict_detail: conflict});
  return gaps;
}

const fieldLabels: Record<keyof ReturnType<typeof comparable>, string> = {
  budget: '预算', hardware: '硬件条件', games: '游戏或配置档位', soft_preferences: '选购偏好',
  mentioned_attributes: '关注的配置项', experience_target: '体验要求', unsupported_non_gaming_use_raw: '选购用途',
};

export function reduceRequirementsAndRoute(session: SessionState, parsed: ParsedTurnOutput): Reduction {
  const intents = parsed.intents;
  const idle: Reduction = {substantiveChange: false, changedFields: [], shortcut: null};
  if (intents.length === 1) {
    if (intents[0] === 'reset_task') return {...idle, shortcut: 'reset'};
    if (intents[0] === 'end_task') { session.task_ended = true; return {...idle, shortcut: 'end_task'}; }
    if (intents[0] === 'cancel_comparison') { session.last_comparison_table = null; return {...idle, shortcut: 'cancel_comparison'}; }
    if (intents[0] === 'load_more') return {...idle, shortcut: 'load_more'};
  }
  if (parsed.is_hypothetical_only || !intents.some(i => i === 'shopping_requirement' || i === 'answer_clarification' || i === 'modify_requirements')) return idle;
  if (session.task_ended && intents.includes('shopping_requirement')) {
    // Keep the transport lock and monotonic client revision while clearing the previous task.
    const {session_epoch, session_id, in_flight, created_at} = session;
    const revision = session.requirements.requirement_revision;
    Object.assign(session, freshSession(session_id, session_epoch), {in_flight, created_at});
    session.requirements.requirement_revision = revision;
  }
  const prev = session.requirements, next = structuredClone(prev);
  const p = parsed.requirement_patch;
  const confirm = parsed.confirmations;
  next.budget = applyBudget(prev.budget, p);
  if ('accepted_over_target' in next.budget && confirm.accept_over_target_budget !== null &&
      session.pending_confirmations.some(g => g.type === 'over_target_budget')) {
    next.budget = {...next.budget, accepted_over_target: confirm.accept_over_target_budget};
  }
  next.games = applyGames(prev.games, p, confirm);
  const nonGamingUse = p.unsupported_non_gaming_use_raw?.trim();
  if (nonGamingUse && !p.games.length) {
    next.unsupported_non_gaming_use_raw = nonGamingUse;
    next.games = [];
    next.experience_target = null;
  } else if (next.games.length || intents.includes('modify_requirements') || p.games_action === 'replace') {
    next.unsupported_non_gaming_use_raw = null;
  }
  next.hardware = applyHardware(prev.hardware, p.hardware_patch);
  next.soft_preferences = applyPreferences(prev.soft_preferences, p);
  next.mentioned_attributes = {
    weight: p.mentioned_weight || next.hardware.max_weight_kg !== null || next.soft_preferences.some(pref => pref.key === 'lighter_weight')
      || (prev.mentioned_attributes.weight && !p.hardware_patch.clear_weight && p.soft_preferences_action !== 'clear'),
    screen: p.mentioned_screen || next.hardware.min_refresh_hz !== null || next.hardware.screen_size_max_in !== null
      || next.hardware.screen_size_min_in !== null || next.soft_preferences.some(pref => ['higher_refresh','larger_screen','smaller_screen'].includes(pref.key))
      || (prev.mentioned_attributes.screen && !p.hardware_patch.clear_screen_size && !p.hardware_patch.clear_refresh_hz && p.soft_preferences_action !== 'clear'),
  };
  if (!next.unsupported_non_gaming_use_raw && p.experience_target_raw && p.experience_target_raw !== prev.experience_target?.raw_text) {
    next.experience_target = {raw_text: p.experience_target_raw, accepted_verifiable_scope: false};
  }
  if (next.experience_target && confirm.accept_verifiable_experience_scope !== null &&
      session.pending_confirmations.some(g => g.type === 'experience_scope')) {
    next.experience_target.accepted_verifiable_scope = confirm.accept_verifiable_experience_scope;
  }
  const before = comparable(prev), after = comparable(next);
  const keys = Object.keys(after) as Array<keyof typeof after>;
  const changedFields = keys.filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  const conflict = rangeConflict(next) ?? p.detected_conflict_detail;
  const oldConflict = session.pending_confirmations.find(g => g.type === 'requirement_conflict');
  const addressesConditions = changedFields.some(field => ['budget', 'hardware', 'games', 'experience_target', 'unsupported_non_gaming_use_raw'].includes(field));
  const conflictDetail = conflict ?? (!addressesConditions ? oldConflict?.summary : null) ?? null;
  const pending = collectGaps(next, conflictDetail);
  const gapChanged = conflictDetail !== (oldConflict?.summary ?? null);
  const changesQualification = changedFields.some(field => ['budget', 'hardware', 'games', 'unsupported_non_gaming_use_raw'].includes(field));
  if (!changesQualification) pending.push(...session.pending_confirmations.filter(g => g.type === 'over_target_budget'));
  const substantiveChange = changedFields.length > 0 || gapChanged;
  if (!substantiveChange) {
    session.pending_confirmations = pending;
    return idle;
  }

  next.requirement_revision += 1;
  const labels = changedFields.map(k => fieldLabels[k]);
  if (gapChanged) labels.push('条件冲突');
  next.last_change_summary = prev.requirement_revision > 0 ? `已更新${labels.join('、')}，按当前条件重新核验。` : null;
  session.requirements = next;
  session.pending_confirmations = pending;
  session.current_batch_sku_ids = [];
  session.current_batch_cards = null;
  session.last_comparison_table = null;
  session.shown_sku_ids = [];
  session.ranked_qualified_sku_ids = [];
  // Keep prior evaluation details tagged with their original revision for incremental reuse.
  return {substantiveChange, changedFields: [...changedFields, ...(gapChanged ? ['requirement_conflict'] : [])], shortcut: null};
}
