import { z } from "zod";
import { defaultDependencies, handleAgentTurn } from "@/agent/harness";

export const runtime = "nodejs";

const id = z.string().trim().min(1);
const identity = {
  session_id: id,
  session_epoch: z.number().int().positive(),
  request_id: id,
  client_requirement_revision: z.number().int().nonnegative(),
};
const inputSchema = z.discriminatedUnion("action", [
  z.object({ ...identity, action: z.literal("message"), text: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ ...identity, action: z.literal("load_more") }).strict(),
  z.object({
    ...identity, action: z.literal("compare"),
    sku_ids: z.array(id).min(2).max(3).refine(ids => new Set(ids).size === ids.length),
  }).strict(),
  z.object({ ...identity, action: z.literal("retry"), failed_request_id: id }).strict(),
]);

export async function POST(request: Request): Promise<Response> {
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ code: "INVALID_REQUEST", message: "请求格式无效，请检查消息与操作参数。" }, { status: 400 });
  }
  const result = await handleAgentTurn(parsed.data, defaultDependencies());
  return Response.json(result.body, { status: result.httpStatus });
}
