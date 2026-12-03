import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { parseTurn } from './driver';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_PROMPT } from '@/agent/prompts';
import { CapabilityClarificationArgsSchema } from '@/agent/schemas';
import type { LlmRequest } from '@/lib/openai';

type JsonRecord = Record<string, unknown>;
function assertStrict(node: unknown) {
  if (!node || typeof node !== 'object') return;
  const record = node as JsonRecord;
  expect(record).not.toHaveProperty('nullable');
  if (record.properties) {
    expect(record.additionalProperties).toBe(false);
    expect((record.required as string[]).slice().sort()).toEqual(Object.keys(record.properties).sort());
  }
  Object.values(node).forEach(assertStrict);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('keeps the exact System Prompt from the approved engineering baseline', () => {
  const chapter = readFileSync('docs/03_Agent_Harness.md', 'utf8').split('## 五、System Prompt')[1]!;
  expect(SYSTEM_PROMPT).toBe(chapter.match(/```markdown\n([\s\S]*?)\n```/)![1]);
});

describe.each(['chat_completions', 'responses'] as const)('%s wire contract', protocol => {
  it.each<LlmRequest['mode']>(['parse', 'batch', 'compare', 'decide'])('sends the strict %s request and records usage', async mode => {
    vi.stubEnv('OPENAI_API_KEY', 'offline-test-only');
    vi.stubEnv('OPENAI_BASE_URL', 'https://offline.invalid/v1');
    vi.stubEnv('OPENAI_MODEL', 'gpt-6.2-sol');
    vi.stubEnv('OPENAI_API_PROTOCOL', protocol);
    const output = {cards: []};
    const args = {question: '想玩哪款游戏？', target_gap: 'missing_game'};
    const fn = {name: 'ask_clarification', arguments: JSON.stringify(args)};
    const response = protocol === 'responses' ? {
      object: 'response', output: mode === 'decide'
        ? [{type: 'function_call', ...fn}] : [{type: 'message', content: [{type: 'output_text', text: JSON.stringify(output)}]}],
      usage: {input_tokens: 10, output_tokens: 3, total_tokens: 13},
    } : {
      choices: [{message: mode === 'decide'
        ? {tool_calls: [{type: 'function', function: fn}]} : {content: JSON.stringify(output)}}],
      usage: {prompt_tokens: 10, completion_tokens: 3, total_tokens: 13},
    };
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response));
    vi.stubGlobal('fetch', mockFetch);
    const {openaiClient} = await import('@/lib/openai');
    const result = await openaiClient.call({
      mode, context: {user_input: '合成文本'},
      ...(mode === 'decide' ? {tools: ['query_products', 'query_game_rules', 'ask_clarification', 'submit_reply']} : {}),
    }, new AbortController().signal);
    expect(result).toEqual({
      output: mode === 'decide' ? [{name: fn.name, arguments: args}] : output,
      usage: {prompt_tokens: 10, completion_tokens: 3, total_tokens: 13},
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe('https://offline.invalid/v1/' + (protocol === 'responses' ? 'responses' : 'chat/completions'));
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe('gpt-6.2-sol');
    expect(body.store).toBe(false);
    expect(body).not.toHaveProperty('temperature');
    if (protocol === 'responses') expect(body.reasoning).toEqual({effort:'low'});
    else expect(body.reasoning_effort).toBe('low');
    const messages = body.messages ?? body.input;
    expect(messages[0]).toEqual({role: 'system', content: SYSTEM_PROMPT});
    expect(messages.at(-1).role).toBe('user');
    expect(JSON.stringify(body)).not.toContain('offline-test-only');
    if (mode === 'decide') {
      expect(body.tool_choice).toBe('required');
      expect(body.parallel_tool_calls).toBe(true);
      expect(body.tools).toHaveLength(4);
      for (const tool of body.tools) {
        const spec = tool.function ?? tool;
        expect(spec.strict).toBe(true);
        assertStrict(spec.parameters);
        const validate = new Ajv().compile(spec.parameters);
        if (spec.name === 'query_products') {
          const empty = {requirement_revision:1,mode:'catalog_all',sku_ids:null,include_sources:true};
          expect(validate(empty)).toBe(true);
          expect(validate({...empty,sku_ids:'wrong'})).toBe(false);
          expect(validate({...empty,sku_ids:[1]})).toBe(false);
        } else if (spec.name === 'query_game_rules') {
          const query = (tier: unknown) => ({requirement_revision:1,queries:[{game_id:'GAME-01',tier_id:tier}]});
          expect(validate(query(null))).toBe(true);
          expect(validate(query(42))).toBe(false);
        } else if (spec.name === 'ask_clarification') {
          expect(spec.parameters.properties).not.toHaveProperty('answer_text');
          expect(validate(args)).toBe(true);
          expect(validate({...args,answer_text:'服务范围简答'})).toBe(false);
        } else if (spec.name === 'submit_reply') {
          const empty = {reply_kind:'recommendation',card_copies:null,comparison_copies:null,unable_detail:null,answer_text:null};
          expect(validate(empty)).toBe(true);
          expect(validate({...empty,answer_text:12})).toBe(false);
          expect(validate({...empty,unable_detail:{}})).toBe(false);
          expect(validate({...empty,card_copies:[{sku_id:'x',highlights:[],limitations:[]}]})).toBe(false);
        }
      }
    } else {
      expect(body.tools).toBeUndefined();
      const spec = body.response_format?.json_schema ?? body.text?.format;
      expect(spec.strict).toBe(true);
      assertStrict(spec.schema);
      if (mode === 'parse') {
        const budgetGuide = spec.schema.properties.requirement_patch.properties.budget_kind.description;
        expect(budgetGuide).toMatch(/预算\s*12000[^。；]*hard_max/);
        expect(budgetGuide).toMatch(/9000\s*左右[^。；]*target/);
        expect(budgetGuide).toContain('budget_preserves_existing_nature');
        const validate = new Ajv().compile(spec.schema);
        const turn = parseTurn(['shopping_requirement']);
        expect(validate(turn)).toBe(true);
        // Each nullable scalar still rejects a different type or an invalid enum/boundary.
        for (const patch of [{budget_value_1:0},{budget_value_1:'10000'},
          {budget_kind:'unknown'},{experience_target_raw:false}]) {
          expect(validate({...turn,requirement_patch:{...turn.requirement_patch,...patch}})).toBe(false);
        }
        expect(validate({...turn,confirmations:{...turn.confirmations,accept_over_target_budget:'yes'}})).toBe(false);
      }
    }
  });

  it('requires a separate scope answer when continuing a pending clarification', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'offline-test-only');
    vi.stubEnv('OPENAI_BASE_URL', 'https://offline.invalid/v1');
    vi.stubEnv('OPENAI_API_PROTOCOL', protocol);
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(
      protocol === 'responses' ? {object:'response',output:[]} : {choices:[{message:{tool_calls:[]}}]},
    ));
    vi.stubGlobal('fetch', mockFetch);
    const {openaiClient} = await import('@/lib/openai');
    await openaiClient.call({
      mode:'decide', context:{}, tools:['ask_clarification'], answerCapabilities:true,
    }, new AbortController().signal);
    const body = JSON.parse(String(mockFetch.mock.calls[0]![1]?.body));
    const tool = body.tools[0].function ?? body.tools[0];
    expect(tool.name).toBe('ask_clarification');
    expect(tool.description).toContain('answer_text');
    expect(tool.strict).toBe(true);
    assertStrict(tool.parameters);
    expect(tool.parameters.required).toContain('answer_text');
    const validate = new Ajv().compile(tool.parameters);
    const gap = {question:'你最想玩哪款游戏？', target_gap:'missing_game'};
    expect(validate(gap)).toBe(false);
    expect(validate({...gap,answer_text:''})).toBe(false);
    expect(validate({...gap,answer_text:'按已收录配置核验。',question:' '})).toBe(false);
    expect(validate({...gap,answer_text:'  '})).toBe(false);
    expect(validate({...gap,answer_text:'可以按已收录的游戏配置核验。'})).toBe(true);
    expect(CapabilityClarificationArgsSchema.safeParse({...gap,answer_text:'  '}).success).toBe(false);
  });
});

it('uses one native Responses call for official SOL tools in Chat mode', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'offline-test-only');
  vi.stubEnv('OPENAI_BASE_URL', 'https://api.openai.com/v1');
  vi.stubEnv('OPENAI_MODEL', 'gpt-6.2-sol');
  vi.stubEnv('OPENAI_API_PROTOCOL', 'chat_completions');
  const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({object:'response',output:[]}));
  vi.stubGlobal('fetch', mockFetch);
  const {openaiClient} = await import('@/lib/openai');
  await openaiClient.call({mode:'decide',context:{},tools:['query_products','query_game_rules']},new AbortController().signal);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  const [url,init] = mockFetch.mock.calls[0]!;
  expect(String(url)).toBe('https://api.openai.com/v1/responses');
  expect(JSON.parse(String(init?.body))).toMatchObject({
    reasoning:{effort:'low'},tool_choice:'required',parallel_tool_calls:true,
    tools:[{type:'function',strict:true,name:'query_products'},{type:'function',strict:true,name:'query_game_rules'}],
  });
});

it.each(['chat_completions', 'responses'] as const)('keeps explicitly selected models’ sampling settings on %s', async protocol => {
  vi.stubEnv('OPENAI_API_KEY', 'offline-test-only');
  vi.stubEnv('OPENAI_BASE_URL', 'https://offline.invalid/v1');
  vi.stubEnv('OPENAI_MODEL', 'custom-compatible-model');
  vi.stubEnv('OPENAI_API_PROTOCOL', protocol);
  const response = protocol === 'chat_completions'
    ? {choices:[{message:{content:'{}'}}]} : {object:'response',output:[]};
  const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(response));
  vi.stubGlobal('fetch', mockFetch);
  const {openaiClient} = await import('@/lib/openai');
  for (const mode of ['parse','batch'] as const) {
    await openaiClient.call({mode,context:{}},new AbortController().signal);
  }
  const requests = mockFetch.mock.calls.map(([,init]) => JSON.parse(String(init?.body)));
  expect(requests.map(request => request.temperature)).toEqual([0,0.2]);
  for (const request of requests) {
    expect(request).not.toHaveProperty('reasoning');
    expect(request).not.toHaveProperty('reasoning_effort');
  }
});

it('discards gateway error details and headers while preserving retry classification', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'secret-test-fixture-only');
  vi.stubEnv('OPENAI_BASE_URL', 'https://offline.invalid/v1');
  const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    error: {message: 'Gateway echoed secret-test-fixture-only and private user text'},
  }, {status: 503, headers: {'x-unsafe': 'private header'}}));
  vi.stubGlobal('fetch', mockFetch);
  const {openaiClient} = await import('@/lib/openai');
  const error = await openaiClient.call({mode: 'parse', context: {}}, new AbortController().signal)
    .then(() => { throw new Error('expected model error'); }, (failure: unknown) => failure);
  expect(error).toMatchObject({status: 503, message: 'Model request failed'});
  expect(JSON.stringify(error) + String(error)).not.toMatch(/secret-test-fixture|private/);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
