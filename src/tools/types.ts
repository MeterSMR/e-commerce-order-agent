import "server-only";
import { z } from "zod";
import type { ToolEnvelope, ToolErrorType } from "@/lib/types";

export type { ToolEnvelope, ToolErrorType, QueryProductsData, QueryGameRulesData } from "@/lib/types";

const revision = z.number().int().nonnegative();
const identifier = z.string().trim().min(1);

export const QueryProductsInputSchema = z.object({
  requirement_revision: revision,
  mode: z.enum(["catalog_all", "by_sku_ids"]),
  sku_ids: z.array(identifier).optional(),
  include_sources: z.boolean().default(true),
}).strict().refine(input => input.mode !== "by_sku_ids" || Boolean(input.sku_ids?.length), {
  message: "按机型查询需要至少一个商品编号。",
});

export const QueryGameRulesInputSchema = z.object({
  requirement_revision: revision,
  queries: z.array(z.object({
    game_id: identifier,
    tier_id: identifier.optional(),
  }).strict()).min(1),
}).strict();

const messages: Record<ToolErrorType, string> = {
  INVALID_PARAMS: "查询参数无效。",
  DATA_READ_FAILED: "暂时无法读取本地数据。",
  TIMEOUT: "查询已超时或中止。",
};

/** Keep failures distinguishable from successful empty results; never return disk paths or stacks. */
export function readSnapshot<Args, T>(
  input: unknown,
  parsed: z.SafeParseReturnType<unknown, Args>,
  signal: AbortSignal | undefined,
  read: (args: Args) => T,
): ToolEnvelope<T> {
  const requirementRevision = input && typeof input === "object" && "requirement_revision" in input ? input.requirement_revision : null;
  const meta = {
    requirement_revision: revision.safeParse(requirementRevision).success ? Number(requirementRevision) : 0,
    data_version: "V1.0",
    read_at: new Date().toISOString(),
  };
  function failure(type: ToolErrorType): ToolEnvelope<T> {
    return { status: "error", data: null, error: { error_type: type, message: messages[type], retryable: type !== "INVALID_PARAMS" }, meta };
  }
  if (!parsed.success) return failure("INVALID_PARAMS");
  if (signal?.aborted) return failure("TIMEOUT");
  try {
    return { status: "ok", data: structuredClone(read(parsed.data)), error: null, meta };
  } catch {
    return failure("DATA_READ_FAILED");
  }
}
