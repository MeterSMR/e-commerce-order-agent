import 'server-only';
import { z } from 'zod';

const limits = {
  REQUEST_TIMEOUT_MS: 60_000, LLM_CALL_TIMEOUT_MS: 25_000,
  MAX_ACTION_STEPS: 6, MAX_TOTAL_LLM_CALLS: 8,
  MAX_CORRECTION_RETRIES: 2, MAX_TRANSIENT_RETRIES: 1,
  MAX_DUPLICATE_QUERY_INTERCEPTS: 2, SESSION_TTL_MS: 1_800_000,
  SESSION_SWEEP_INTERVAL_MS: 300_000, MAX_IN_MEMORY_SESSIONS: 200,
};
const ceilings: Partial<typeof limits> = {
  REQUEST_TIMEOUT_MS: 60_000, MAX_CORRECTION_RETRIES: 2, MAX_TRANSIENT_RETRIES: 1,
};

export function getConfig() {
  const values = { ...limits };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const value = process.env['AGENT_' + key];
    if (value === undefined) continue;
    const minimum = key.endsWith('RETRIES') ? 0 : 1;
    values[key] = z.coerce.number().int().min(minimum).max(ceilings[key] ?? Number.MAX_SAFE_INTEGER).parse(value);
  }
  return { ...values, CLARIFICATION_MAX_ROUNDS: 3, BATCH_SIZE: 3, COMPARE_MIN: 2, COMPARE_MAX: 3, MANUAL_RETRY_MAX: 1 };
}
export type HarnessConfig = ReturnType<typeof getConfig>;
