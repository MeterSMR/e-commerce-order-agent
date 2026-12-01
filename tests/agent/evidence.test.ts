import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { loadProducts } from '@/lib/data-loader';
import { queryProducts } from '@/tools/query-products';
import { Driver, answer, comparisons, decide, dynamic, league, parse, parseTurn, queries, recommendNext, shopping, step } from './driver';

it('E18 模拟独显目录中条件价随卡片和表格返回；两个缺分 SKU 的追问上下文明确暂无法比较', async () => {
  // Only the injected in-memory fixture changes. The original 2121879 is an iGPU.
  const catalog = loadProducts().items;
  const condition = catalog.find(p => p.sku_id === 'ZOL-2121879')!;
  const discrete = catalog.find(p => p.sku_id === 'ZOL-2137392')!;
  const d = new Driver({queryProducts: async (req, signal) => {
    const envelope = structuredClone(await queryProducts(req, signal));
    const simulated = envelope.data!.items.find(p => p.sku_id === condition.sku_id)!;
    simulated.specs = {...discrete.specs};
    simulated.benchmarks = {...discrete.benchmarks};
    return envelope;
  }});
  const r = await d.message('最高7000元玩英雄联盟', parse(shopping({budget_value_1:7000})),
    decide(queries()), recommendNext());
  const ids = r.recommendation_batch!.cards.map(c=>c.sku_id);
  expect(ids).toEqual([condition.sku_id,'ZOL-2066357']);
  const note = condition.price.price_conditions!;
  expect(r.recommendation_batch!.cards[0]!.price_condition_note).toContain(note);
  const compared = await d.turn({action:'compare',sku_ids:ids},step('compare',{items:comparisons(ids)}));
  expect(compared.comparison_table!.rows.find(row=>row.key==='price')!.values[0]).toContain(note);
  for (const id of ['ZOL-2173486','ZOL-2173891']) {
    const parsed = parseTurn(['single_sku_followup']);
    parsed.target_reference.scope = 'model_names';
    parsed.target_reference.mentioned_model_names = [id];
    const followup = await d.message(id + '的处理器性能如何？', parse(parsed), dynamic('decide', request => {
      const context = request.context as { products: Array<{sku_id:string; cpu_score:string}> };
      expect(context.products).toHaveLength(1);
      expect(context.products[0]).toMatchObject({sku_id:id, cpu_score:'暂无法比较'});
      return answer('本地资料缺少处理器性能分，暂无法比较。');
    }));
    expect(followup.assistant_text).toContain('暂无法比较');
    expect(d.traceEnd().tool_call_count).toBe(0);
    expect(d.state.shown_sku_ids).not.toContain(id);
  }
  expect(condition.specs.is_dgpu).toBe(false);
});

it('每轮汇总完整保留版本、路由、计数、结论和六维结果，默认匿名化输入及自由文本', async () => {
  const d = new Driver();
  const privateText = '玩家邮箱 demo@example.test，玩英雄联盟，预算10000以内';
  const parsed = shopping({games:[{...league,raw_game_name:'英雄联盟 demo@example.test'}]});
  const r = await d.message(privateText, parse(parsed), decide(queries()), recommendNext());
  const end = d.traceEnd();
  for (const key of [
    'request_id','session_id','requirement_revision','model_name','prompt_version','data_snapshots',
    'effective_requirements','is_substantive_change','changed_fields','pending_confirmations','entry_route',
    'call_mode','action_trace','action_interceptions','publish_gate_interceptions','format_retry_count',
    'tool_statuses','sku_evaluations','unknown_reasons','shown_sku_ids','llm_call_count','tool_call_count',
    'latency_ms','token_usage','estimated_cost','result_code','stop_reason',
  ]) expect(end,key).toHaveProperty(key);
  expect(end).toMatchObject({
    session_id: createHash('sha256').update(d.sessionId).digest('hex').slice(0,12),
    request_id:r.request_id, token_usage:{prompt_tokens:9,completion_tokens:6,total_tokens:15},
    estimated_cost:null, result_code:'R01', stop_reason:'completed',
  });
  expect(end.sku_evaluations).toHaveLength(28);
  expect(end.sku_evaluations).toEqual(expect.arrayContaining([expect.objectContaining({
    sku_id:'ZOL-2137392',hard_overall:'PASS',qualification:'PASS',
    game_checks:expect.arrayContaining([expect.objectContaining({
      key:'GAME-01:min', dimensions:{cpu:'PASS',gpu:'PASS',os:'PASS',ram:'PASS',storage:'PASS',vram:'PASS'},
    })]),
  })]));
  const output = JSON.stringify(d.events);
  expect(output).not.toContain(d.sessionId);
  expect(output).not.toContain('demo@example.test');
  expect(output).not.toMatch(/"reasoning(_content)?"|OPENAI_API_KEY|sk-[a-z\d_-]{15,}/i);
});

it('会话容量优先淘汰最久未用的空闲会话，持锁请求跨 TTL 保留，释放后过期', async () => {
  const { getConfig } = await import('@/agent/config');
  const { SessionStore } = await import('@/agent/session-store');
  const store = new SessionStore({...getConfig(),MAX_IN_MEMORY_SESSIONS:2,SESSION_TTL_MS:10_000});
  const active = store.getOrCreate('active');
  const lock = store.tryAcquireLock(active,'pending');
  expect(lock).toBeTruthy();
  store.getOrCreate('older').task_ended = true;
  store.getOrCreate('newer').task_ended = true;
  expect(store.getOrCreate('active')).toBe(active);
  expect(store.getOrCreate('older').task_ended).toBe(false);
  store.sweep(Date.now()+100_000);
  expect(store.getOrCreate('active')).toBe(active);
  store.releaseLockIfOwner(active,'wrong-id');
  expect(active.in_flight).not.toBeNull();
  store.releaseLockIfOwner(active,'pending');
  store.sweep(Date.now()+100_000);
  expect(store.getOrCreate('active')).not.toBe(active);
});
