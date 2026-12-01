import 'server-only';
import type { SessionState } from '@/lib/types';
import type { LlmRequest } from '@/lib/openai';
import { ZodError } from 'zod';
import { applyBudget } from './requirement-reducer';
import { ParsedTurnSchema } from './schemas';
import { buildParseContext } from './context-builder';

export async function runMode1Parse(
  session: SessionState, text: string, call: (request: LlmRequest) => Promise<unknown>,
  feedback?: string,
) {
  const context = buildParseContext(session, text);
  const output = await call({mode: 'parse', context: feedback ? {...context, correction: feedback} : context});
  const parsed = ParsedTurnSchema.parse(output);
  if (parsed.requirement_patch.budget_action === 'set' && !parsed.is_hypothetical_only) {
    try {
      applyBudget(session.requirements.budget, parsed.requirement_patch);
    } catch {
      throw new ZodError([{code: 'custom', message: '预算补丁与现有预算不一致', path: ['requirement_patch', 'budget_kind']}]);
    }
  }
  return parsed;
}
