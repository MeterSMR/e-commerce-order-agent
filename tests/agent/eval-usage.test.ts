import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.stubEnv('MODEL_PROVIDER', 'openai');
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-eval-only');
  vi.stubEnv('OPENAI_BASE_URL', 'https://meter.invalid/v1');
  vi.stubEnv('OPENAI_MODEL', 'gpt-6.2-sol');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('isolates overlapping turns and keeps only API-reported counts, including genuine zero and missing usage', async () => {
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>(done => { release = done; });
  const pending = new Promise<void>(done => { started = done; });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async url => {
    if (String(url).endsWith('/responses')) {
      return Response.json({object:'response',output:[],usage:{
        input_tokens:510,output_tokens:15,total_tokens:525,input_tokens_details:{cached_tokens:0},
        output_tokens_details:{reasoning_tokens:5},
      }});
    }
    started();
    await waiting;
    return Response.json({choices:[{message:{content:'{}',reasoning_content:'private sample'}}], usage:{
      prompt_tokens:2500,completion_tokens:30,total_tokens:2530,prompt_tokens_details:{cached_tokens:1024},
    }});
  });
  vi.stubGlobal('fetch',fetch);
  const { withOpenAIUsage } = await import('../eval/usage');
  const { getOpenAIClient } = await import('@/lib/openai');
  const sdk = getOpenAIClient();
  const chat = withOpenAIUsage(async () => {
    const data = await sdk.chat.completions.create({model:'fixture',messages:[]});
    return data.usage?.total_tokens;
  });
  await pending;
  const responses = await withOpenAIUsage(async () => {
    await sdk.responses.create({model:'fixture',input:'synthetic'});
  });
  release();
  expect(await chat).toEqual({result:2530,calls:[{protocol:'chat_completions',status:200,
    prompt_tokens:2500,cached_input_tokens:1024,completion_tokens:30,total_tokens:2530}]});
  expect(responses.calls).toEqual([{protocol:'responses',status:200,
    prompt_tokens:510,cached_input_tokens:0,completion_tokens:15,total_tokens:525}]);

  fetch.mockResolvedValueOnce(Response.json({choices:[],usage:{prompt_tokens:15,completion_tokens:2,total_tokens:17}}))
    .mockResolvedValueOnce(Response.json({error:{message:'private diagnostic'}},{status:503}));
  const later = await withOpenAIUsage(async () => {
    await sdk.chat.completions.create({model:'fixture',messages:[]});
    await expect(sdk.responses.create({model:'fixture',input:'synthetic'})).rejects.toMatchObject({status:503});
  });
  expect(later.calls).toEqual([
    {protocol:'chat_completions',status:200,prompt_tokens:15,cached_input_tokens:null,completion_tokens:2,total_tokens:17},
    {protocol:'responses',status:503,prompt_tokens:null,cached_input_tokens:null,completion_tokens:null,total_tokens:null},
  ]);
  expect(fetch).toHaveBeenCalledTimes(4);
});
