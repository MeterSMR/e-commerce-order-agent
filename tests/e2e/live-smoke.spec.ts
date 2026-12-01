import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import { appendFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ChatTurnResponse, EffectiveRequirements, GameRulesFile, ProductCatalogFile, TurnResponseKind,
} from '../../src/lib/types';
import { formatPrice, formatStorage } from '../../src/lib/formatters';
import { evaluateHardConstraints } from '../../src/rules/hard-constraints';
import { evaluateSingleGameSuitability } from '../../src/rules/game-suitability';

test.skip(!process.env.OPENAI_API_KEY?.trim(), '需配置真实 OPENAI_API_KEY');
test.describe.configure({ timeout: 900_000 });

const reference = '预算 10000 元以内，想玩英雄联盟，至少 16GB 内存';
const batches = [
  ['ZOL-2137392','ZOL-2137416','ZOL-2139966'], ['ZOL-2139965','ZOL-2128706','ZOL-2128664'],
  ['ZOL-2130961','ZOL-2066357'],
];
const traceKeys = [
  'request_id', 'session_id', 'requirement_revision', 'model_name', 'prompt_version', 'data_snapshots',
  'effective_requirements','is_substantive_change','changed_fields','pending_confirmations','entry_route',
  'call_mode','action_trace','action_interceptions','publish_gate_interceptions','format_retry_count',
  'tool_statuses','sku_evaluations','unknown_reasons','shown_sku_ids','llm_call_count','tool_call_count',
  'latency_ms','token_usage','estimated_cost','result_code','stop_reason',
];

type Summary = Record<string,unknown> & { effective_requirements:EffectiveRequirements };
const hash = (s:string) => createHash('sha256').update(s).digest('hex');
const skuIds = (r: ChatTurnResponse) => r.recommendation_batch?.cards.map(c=>c.sku_id) ?? [];
function userFacingText(r: ChatTurnResponse) {
  return [r.assistant_text, r.unable_to_recommend?.explanation,
    ...(r.unable_to_recommend?.next_steps ?? []),
    ...(r.recommendation_batch?.cards.flatMap(c=>[...c.highlights,...c.limitations]) ?? []),
    ...(r.comparison_table?.rows.flatMap(row=>row.values) ?? [])].filter(Boolean).join('\n');
}

class LiveSession {
  end!: Summary;
  constructor(private page: Page, private info: TestInfo) {}
  async init() {
    await this.page.goto('/');
    await this.page.getByTestId('widget-launcher').click();
    return this;
  }
  async collect(r: ChatTurnResponse) {
    const dir = path.resolve(process.env.TRACE_DIR || 'evidence/traces');
    const session = hash(r.session_id).slice(0,12);
    const day = new Date().toISOString().slice(0,10).replaceAll('-','');
    const candidates = (await readdir(dir)).filter(f => f.startsWith('local-') && f.includes(session.slice(0,8)) && f.endsWith('.jsonl'));
    const records: Record<string,unknown>[] = [];
    for (const file of candidates) {
      for (const line of (await readFile(path.join(dir,file),'utf8')).trim().split('\n').filter(Boolean)) {
        const event = JSON.parse(line);
        if (event.request_id === r.request_id || event.request_id === hash(r.request_id).slice(0,12)) records.push(event);
      }
    }
    const summary = records.find(e=>e.event_type === 'turn_end');
    expect(summary, '每轮真实响应应有独立 turn_end').toBeDefined();
    for (const key of traceKeys) expect(summary, key).toHaveProperty(key);
    expect(summary!.session_id).toBe(session);
    const jsonl = records.map(e=>JSON.stringify(e)).join('\n')+'\n';
    expect(jsonl).not.toMatch(/"(?:reasoning|reasoning_content|authorization|OPENAI_API_KEY)"\s*:|sk-[A-Za-z0-9_-]{15,}/i);
    expect(jsonl).not.toContain(r.session_id);
    const traceFile = `eval-${day}-${this.info.title.split(' ')[0]}-r${this.info.repeatEachIndex+1}-${session}.jsonl`;
    await appendFile(path.join(dir,traceFile), jsonl);
    this.end = summary as Summary;
  }
  async act(trigger:()=>Promise<void>, expected:TurnResponseKind) {
    const [response] = await Promise.all([
      this.page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/agent/turn', {timeout:75_000}),
      trigger(),
    ]);
    expect(response.status()).toBe(200);
    const turn = await response.json() as ChatTurnResponse;
    await this.collect(turn);
    expect(turn.response_kind, `Trace ${turn.request_id}`).toBe(expected);
    expect(this.end.latency_ms as number).toBeLessThanOrEqual(61_000);
    expect(userFacingText(turn)).not.toMatch(/\b(?:PASS|FAIL|UNKNOWN|R0[1-4]|cpu_mark|g3d_mark|ZOL-\d+)\b|保证.{0,6}帧|(?:保证|必定).{0,6}流畅|全市场最优/);
    if (expected === 'clarification') {
      expect(turn.assistant_text).toBeTruthy();
      expect((turn.assistant_text!.match(/[？?]/g) ?? []).length).toBeLessThanOrEqual(1);
    }
    if (expected === 'recommendation') {
      const catalog:ProductCatalogFile = JSON.parse(await readFile('data/runtime/products.json','utf8'));
      const rules:GameRulesFile = JSON.parse(await readFile('data/runtime/game-rules.json','utf8'));
      const req = this.end.effective_requirements;
      const batch = turn.recommendation_batch!;
      expect(batch.cards.length).toBeGreaterThan(0);
      expect(batch.cards.length).toBeLessThanOrEqual(3);
      expect(batch.batch_header_summary).toMatch(/帧率/);
      expect(turn.price_disclaimer.text).toContain(catalog.meta.price_captured_at);
      expect(req.games.some(g=>g.necessity==='required')).toBe(true);
      for (const card of batch.cards) {
        const p = catalog.items.find(item=>item.sku_id===card.sku_id)!;
        expect(p).toBeDefined();
        expect(evaluateHardConstraints(p,req).overall).toBe('PASS');
        for (const g of req.games.filter(g=>g.necessity==='required')) {
          const game = rules.games.find(item=>item.game_id===g.game_id)!;
          const tier = game.tiers.find(t=>t.tier_id===g.resolved_tier_id)!;
          expect(tier, '必玩游戏按实际确认档位校验').toBeDefined();
          expect(evaluateSingleGameSuitability(p,{...tier,game_name:game.game_name,game_id:game.game_id}).overall).toBe('PASS');
        }
        expect(card.price_label).toBe(formatPrice(p.price));
        expect(card.specs.cpu).toBe(p.specs.cpu_model);
        expect(card.specs.gpu_with_vram).toContain(p.specs.gpu_model);
        expect(card.specs.storage).toBe(formatStorage(p.specs.storage_gb));
        expect(card.specs.ram).toBe(`${p.specs.ram_gb}GB`);
        expect(card.price_condition_note ?? '').toContain(p.price.price_conditions ?? '');
        await expect(this.page.getByTestId('product-card-'+card.sku_id)).toBeVisible();
      }
    }
    return turn;
  }
  async message(text:string, expected:TurnResponseKind) {
    await this.page.getByTestId('chat-input').fill(text);
    return this.act(()=>this.page.getByTestId('chat-send-btn').click(), expected);
  }
  click(id:string, expected:TurnResponseKind) {
    return this.act(()=>this.page.getByTestId(id).click(),expected);
  }
}

test('E01-E02 S01 明确需求与完整分批', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  expect(skuIds(await live.message(reference,'recommendation'))).toEqual(batches[0]);
  expect(live.end.tool_call_count).toBe(2);
  for (const ids of batches.slice(1)) {
    expect(skuIds(await live.click('load-more-btn','recommendation'))).toEqual(ids);
    expect(live.end).toMatchObject({tool_call_count:0,call_mode:'mode3_direct'});
  }
  await live.click('load-more-btn','exhausted_batch');
  expect(live.end.llm_call_count).toBe(0);
  await expect(page.getByTestId('product-card-'+batches[2]![0])).toBeVisible();
});

for (const [id,question,expected] of [
  ['E03','预算不能超过12000，玩原神',/支持配置/],
  ['E04a','预算9000左右，想玩黑神话：悟空',/最低配置/],
  ['E04b','预算10000以内，玩无畏契约高等配置',/高等配置/],
] as const) {
  test(id+' S01 真实游戏档位与合格首批', async ({page},info)=>{
    const live = await new LiveSession(page,info).init();
    const r = await live.message(question,'recommendation');
    expect(r.recommendation_batch?.batch_header_summary).toMatch(expected);
    if (id==='E03') {
      expect(r.recommendation_batch?.batch_header_summary).toContain('默认');
      expect(skuIds(r)).not.toContain('ZOL-2164760');
    }
  });
}

test('E05 S02 澄清游戏后采用推荐档', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  const q = await live.message('想买台游戏本，预算9000左右','clarification');
  for (const game of ['英雄联盟','无畏契约','原神','黑神话']) expect(q.assistant_text).toContain(game);
  const r = await live.message('玩英雄联盟推荐配置','recommendation');
  expect(r.recommendation_batch?.batch_header_summary).toContain('推荐配置');
});

test('E06 S03 区分必玩与附加游戏', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  expect((await live.message('预算10000以内，主要玩无畏契约，偶尔玩原神','clarification')).assistant_text).toContain('原神');
  const r = await live.message('原神能兼顾更好，不强求','recommendation');
  expect(r.condition_summary.optional_games.join('')).toContain('原神');
  expect(r.recommendation_batch?.cards.every(c=>c.game_suitability_note?.includes('原神'))).toBe(true);
});

for (const [id,question,reply,kind] of [
  ['E07a','预算12000以内，黑神话：悟空必须高画质稳定60帧','我接受只按已经收录的最低配置判断','recommendation'],
  ['E07b','预算12000以内，黑神话：悟空必须高画质稳定60帧','我坚持要保证60帧，不接受只看配置','unable_to_recommend'],
  ['E08a','预算15000以内，要满足黑神话：悟空推荐配置','不，我只接受推荐配置','unable_to_recommend'],
  ['E08b','预算15000以内，要满足黑神话：悟空推荐配置','同意只按最低配置核验','recommendation'],
] as const) {
  test(id+' S04 体验或未收录档位等待确认', async ({page},info)=>{
    const live = await new LiveSession(page,info).init();
    const r = await live.message(question,'clarification');
    expect(r.recommendation_batch).toBeNull();
    if (id.startsWith('E08')) {
      expect(live.end.tool_statuses).toEqual(expect.arrayContaining([expect.objectContaining({
        tool:'query_game_rules',status:'ok',
      })]));
    }
    await live.message(reply,kind);
  });
}

test('E09 S02 满三轮后仍能接受主动补齐', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  for (const text of ['买游戏本','随便','你定']) await live.message(text,'clarification');
  const r = await live.message('都行','unable_to_recommend');
  expect(r.unable_to_recommend?.reason_category).toBe('clarification_exhausted');
  await live.message('预算8000，玩无畏契约','recommendation');
  expect(live.end.clarification_used_after).toBe(3);
});

for (const [id,question,category] of [
  ['E10','预算5000以内，玩无畏契约最低配置','insufficient_evidence'],
  ['E11','预算4000以内，必须满足黑神话：悟空最低配置','no_match'],
  ['E21a','想玩赛博朋克2077，预算10000','out_of_scope'],
] as const) {
  test(id+' S07 无法推荐时给出准确原因', async ({page},info)=>{
    const live = await new LiveSession(page,info).init();
    const r = await live.message(question,'unable_to_recommend');
    expect(r.unable_to_recommend?.reason_category).toBe(category);
    if (id==='E10') expect(r.unable_to_recommend?.explanation).toMatch(/位数|64\s*位/);
    await expect(page.getByTestId('error-retry-btn')).toHaveCount(0);
  });
}

test('E12 S07 超目标预算等待明确同意',async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  const r = await live.message('预算5000左右，想玩英雄联盟','clarification');
  expect(r.assistant_text).toMatch(/5,?788/);
  await live.message('不接受超预算的机型','unable_to_recommend');
});

test('E13-E14 S05 比较、跨批与跨游戏单款追问',async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  const r = await live.message(reference,'recommendation');
  const pair = skuIds(r).slice(0,2);
  for (const id of pair) await page.getByTestId('compare-checkbox-'+id).check();
  const ui = await live.click('compare-submit-btn','comparison');
  expect(ui.comparison_table?.sku_ids).toEqual(pair);
  expect(live.end.tool_call_count).toBe(0);
  const natural = await live.message('对比前两款','comparison');
  expect(natural.comparison_table?.sku_ids).toEqual(pair);
  expect(natural.comparison_table?.rows.find(row=>row.key==='cpu')?.values[0]).toContain('49,385');
  expect(natural.comparison_table?.footer_note).toContain('不代表实际画质与帧率');
  await live.message('对比第1款和ROG 25999那台','qa_answer');
  const qa = await live.message('第二款多重？价格哪来的？','qa_answer');
  expect(qa.assistant_text).toMatch(/2\.5/);
  expect(qa.assistant_text).toMatch(/中关村|ZOL/i);
  expect(live.end.tool_call_count).toBe(0);
  await live.message('第二款能玩黑神话吗？','qa_answer');
  expect(live.end.tool_call_count).toBe(1);
  expect(live.end.requirement_revision).toBe(r.requirement_revision);
  expect(live.end.effective_requirements.games).toHaveLength(1);
  const alone = await live.message('改成最高6000元，其他不变','recommendation');
  expect(skuIds(alone)).toEqual(['ZOL-2066357']);
  expect((await live.message('对比一下','qa_answer')).comparison_table).toBeNull();
});

test('E15 S06 提高硬上限重新纳入已排除候选', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  await live.message('预算9000以内，内存至少32GB，玩英雄联盟','unable_to_recommend');
  const r = await live.message('预算改成10000，其他不变','recommendation');
  expect(skuIds(r)).toEqual(['ZOL-2128664','ZOL-2130961']);
  expect(live.end.tool_call_count).toBe(0);
});

test('E16-E17 S06 同义改写、假设、软偏好与复合意图', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  const r = await live.message(reference,'recommendation');
  for (const text of ['最高一万元，玩LOL，内存16G以上','如果提到12000会不会好很多']) {
    const unchanged = await live.message(text,'qa_answer');
    expect(unchanged.requirement_revision).toBe(r.requirement_revision);
    expect(unchanged.preserve_current_batch).toBe(true);
  }
  const lighter = await live.message('我更看重轻薄一点','recommendation');
  expect(skuIds(lighter)[0]).toBe('ZOL-2130961');
  expect(live.end.tool_call_count).toBe(0);
  const mixed = await live.message('预算改12000，顺便问支持哪些游戏','recommendation');
  const rendered = [mixed.assistant_text,mixed.recommendation_batch?.change_notice,userFacingText(mixed)].join(' ');
  for (const game of ['英雄联盟','原神','无畏契约','黑神话']) expect(rendered).toContain(game);
});

test('E21b S07 无关咨询保留批次、重新开始清空', async ({page},info)=>{
  const live = await new LiveSession(page,info).init();
  await live.message(reference,'recommendation');
  const qa = await live.message('写个上海三日游攻略','qa_answer');
  expect(qa.preserve_current_batch).toBe(true);
  expect(live.end.tool_call_count).toBe(0);
  const [reset] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/agent/reset')),
    page.getByTestId('widget-reset-btn').click()]);
  expect((await reset.json()).response_kind).toBe('reset_done');
  await expect(page.getByTestId('welcome-empty-state')).toBeVisible();
  await expect(page.getByTestId('recommendation-batch')).toHaveCount(0);
});
