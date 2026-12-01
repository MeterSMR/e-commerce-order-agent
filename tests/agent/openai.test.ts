import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_PROMPT } from '@/agent/prompts';
import type { LlmRequest } from '@/lib/openai';

type JsonRecord = Record<string, unknown>;
function assertStrict(node: unknown) {
  if (!node || typeof node !== 'object') return;
  const record = node as JsonRecord;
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
    expect(body.temperature).toBe(mode === 'parse' ? 0 : 0.2);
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
      }
    } else {
      expect(body.tools).toBeUndefined();
      const spec = body.response_format?.json_schema ?? body.text?.format;
      expect(spec.strict).toBe(true);
      assertStrict(spec.schema);
    }
  });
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
