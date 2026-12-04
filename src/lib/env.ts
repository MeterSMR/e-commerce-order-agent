import 'server-only';
import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform(value => value === 'true');
const schema = z.object({
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_MODEL: z.string().trim().min(1).default('gpt-6.2-sol'),
  OPENAI_BASE_URL: z.string().url().optional(),
  OPENAI_API_PROTOCOL: z.enum(['chat_completions', 'responses']).default('chat_completions'),
  ENABLE_TRACE_LOG: flag.default('true'),
  TRACE_INCLUDE_RAW_USER_TEXT: flag.default('false'),
  TRACE_DIR: z.string().min(1).default('evidence/traces'),
});

export function getEnv() {
  const vars = process.env;
  return schema.parse({
    OPENAI_API_KEY: vars.OPENAI_API_KEY,
    OPENAI_MODEL: vars.OPENAI_MODEL || undefined,
    OPENAI_BASE_URL: vars.OPENAI_BASE_URL || undefined,
    OPENAI_API_PROTOCOL: vars.OPENAI_API_PROTOCOL || undefined,
    ENABLE_TRACE_LOG: vars.ENABLE_TRACE_LOG,
    TRACE_INCLUDE_RAW_USER_TEXT: vars.TRACE_INCLUDE_RAW_USER_TEXT,
    TRACE_DIR: vars.TRACE_DIR,
  });
}
