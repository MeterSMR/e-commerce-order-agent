import 'server-only';
import OpenAI from 'openai';
import { zodFunction, zodResponseFormat, zodTextFormat } from 'openai/helpers/zod';
import { ActionSchemas, BatchCopySchema, ComparisonCopySchema, ParsedTurnSchema, type ActionName } from '@/agent/schemas';
import { MODE_DIRECTIVE, SYSTEM_PROMPT } from '@/agent/prompts';
import { getEnv } from './env';

export interface LlmRequest {
  mode: 'parse' | 'decide' | 'batch' | 'compare';
  context: unknown;
  tools?: ActionName[];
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

function actionTool(name: ActionName) {
  return zodFunction({name, description: descriptions[name], parameters: ActionSchemas[name]});
}

// Preserve the model-call count and usage for malformed output. The caller
// routes null through the same validation and correction budget as other bad JSON.
function readJson(content: string | null): unknown {
  if (!content) return null;
  try { return JSON.parse(content) as unknown; } catch { return null; }
}

let client: OpenAI | undefined;
function getClient(env: ReturnType<typeof getEnv>) {
  if (!env.OPENAI_API_KEY) throw new Error('Model credentials unavailable');
  return client ??= new OpenAI({apiKey: env.OPENAI_API_KEY, baseURL: env.OPENAI_BASE_URL, maxRetries: 0, logLevel: 'off'});
}

async function requestModel(request: LlmRequest, signal: AbortSignal): Promise<LlmResult> {
  const env = getEnv();
  const sdk = getClient(env);
  const {mode, context} = request;
  const directive = mode === 'parse' || mode === 'decide' ? MODE_DIRECTIVE[mode] : MODE_DIRECTIVE.write;
  const messages = [
    {role: 'system' as const, content: SYSTEM_PROMPT},
    {role: 'system' as const, content: directive},
    {role: 'user' as const, content: JSON.stringify(context)},
  ];
  const common = {model: env.OPENAI_MODEL, temperature: mode === 'parse' ? 0 : 0.2, store: false};
  const tools = (request.tools ?? []).map(actionTool);
  if (env.OPENAI_API_PROTOCOL === 'responses') {
    const result = await sdk.responses.create({
      ...common, input: messages,
      ...(mode === 'decide' ? {
        tools: tools.map(({function: fn}) => ({
          type: 'function' as const, name: fn.name, parameters: fn.parameters!,
          description: fn.description, strict: true,
        })),
        parallel_tool_calls: true, tool_choice: 'required' as const,
      } : {text: {format: zodTextFormat(formats[mode].schema, formats[mode].name)}}),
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
    ...common, messages,
    ...(mode === 'decide' ? {tools, tool_choice: 'required' as const, parallel_tool_calls: true}
      : {response_format: zodResponseFormat(formats[mode].schema, formats[mode].name)}),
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
