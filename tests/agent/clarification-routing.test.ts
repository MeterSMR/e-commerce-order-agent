import { expect, it } from 'vitest';
import { Driver, answer, ask, decide, dynamic, league, parse, parseTurn, queries, shopping, tool, unable } from './driver';

const scopeQuestion = '是否接受仅按已收录的配置档位核验？';

it.each(['experience_scope', 'unsupported_tier', 'over_target_budget'] as const)(
  'a first-turn refusal signal cannot preempt the first %s question', async gap => {
    const d = new Driver();
    const initial = shopping();
    const reads = [];
    if (gap === 'experience_scope') {
      initial.requirement_patch.experience_target_raw = '必须画质稳定';
      initial.confirmations.accept_verifiable_experience_scope = false;
    } else if (gap === 'unsupported_tier') {
      initial.requirement_patch.games = [{ ...league, raw_game_name: '黑神话', mapped_game_id: 'GAME-04',
        requested_tier_raw: '推荐配置', mapped_tier_id: 'rec' }];
      initial.user_refused_clarification = true;
      reads.push(decide([queries(1, 'GAME-04', 'rec')[1]!]));
    } else {
      initial.requirement_patch.budget_kind = 'target';
      initial.requirement_patch.budget_value_1 = 5000;
      initial.confirmations.accept_over_target_budget = false;
      reads.push(decide(queries()));
    }
    const first = await d.message('这些是我的选购条件', parse(initial), ...reads, decide(ask(gap, '是否接受调整核验条件？')));
    expect(first.response_kind).toBe('clarification');
    expect(d.traceEnd()).toMatchObject({ result_code: 'R03', clarification_used_after: 1 });

    const refusal = parseTurn(['answer_clarification'], {}, { user_refused_clarification: true });
    const reason = gap === 'over_target_budget' ? 'insufficient_requirements' : 'out_of_scope';
    const second = await d.message('不接受，就要原条件', parse(refusal), decide(unable(reason)));
    expect(second.unable_to_recommend?.reason_category).toBe(reason);
    expect(d.traceEnd()).toMatchObject({ result_code: 'R02', clarification_used_after: 1, tool_call_count: 0 });
  },
);

it('a conflict with an unverified required tier exposes a rule lookup and then an actionable clarification correction', async () => {
  const d = new Driver();
  // Reconstruct the three blocking gap types in the archived failure; model tool arguments were not recorded.
  const intent = shopping({
    games: [{...league, mapped_game_id:'GAME-04', raw_game_name:'黑神话', requested_tier_raw:'高画质', mapped_tier_id:'high'},
      {...league, necessity:'optional'}],
    experience_target_raw:'高画质稳 60 帧', detected_conflict_detail:'用户要求的体验没有可核验的档位',
  });
  const rule = {game_id:'GAME-04', tier_id:'high'};
  const res = await d.message('要满足这个游戏的高画质体验', parse(intent),
    dynamic('decide', req => {
      expect(req.context).toMatchObject({expected_reply:'query',unread_game_rules:[rule]});
      expect(req.tools).toContain('query_game_rules');
      expect(req.tools).not.toContain('query_products');
      return unable('out_of_scope');
    }),
    dynamic('decide', req => {
      expect((req.context as {feedback:string}).feedback).toContain('query_game_rules');
      return [tool('query_game_rules',{requirement_revision:1,queries:[rule]})];
    }),
    dynamic('decide', req => {
      expect(req.context).toMatchObject({expected_reply:'clarification'});
      expect(req.tools).toContain('ask_clarification');
      expect(req.tools).not.toContain('query_products');
      return answer('仅能核验已收录档位。');
    }),
    dynamic('decide', req => {
      const feedback = (req.context as {feedback:string}).feedback;
      for (const field of ['ask_clarification','target_gap','experience_scope','question']) expect(feedback).toContain(field);
      return ask('experience_scope',scopeQuestion);
    }));
  expect(res).toMatchObject({response_kind:'clarification',assistant_text:scopeQuestion,recommendation_batch:null});
  expect(d.traceEnd()).toMatchObject({result_code:'R03',format_retry_count:2,tool_call_count:1,clarification_used_after:1});
});

async function waitForScope(d: Driver, gap = 'experience_scope', withConflict = false) {
  const parsed = shopping({ experience_target_raw: '要求固定帧率',
    detected_conflict_detail: withConflict ? '现有条件相互冲突' : null });
  await d.message('要保证固定帧率', parse(parsed), decide(ask(gap, scopeQuestion)));
}

it.each(['refusal','scope'] as const)('an explicit %s flag answers the active scope clarification even when tagged as a challenge', async signal=>{
  const d = new Driver();
  await waitForScope(d);
  const parsed=parseTurn(['challenge_result']);
  if (signal==='refusal') parsed.user_refused_clarification=true;
  else parsed.confirmations.accept_verifiable_experience_scope=false;
  const res=await d.message('不接受按配置来判断',parse(parsed),dynamic('decide',req=>{
    expect(req.tools).toEqual(['submit_reply']);
    expect(req.context).toMatchObject({expected_reply:'unable_to_recommend',expected_reason:'out_of_scope'});
    return unable('out_of_scope');
  }));
  expect(res).toMatchObject({response_kind:'unable_to_recommend',unable_to_recommend:{reason_category:'out_of_scope'}});
  expect(d.traceEnd()).toMatchObject({result_code:'R02',clarification_used_after:1,tool_call_count:0});
});

it.each(['experience_scope', 'requirement_conflict', 'limit'] as const)(
  'the %s case retains the normal R02 reason precedence when a challenge explicitly declines the offered scope', async scenario => {
    const d = new Driver();
    const gap = scenario === 'limit' ? 'experience_scope' : scenario;
    await waitForScope(d, gap, true);
    if (scenario === 'limit') {
      for (let i = 0; i < 2; i++) {
        await d.message('还不确定', parse(parseTurn(['answer_clarification'])), decide(ask(gap, scopeQuestion)));
      }
    }
    const parsed = parseTurn(['challenge_result']);
    parsed.confirmations.accept_verifiable_experience_scope = false;
    const reason = scenario === 'limit' ? 'clarification_exhausted' : 'conflict';
    const result = await d.message('只能按配置的话我不接受', parse(parsed), decide(answer('说明核验范围。')),
      dynamic('decide', req => {
        expect(req.tools).toEqual(['submit_reply']);
        expect(req.context).toMatchObject({expected_reply: 'unable_to_recommend', expected_reason: reason,
          feedback: expect.stringContaining('reply_kind 使用 unable_to_recommend'),
          target_hint: expect.stringContaining('拒绝'), target_sku_ids: []});
        return unable(reason);
      }));
    expect(result.unable_to_recommend?.reason_category).toBe(reason);
    expect(d.traceEnd()).toMatchObject({result_code: 'R02', tool_call_count: 0});
  },
);

it.each(['no refusal','hypothetical','no waiting task','different gap'] as const)(
  'a challenge still gets a factual answer with %s', async scenario=>{
    const d=new Driver();
    if (scenario==='different gap') {
      await d.message('我要买游戏本',parse(parseTurn(['shopping_requirement'])),decide(ask()));
    } else if (scenario!=='no waiting task') {
      await waitForScope(d);
    }
    const parsed=parseTurn(['challenge_result']);
    if (scenario!=='no refusal') parsed.confirmations.accept_verifiable_experience_scope=false;
    if (scenario==='hypothetical') parsed.is_hypothetical_only=true;
    const res=await d.message('为什么不能确定实际表现？',parse(parsed),dynamic('decide',req=>{
      expect(req.context).toMatchObject({expected_reply:'qa_answer'});
      return answer('没有实测依据，只能按已收录档位核验配置。');
    }));
    expect(res.response_kind).toBe('qa_answer');
    expect(d.traceEnd()).toMatchObject({result_code:'QA',tool_call_count:0});
  },
);
