import { AsyncLocalStorage } from 'node:async_hooks';
import type OpenAI from 'openai';
import type { APIPromise } from 'openai';
import { getOpenAIClient } from '@/lib/openai';

export interface ApiCallUsage {
  protocol: 'chat_completions' | 'responses';
  status: number | null;
  prompt_tokens: number | null;
  cached_input_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
}

interface Capture {
  calls: ApiCallUsage[];
  observers: Promise<void>[];
}

const current = new AsyncLocalStorage<Capture>();
const installed = new WeakSet<OpenAI>();

function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function observe<C extends (...args: never[]) => APIPromise<unknown>>(create: C, protocol: ApiCallUsage['protocol']): C {
  return new Proxy(create, {
    apply(target, receiver, args) {
      const request: APIPromise<unknown> = Reflect.apply(target, receiver, args);
      const capture = current.getStore();
      if (!capture) return request;

      const call: ApiCallUsage = {
        protocol, status: null, prompt_tokens: null, cached_input_tokens: null,
        completion_tokens: null, total_tokens: null,
      };
      capture.calls.push(call);
      // withResponse() shares the SDK's parsed promise with the actual application
      // caller. Read only the usage counters; no cloned response, content or headers.
      const observed = request.withResponse().then(({data, response}) => {
        call.status = response.status;
        const usage = fields(fields(data).usage);
        const chat = protocol === 'chat_completions';
        call.prompt_tokens = count(chat ? usage.prompt_tokens : usage.input_tokens);
        call.completion_tokens = count(chat ? usage.completion_tokens : usage.output_tokens);
        call.total_tokens = count(usage.total_tokens);
        const details = fields(chat ? usage.prompt_tokens_details : usage.input_tokens_details);
        call.cached_input_tokens = count(details.cached_tokens);
      }, error => {
        // A timeout/connection failure can have neither HTTP status nor API usage.
        call.status = count(fields(error).status);
      });
      capture.observers.push(observed);
      return request;
    },
  });
}

export async function withOpenAIUsage<T>(run: () => Promise<T>, calls: ApiCallUsage[] = []) {
  const sdk = getOpenAIClient();
  if (!installed.has(sdk)) {
    sdk.chat.completions.create = observe(sdk.chat.completions.create, 'chat_completions');
    sdk.responses.create = observe(sdk.responses.create, 'responses');
    installed.add(sdk);
  }
  const capture: Capture = {calls, observers: []};
  try {
    const result = await current.run(capture, run);
    return {result, calls};
  } finally {
    await Promise.all(capture.observers);
  }
}
