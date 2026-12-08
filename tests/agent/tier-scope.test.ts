import { expect, it, vi } from 'vitest';
import { availableGameTiers, reduceRequirementsAndRoute } from '@/agent/requirement-reducer';
import { freshSession } from '@/agent/session-store';
import { queryGameRules } from '@/tools/query-game-rules';
import { Driver, answer, ask, decide, first, league, parse, parseTurn, queries, shopping, unable } from './driver';

const wukong = { ...league, raw_game_name: '黑神话：悟空', mapped_game_id: 'GAME-04' } as const;
const wukongScope = { game_id: 'GAME-04', game_name: '黑神话：悟空', available_tiers: ['最低配置'] };
const leagueScope = { game_id: 'GAME-01', game_name: '英雄联盟', available_tiers: ['最低配置', '推荐配置'] };

it('lists each involved game once, separates official tier names and omits unknown games', () => {
  const session = freshSession('scope');
  reduceRequirementsAndRoute(session, shopping({ games: [
    { ...league, raw_game_name: '原神', mapped_game_id: 'GAME-03' },
    { ...league, raw_game_name: '无畏契约', mapped_game_id: 'GAME-02' },
    { ...league, raw_game_name: '未收录游戏', mapped_game_id: null, necessity: 'optional' },
  ] }));
  expect(availableGameTiers(session.requirements.games, 'GAME-03')).toEqual([
    { game_id: 'GAME-03', game_name: '原神', available_tiers: ['支持配置', '推荐配置'] },
    { game_id: 'GAME-02', game_name: '无畏契约', available_tiers: ['最低配置', '推荐配置', '高等配置'] },
  ]);
  expect(availableGameTiers([])).toEqual([]);
});

it('C037 gives the collected tier name before any query, and keeps the experience gate on refusal', async () => {
  const d = new Driver();
  const initial = shopping({ games: [wukong], experience_target_raw: '必须高画质稳60帧' });
  const question = await d.message('黑神话必须高画质稳60帧', parse(initial),
    decide(ask('experience_scope', '接受仅按最低配置核验吗？')));
  expect(question.response_kind).toBe('clarification');
  expect(d.calls.at(-1)!.context).toMatchObject({ available_game_tiers: [wukongScope], tier_scope_note: expect.stringContaining('不要跨游戏借用档位') });
  expect(d.state.pending_confirmations).toEqual([expect.objectContaining({
    type: 'experience_scope', blocking_r01: true, summary: expect.stringContaining('《黑神话：悟空》仅收录最低配置'),
  })]);
  expect(d.traceEnd().tool_call_count).toBe(0);

  const refusal = parseTurn(['answer_clarification']);
  refusal.confirmations.accept_verifiable_experience_scope = false;
  const result = await d.message('不接受，只要保证稳帧的', parse(refusal), decide(unable('out_of_scope')));
  expect(result).toMatchObject({ response_kind: 'unable_to_recommend', recommendation_batch: null });
  expect(d.calls.at(-1)!.context).toMatchObject({ available_game_tiers: [wukongScope] });
  expect(d.traceEnd().tool_call_count).toBe(0);
});

it('omits the tier vocabulary when no game has been identified', async () => {
  const d = new Driver();
  await d.message('想买游戏本', parse(parseTurn(['shopping_requirement'])), decide(ask()));
  expect(d.calls.at(-1)!.context).not.toHaveProperty('available_game_tiers');
  expect(d.calls.at(-1)!.context).not.toHaveProperty('tier_scope_note');
});

it('queries the explicit unsupported tier even if the parser proposed a supported tier', async () => {
  const lookup = vi.fn(queryGameRules);
  const d = new Driver({queryGameRules: lookup});
  const parsed = shopping({ games: [{...wukong, requested_tier_raw:'推荐配置', mapped_tier_id:'min'}] });
  const result = await d.message('黑神话必须按推荐配置来选', parse(parsed),
    decide([queries(1, 'GAME-04', 'rec')[1]!]),
    decide(ask('unsupported_tier', '是否接受改按已收录的最低配置核验？')));
  expect(lookup.mock.calls.map(([input]) => input)).toEqual([{
    requirement_revision:1, queries:[{game_id:'GAME-04', tier_id:'rec'}],
  }]);
  expect(result.response_kind).toBe('clarification');
  expect(d.state.confirmed_missing_keys).toContain('GAME-04:rec');
  expect(d.state.loaded_game_rule_keys).not.toContain('GAME-04:min');
});

it('C040 distinguishes the follow-up game from existing requirements and still reads its rule', async () => {
  const d = new Driver();
  await d.start();
  const before = structuredClone(d.state.requirements);
  const followup = parseTurn(['single_sku_followup']);
  followup.target_reference = { ...followup.target_reference, scope: 'batch_indices', batch_indices_1based: [1],
    followup_game_id: 'GAME-04', followup_game_name: '黑神话', followup_tier_id: 'min' };
  const result = await d.message('第一款玩黑神话能稳60帧吗？', parse(followup), decide([queries(1, 'GAME-04')[1]!]),
    decide(answer('第一款达到黑神话最低配置，不能验证实际帧率。')));
  expect(result.response_kind).toBe('qa_answer');
  for (const request of d.calls.slice(-2)) {
    expect(request.context).toMatchObject({ available_game_tiers: [leagueScope, wukongScope] });
  }
  expect(d.traceEnd().tool_call_count).toBe(1);
  expect(d.state.requirements).toEqual(before);
  expect(d.state.current_batch_sku_ids).toEqual(first);
});
