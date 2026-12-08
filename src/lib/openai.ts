import 'server-only';
import { isIP } from 'node:net';
import OpenAI from 'openai';
import { Agent, EnvHttpProxyAgent } from 'undici';
import { zodFunction, zodResponseFormat } from 'openai/helpers/zod';
import {
  ActionSchemas, BatchCopySchema, CapabilityClarificationArgsSchema, ComparisonCopySchema, ParsedTurnSchema, type ActionName,
} from '@/agent/schemas';
import { MODE_DIRECTIVE, SYSTEM_PROMPT } from '@/agent/prompts';
import { getModelConfig, type ModelConfig } from './model-config';

export interface LlmRequest {
  mode: 'parse' | 'decide' | 'batch' | 'compare';
  context: unknown;
  tools?: ActionName[];
  answerCapabilities?: boolean;
}

export interface LlmResult {
  output: unknown;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

export interface LlmClient {
  call(request: LlmRequest, signal: AbortSignal): Promise<LlmResult>;
}

const formats = {
  parse: {schema: ParsedTurnSchema, name: 'parsed_turn'},
  batch: {schema: BatchCopySchema, name: 'batch_copy'},
  compare: {schema: ComparisonCopySchema, name: 'comparison_copy'},
};
const descriptions: Record<ActionName, string> = {
  query_products: '查询锁定需求版本的本地商品。catalog_all 返回全量目录；by_sku_ids 只核验指定款。',
  query_game_rules: '批量读取游戏依据。使用游戏编号，已明确档位时使用 min / support / rec / high 或请求的未收录档位；未指定档位用 null。',
  ask_clarification: '只问一个尚未确认且影响资格的关键信息。',
  submit_reply: '提交当前结论；仅填写 reply_kind 对应内容，其余填 null；商品文案 SKU 必须与指定目标逐一对应。',
};

// The SDK's Zod 3 adapter uses the OpenAPI "nullable" extension for some
// leaves. Structured Outputs consumes JSON Schema, where that extension alone
// does not admit null. Keep the complete non-null branch and all its constraints.
function strictWireSchema(schema: Record<string, unknown>): Record<string, unknown> {
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (value === null || typeof value !== 'object') return value;
    const node = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalize(child)]));
    if (typeof node.nullable !== 'boolean') return node;
    const {nullable, ...keywords} = node;
    if (!nullable) return keywords;
    const {description, ...nonNull} = keywords;
    return {anyOf: [nonNull, {type: 'null'}], ...(description === undefined ? {} : {description})};
  }
  return normalize(schema) as Record<string, unknown>;
}

function actionTool(name: ActionName, answerCapabilities: boolean) {
  const resumeClarification = name === 'ask_clarification' && answerCapabilities;
  const tool = zodFunction({
    name,
    description: resumeClarification
      ? '先在 answer_text 简答用户反问的服务范围或核验规则，再用 question 单问衔接仍待确认的原缺口。'
      : descriptions[name],
    parameters: resumeClarification ? CapabilityClarificationArgsSchema : ActionSchemas[name],
  });
  return {...tool, function: {...tool.function, parameters: strictWireSchema(tool.function.parameters!)}};
}

// Preserve the model-call count and usage for malformed output. The caller
// routes null through the same validation and correction budget as other bad JSON.
function readJson(content: string | null): unknown {
  if (!content) return null;
  try { return JSON.parse(content) as unknown; } catch { return null; }
}

function proxyOptions(baseURL: string) {
  const all = process.env.all_proxy ?? process.env.ALL_PROXY;
  const http = process.env.http_proxy ?? process.env.HTTP_PROXY ?? all;
  const https = process.env.https_proxy ?? process.env.HTTPS_PROXY ?? all ?? http;
  if (!http && !https) return undefined;

  const host = new URL(baseURL).hostname.replace(/\.$/, '');
  // A local compatible endpoint stays on this machine, including installations
  // that set HTTP_PROXY globally without supplying a NO_PROXY list.
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || (isIP(host) === 4 && host.startsWith('127.'))) {
    return {dispatcher: new Agent()};
  }
  return {dispatcher: new EnvHttpProxyAgent({httpProxy: http, httpsProxy: https})};
}

let cached: { provider: ModelConfig['provider']; sdk: OpenAI } | undefined;
export function getOpenAIClient(config = getModelConfig()) {
  const {apiKey, baseURL, provider} = config;
  if (!apiKey) throw new Error('Model credentials unavailable');
  if (cached?.provider === provider && cached.sdk.apiKey === apiKey && cached.sdk.baseURL === baseURL) return cached.sdk;
  const sdk = new OpenAI({
    apiKey, baseURL, maxRetries: 0, logLevel: 'off', fetchOptions: proxyOptions(baseURL),
    ...(provider === 'ark' ? {
      organization: null, project: null, adminAPIKey: null, webhookSecret: null,
      // The SDK also reads arbitrary OPENAI_CUSTOM_HEADERS. Only the JSON
      // transport headers and the selected Ark credential belong on this endpoint.
      fetch: (url, init) => fetch(url, {...init, headers: {
        accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + apiKey,
      }}),
    } : {}),
  });
  cached = {provider, sdk};
  return sdk;
}

async function requestModel(request: LlmRequest, signal: AbortSignal): Promise<LlmResult> {
  const config = getModelConfig();
  const sdk = getOpenAIClient(config);
  const {mode, context} = request;
  const directive = mode === 'parse' || mode === 'decide' ? MODE_DIRECTIVE[mode] : MODE_DIRECTIVE.write;
  const messages = [
    {role: 'system' as const, content: SYSTEM_PROMPT},
    {role: 'system' as const, content: directive},
    {role: 'user' as const, content: JSON.stringify(context)},
  ];
  // SOL fixes temperature at its default. The official Chat endpoint rejects
  // function tools at every supported SOL effort, so send just that mode to
  // Responses directly. Compatible gateways keep the protocol they requested.
  const isSol = config.provider === 'openai' && config.model === 'gpt-6.2-sol';
  const isArkKimi = config.provider === 'ark' && config.model === 'kimi-k3-1-pro-261024';
  const officialSolTools = isSol && mode === 'decide' && new URL(sdk.baseURL).origin === 'https://api.openai.com';
  const common = {
    model: config.model, store: false,
    ...(isSol || isArkKimi ? {} : {temperature: mode === 'parse' ? 0 : 0.2}),
  };
  const tools = (request.tools ?? []).map(name => actionTool(name, request.answerCapabilities === true));
  let format;
  if (mode !== 'decide') {
    const {name, schema} = formats[mode];
    const generated = zodResponseFormat(schema, name).json_schema;
    format = {...generated, schema: strictWireSchema(generated.schema!)};
  }
  if (config.protocol === 'responses' || officialSolTools) {
    const result = await sdk.responses.create({
      ...common, input: messages,
      ...(config.provider === 'ark' || isSol ? {reasoning: {effort: 'low' as const}} : {}),
      ...(mode === 'decide' ? {
        tools: tools.map(({function: fn}) => ({
          type: 'function' as const, name: fn.name, parameters: fn.parameters!,
          description: fn.description, strict: true,
        })),
        parallel_tool_calls: true, tool_choice: 'required' as const,
      } : {text: {format: {type: 'json_schema' as const, ...format!}}}),
    }, {signal});
    return {
      output: mode === 'decide'
        ? result.output.flatMap(item => item.type === 'function_call'
            ? [{name: item.name, arguments: readJson(item.arguments)}] : [])
        : readJson(result.output_text),
      usage: result.usage ? {
        prompt_tokens: result.usage.input_tokens, completion_tokens: result.usage.output_tokens,
        total_tokens: result.usage.total_tokens,
      } : undefined,
    };
  }
  const result = await sdk.chat.completions.create({
    ...common, messages, ...(isSol ? {reasoning_effort: 'low' as const} : {}),
    ...(mode === 'decide' ? {tools, tool_choice: 'required' as const, parallel_tool_calls: true}
      : {response_format: {type: 'json_schema' as const, json_schema: format!}}),
  }, {signal});
  const message = result.choices[0]?.message;
  return {
    output: mode === 'decide' ? (message?.tool_calls ?? []).flatMap(call =>
      call.type === 'function' ? [{name: call.function.name, arguments: readJson(call.function.arguments)}] : [])
      : readJson(message?.content ?? null),
    usage: result.usage ? {
      prompt_tokens: result.usage.prompt_tokens, completion_tokens: result.usage.completion_tokens,
      total_tokens: result.usage.total_tokens,
    } : undefined,
  };
}

export const openaiClient: LlmClient = {
  async call(request, signal) {
    try {
      return await requestModel(request, signal);
    } catch (error) {
      // A gateway can echo request headers or input in an error body. Retain
      // only the fault class/status needed by the caller's retry policy.
      if (error instanceof OpenAI.APIError) {
        const safe = new Error('Model request failed');
        if (error instanceof OpenAI.APIConnectionTimeoutError) safe.name = 'APIConnectionTimeoutError';
        else if (error instanceof OpenAI.APIConnectionError) safe.name = 'APIConnectionError';
        throw Object.assign(safe, {status: error.status});
      }
      throw new Error('Model request unavailable');
    }
  },
};
