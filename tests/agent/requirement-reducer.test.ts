import { expect, it } from 'vitest';
import { reduceRequirementsAndRoute as reduce } from '@/agent/requirement-reducer';
import { freshSession } from '@/agent/session-store';
import { Driver, ask, decide, league, parse, parseTurn, queries, recommendNext, shopping } from './driver';

it('能力咨询保留纯非游戏用途，明确修改需求但未选具体游戏时恢复用途澄清', () => {
  const s = freshSession('demo');
  const purpose = '剪辑视频';
  reduce(s, parseTurn(['shopping_requirement'], {
    budget_action:'set', budget_kind:'hard_max', budget_value_1:8000, unsupported_non_gaming_use_raw:purpose,
  }));
  const previous = structuredClone(s.requirements);
  expect(previous.unsupported_non_gaming_use_raw).toBe(purpose);
  expect(reduce(s, parseTurn(['ask_capabilities'])).substantiveChange).toBe(false);
  expect(s.requirements).toEqual(previous);
  expect(s.pending_confirmations).toEqual([]);
  expect(reduce(s, parseTurn(['modify_requirements'])).substantiveChange).toBe(true);
  expect(s.requirements).toMatchObject({unsupported_non_gaming_use_raw:null, games:[], budget:previous.budget,
    requirement_revision:previous.requirement_revision + 1});
  expect(s.pending_confirmations.map(gap => gap.type)).toEqual(['missing_game']);
});

it('restarts an ended task with fresh facts and clarification allowance while keeping the client revision monotonic', () => {
  const s = freshSession('demo');
  reduce(s, shopping());
  s.clarification_used = 3;
  s.catalog_loaded = true;
  s.current_batch_sku_ids = ['old'];
  s.shown_sku_ids = ['old'];
  reduce(s, parseTurn(['end_task']));
  reduce(s, parseTurn(['shopping_requirement'], {games_action:'merge', games:[
    {...league, mapped_game_id:'GAME-03', raw_game_name:'原神', requested_tier_raw:'最低配置', mapped_tier_id:'min'},
  ]}));
  expect(s).toMatchObject({task_ended:false, session_epoch:1, catalog_loaded:false,
    clarification_used:0, shown_sku_ids:[], current_batch_sku_ids:[], requirements: {
      requirement_revision:2, budget:{kind:'none'}, hardware:{min_ram_gb:null},
      games:[{game_id:'GAME-03',resolved_tier_id:'support',used_default_tier:true}],
    }});
});

it('retains a specified tier when changing only necessity and protects explicit unsupported titles and tiers', () => {
  const s = freshSession('demo');
  reduce(s, shopping({games:[{...league, requested_tier_raw:'推荐配置',mapped_tier_id:'rec'}]}));
  reduce(s, parseTurn(['modify_requirements'], {games_action:'merge',games:[
    {...league,raw_game_name:'《LOL》',necessity:'optional'},
    {...league,raw_game_name:'赛博朋克2077',mapped_game_id:'GAME-01'},
    {...league,raw_game_name:'黑神话',mapped_game_id:'GAME-04',requested_tier_raw:'推荐配置',mapped_tier_id:'min'},
  ]}));
  expect(s.requirements.games.map(g=>[g.game_id,g.resolved_tier_id,g.necessity])).toEqual([
    ['GAME-01','rec','optional'], [null,null,'required'], ['GAME-04',null,'required'],
  ]);
  expect(s.pending_confirmations.map(p=>p.type)).toContain('unsupported_tier');
  const accept = parseTurn(['answer_clarification']);
  accept.confirmations.accept_fallback_tier_game_ids.push('GAME-04');
  reduce(s, accept);
  expect(s.requirements.games[2]?.resolved_tier_id).toBe('min');
});

it.each([
  ['黑猴', null, 'GAME-04', 'min'],
  ['黑悟空', 'GAME-04', 'GAME-04', 'min'],
  ['元神', 'GAME-03', 'GAME-03', 'support'],
  ['元神', null, null, null],
  ['Valerant', 'GAME-02', 'GAME-02', 'min'],
  ['瓦洛兰特', 'GAME-02', 'GAME-02', 'min'],
  ['yxlm', 'GAME-01', 'GAME-01', 'min'],
  ['英雄联盟', 'GAME-02', 'GAME-01', 'min'],
  ['Apex Legends', 'GAME-01', null, null],
  ['LOL Manager', 'GAME-01', null, null],
  ['战神', 'GAME-03', null, null],
  ['瓦尔海姆', 'GAME-02', null, null],
  ['黑神话：钟馗', 'GAME-04', null, null],
  ['英雄联盟手游', 'GAME-01', null, null],
  ['LoL Wild Rift', 'GAME-01', null, null],
] as const)('C095 模式 1 将“%s”映射到 %s 时，按原名证据归约为 %s', (raw, mapped, gameId, tier) => {
  const session = freshSession('game-name');
  reduce(session, parseTurn(['shopping_requirement'], {games_action:'merge', games:[
    {...league, raw_game_name:raw, mapped_game_id:mapped},
  ]}));
  expect(session.requirements.games).toMatchObject([{raw_game_name:raw, game_id:gameId,
    necessity:'required', resolved_tier_id:tier, tier_supported:gameId !== null}]);
});

it('keeps explicit hard floors through a budget edit and blocks contradictory bounds until resolved', () => {
  const s = freshSession('demo');
  reduce(s, shopping({budget_value_2:12000}));
  expect(s.pending_confirmations.map(g=>g.type)).toEqual(['requirement_conflict']);
  reduce(s, parseTurn(['modify_requirements'], {
    soft_preferences_action:'merge',soft_preferences:[{key:'lighter_weight',brand_values:null,raw_text:'更轻'}],
  }));
  expect(s.pending_confirmations.map(g=>g.type)).toContain('requirement_conflict');
  reduce(s, parseTurn(['modify_requirements'], {
    budget_action:'set',budget_kind:null,budget_preserves_existing_nature:true,budget_value_1:13000,
  }));
  expect(s.requirements.budget).toEqual({kind:'hard_max',max_cny:13000,hard_min_cny:12000});
  expect(s.pending_confirmations).toEqual([]);
});

it('accepting an over-target price advances the revision and publishes from cached evidence', async () => {
  const d = new Driver();
  const clarify = await d.message('预算5000左右，想玩LOL', parse(shopping({budget_kind:'target', budget_value_1:5000})),
    decide(queries()), decide(ask('over_target_budget','合格机型参考价从5788元起，能接受超过目标预算吗？')));
  expect(clarify.response_kind).toBe('clarification');
  const before = structuredClone(d.state.requirements);
  const yes = parseTurn(['answer_clarification']);
  yes.confirmations.accept_over_target_budget = true;
  const published = await d.message('可以接受', parse(yes), recommendNext());
  expect(before.budget).toMatchObject({accepted_over_target:false});
  expect(d.state.requirements).toMatchObject({requirement_revision:2,budget:{kind:'target',target_cny:5000,accepted_over_target:true}});
  expect(d.state.pending_confirmations).toEqual([]);
  expect(published.recommendation_batch?.cards).toHaveLength(3);
  expect(d.traceEnd().tool_call_count).toBe(0);
});
