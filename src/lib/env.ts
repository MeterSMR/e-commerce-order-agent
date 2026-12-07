import 'server-only';
import { z } from 'zod';
import { getModelConfig } from './model-config';

const flag = z.enum(['true', 'false']).transform(value => value === 'true');
const schema = z.object({
  ENABLE_TRACE_LOG: flag.default('true'),
  TRACE_INCLUDE_RAW_USER_TEXT: flag.default('false'),
  TRACE_DIR: z.string().min(1).default('evidence/traces'),
});

export function getEnv() {
  return { ...getModelConfig(), ...schema.parse(process.env) };
}
