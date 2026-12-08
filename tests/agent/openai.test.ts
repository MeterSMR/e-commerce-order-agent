import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { Driver, answer, decide, parse, parseTurn } from './driver';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  vi.stubEnv('MODEL_PROVIDER', undefined);
});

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
    if (mode !== 'parse') {
      expect(messages[1]).toMatchObject({role: 'system', content: expect.stringContaining('本机事实或对应游戏档位的核验结果')});
    }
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

it('defaults to official OpenAI Chat and uses native Responses for SOL tools', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'offline-test-only');
  vi.stubEnv('ARK_API_KEY', 'inactive-ark-key');
  vi.stubEnv('OPENAI_BASE_URL', undefined);
  vi.stubEnv('OPENAI_MODEL', undefined);
  vi.stubEnv('OPENAI_API_PROTOCOL', undefined);
  const {getModelConfig} = await import('@/lib/model-config');
  expect(getModelConfig()).toEqual({
    provider:'openai', model:'gpt-6.2-sol', apiKey:'offline-test-only',
    baseURL:'https://api.openai.com/v1', protocol:'chat_completions',
  });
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
  vi.stubEnv('OPENAI_MODEL', 'kimi-k3-1-pro-261024');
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

describe('Ark and OpenAI profile isolation', () => {
  const arkModel = 'kimi-k3-1-pro-261024';
  const arkBase = 'https://ark.cn-beijing.volces.com/api/v3';

  it.each<LlmRequest['mode']>(['parse','decide','batch','compare'])('sends %s only to Ark Responses when Ark is selected', async mode => {
    vi.stubEnv('MODEL_PROVIDER', 'ark');
    vi.stubEnv('ARK_API_KEY', 'ark-offline-key');
    vi.stubEnv('OPENAI_API_KEY', 'openai-offline-key');
    vi.stubEnv('OPENAI_BASE_URL', 'https://wrong.invalid/v1');
    vi.stubEnv('OPENAI_MODEL', 'wrong-model');
    vi.stubEnv('OPENAI_API_PROTOCOL', 'invalid-protocol');
    vi.stubEnv('OPENAI_ORG_ID', 'other-org');
    vi.stubEnv('OPENAI_PROJECT_ID', 'other-project');
    vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Other-Key: other-secret\nAuthorization: Bearer wrong-key');
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({object:'response', output:[]}));
    vi.stubGlobal('fetch', mockFetch);
    const {openaiClient} = await import('@/lib/openai');
    await openaiClient.call({mode, context:{}, tools:['submit_reply']}, new AbortController().signal);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe(arkBase + '/responses');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer ark-offline-key');
    for (const name of ['openai-organization', 'openai-project', 'x-other-key']) expect(headers.has(name)).toBe(false);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({model:arkModel, store:false});
    expect(body).not.toHaveProperty('temperature');
    expect(body.reasoning).toEqual({effort:'low'});
    if (mode === 'decide') {
      expect(body).toMatchObject({tools:[{name:'submit_reply', strict:true}], tool_choice:'required', parallel_tool_calls:true});
      assertStrict(body.tools[0].parameters);
    } else {
      expect(body.text.format).toMatchObject({type:'json_schema', strict:true});
      assertStrict(body.text.format.schema);
    }
  });

  it('rejects unknown providers and missing selected credentials before any request', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', mockFetch);
    const {getModelConfig} = await import('@/lib/model-config');
    const {openaiClient} = await import('@/lib/openai');
    for (const provider of ['ark','openai']) {
      vi.stubEnv('MODEL_PROVIDER', provider);
      vi.stubEnv('ARK_API_KEY', provider === 'ark' ? '  ' : 'fixture-ark');
      vi.stubEnv('OPENAI_API_KEY', provider === 'openai' ? '' : 'fixture-openai');
      expect(getModelConfig()).toMatchObject({provider, apiKey:''});
      await expect(openaiClient.call({mode:'parse',context:{}}, new AbortController().signal)).rejects.toThrow();
    }
    vi.stubEnv('MODEL_PROVIDER','typo');
    expect(getModelConfig).toThrow('MODEL_PROVIDER must be ark or openai');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('switches endpoint and bearer credential and picks up credential rotation without a module reload', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'fixture-openai');
    vi.stubEnv('OPENAI_MODEL', undefined);
    vi.stubEnv('OPENAI_BASE_URL', undefined);
    vi.stubEnv('OPENAI_API_PROTOCOL', undefined);
    vi.stubEnv('OPENAI_CUSTOM_HEADERS', undefined);
    vi.stubEnv('ARK_API_KEY', 'fixture-ark');
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async url => Response.json(
      String(url).endsWith('/responses') ? {object:'response',output:[]} : {choices:[{message:{content:'{}'}}]}));
    vi.stubGlobal('fetch', mockFetch);
    const {getOpenAIClient,openaiClient} = await import('@/lib/openai');
    for (const [provider, key] of [['openai','fixture-openai'],['ark','fixture-ark'],['ark','rotated-ark']] as const) {
      vi.stubEnv('MODEL_PROVIDER',provider);
      if (provider === 'ark') vi.stubEnv('ARK_API_KEY',key);
      expect(getOpenAIClient()).toBe(getOpenAIClient());
      await openaiClient.call({mode:'parse',context:{}}, new AbortController().signal);
      const [url, init] = mockFetch.mock.calls.at(-1)!;
      expect(String(url)).toBe(provider === 'ark' ? arkBase + '/responses' : 'https://api.openai.com/v1/chat/completions');
      expect(JSON.parse(String(init?.body)).model).toBe(provider === 'ark' ? arkModel : 'gpt-6.2-sol');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + key);
    }
  });

  it.each(['ark','openai'] as const)('labels %s traces and redacts both opaque credentials when raw input is enabled', async provider => {
    vi.stubEnv('MODEL_PROVIDER', provider);
    vi.stubEnv('OPENAI_MODEL', 'fixture-openai-model');
    vi.stubEnv('ARK_API_KEY', 'opaque.ark+fixture');
    vi.stubEnv('OPENAI_API_KEY', 'opaque.openai+fixture');
    vi.stubEnv('TRACE_INCLUDE_RAW_USER_TEXT','true');
    vi.stubEnv('ENABLE_TRACE_LOG','false');
    const d = new Driver();
    await d.message('opaque.ark+fixture opaque.openai+fixture', parse(parseTurn(['ask_capabilities'])), decide(answer('支持核验四款游戏。')));
    const endpoints = d.events.filter(e => e.event_type === 'turn_start' || e.event_type === 'turn_end');
    expect(endpoints).toHaveLength(2);
    for (const e of endpoints) expect(e).toMatchObject({model_provider:provider, model_name:provider === 'ark' ? arkModel : 'fixture-openai-model'});
    expect(endpoints[0]).toMatchObject({user_input_meta:{raw_text_for_eval:'[已脱敏] [已脱敏]'}});
    expect(JSON.stringify(d.events)).not.toContain('opaque.');
  });
});
