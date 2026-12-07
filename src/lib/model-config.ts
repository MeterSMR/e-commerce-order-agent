import { z } from 'zod';

export interface ModelConfig {
  provider: 'ark' | 'openai';
  model: string;
  apiKey: string;
  baseURL: string;
  protocol: 'responses' | 'chat_completions';
}

const openAISettings = z.object({
  model: z.string().trim().min(1),
  baseURL: z.string().url(),
  protocol: z.enum(['chat_completions', 'responses']),
});

// Shared by the Node server and the Node-side test runners. Never import in a client component.
export function getModelConfig(): ModelConfig {
  const env = process.env;
  const provider = env.MODEL_PROVIDER ?? 'ark';
  if (provider === 'ark') {
    return {
      provider, model: 'deepseek-v4-1-flash-economy-261017',
      apiKey: env.ARK_API_KEY?.trim() ?? '',
      baseURL: 'https://ark.cn-beijing.volces.com/api/v3', protocol: 'responses',
    };
  }
  if (provider !== 'openai') throw new Error('MODEL_PROVIDER must be ark or openai');
  const settings = openAISettings.parse({
    model: env.OPENAI_MODEL || 'gpt-6.2-sol',
    baseURL: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    protocol: env.OPENAI_API_PROTOCOL || 'chat_completions',
  });
  return { provider, apiKey: env.OPENAI_API_KEY?.trim() ?? '', ...settings };
}
