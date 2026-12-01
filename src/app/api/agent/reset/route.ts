import { z } from "zod";
import { defaultDependencies, handleAgentReset } from "@/agent/harness";

export const runtime = "nodejs";

const inputSchema = z.object({
  session_id: z.string().trim().min(1),
  session_epoch: z.number().int().positive(),
}).strict();

export async function POST(request: Request): Promise<Response> {
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ code: "INVALID_REQUEST", message: "重开请求缺少有效的会话标识或版本。" }, { status: 400 });
  }
  const result = await handleAgentReset(parsed.data, defaultDependencies());
  return Response.json(result.body, { status: result.httpStatus });
}
