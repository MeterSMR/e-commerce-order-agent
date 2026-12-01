import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as turn } from "@/app/api/agent/turn/route";
import { POST as reset } from "@/app/api/agent/reset/route";
import { Driver, decide, first, parse, queries, recommendNext, shopping } from "./driver";

const mock = vi.hoisted(() => ({
  defaultDependencies: vi.fn(() => ({})),
  handleAgentTurn: vi.fn(),
  handleAgentReset: vi.fn(),
}));
vi.mock("@/agent/harness", () => mock);
beforeEach(() => vi.clearAllMocks());

const base = { session_id: "test-session", session_epoch: 1, request_id: "req-test", client_requirement_revision: 0 };
const message = { ...base, action: "message", text: " 游戏本 " };
const more = { ...base, action: "load_more" };
const compare = { ...base, action: "compare", sku_ids: ["a", "b"] };
const retry = { ...base, action: "retry", failed_request_id: "req-before" };

function request(rawBody: string) {
  return new Request("http://localhost/api/agent", {
    method: "POST", headers: { "content-type": "application/json" }, body: rawBody,
  });
}

describe("非流式 HTTP Route", () => {
  it.each([
    [message, { ...message, text: "游戏本" }], [more, more],
    [compare, compare], [retry, retry],
  ])("校验并分派支持的操作（用例 %#）", async (input, normalized) => {
    const body = { request_id: base.request_id, response_kind: "qa_answer", assistant_text: "请选择游戏。" };
    mock.handleAgentTurn.mockResolvedValueOnce({ httpStatus: 200, body });
    const response = await turn(request(JSON.stringify(input)));
    expect(mock.handleAgentTurn).toHaveBeenCalledWith(normalized, {});
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(await response.json()).toEqual(body);
  });

  it.each([
    "{", "null", JSON.stringify({ ...message, action: "delete" }), JSON.stringify({ ...message, text: " " }),
    JSON.stringify({ ...message, text: "笔".repeat(1001) }), JSON.stringify({ ...message, secret: "x" }),
    JSON.stringify({ ...message, request_id: "" }), JSON.stringify({ ...more, session_epoch: 0 }),
    JSON.stringify({ ...more, client_requirement_revision: -1 }), JSON.stringify({ ...message, session_id: "" }),
    JSON.stringify({ ...more, action: "compare", sku_ids: ["x"] }),
    JSON.stringify({ ...more, action: "compare", sku_ids: ["a", "b", "c", "d"] }),
    JSON.stringify({ ...more, action: "compare", sku_ids: ["a", "a"] }),
    JSON.stringify({ ...more, action: "retry" }),
  ])("拒绝坏 JSON 或无效 turn 参数（用例 %#）", async raw => {
    expect((await turn(request(raw))).status).toBe(400);
    expect(mock.defaultDependencies).not.toHaveBeenCalled();
  });

  it("真实 Route、Harness 与本地工具组合返回核验后的首批及重开确认", async () => {
    const actual = await vi.importActual<typeof import("@/agent/harness")>("@/agent/harness");
    const driver = new Driver();
    driver.script.push(parse(shopping()), decide(queries()), recommendNext());
    mock.defaultDependencies.mockReturnValue(driver.deps);
    mock.handleAgentTurn.mockImplementationOnce(actual.handleAgentTurn);
    mock.handleAgentReset.mockImplementationOnce(actual.handleAgentReset);
    try {
      const input = driver.request({ action: "message", text: "一万以内玩英雄联盟，至少16GB内存" });
      const res = await turn(request(JSON.stringify(input)));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.response_kind).toBe("recommendation");
      expect(body.recommendation_batch.cards.map((card: {sku_id: string}) => card.sku_id)).toEqual(first);
      expect(driver.calls.map(call => call.mode)).toEqual(["parse", "decide", "decide"]);
      const cleared = await reset(request(JSON.stringify({ session_id: input.session_id, session_epoch: input.session_epoch })));
      expect(await cleared.json()).toMatchObject({ session_epoch: 2, requirement_revision: 0, response_kind: "reset_done" });
      expect(driver.calls).toHaveLength(3);
    } finally {
      mock.defaultDependencies.mockReturnValue({});
    }
  });

  it("409 冲突保持原 HTTP 状态和错误码", async () => {
    mock.handleAgentTurn.mockResolvedValueOnce({ httpStatus: 409, body: { code: "SESSION_BUSY" } });
    const response = await turn(request(JSON.stringify(message)));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "SESSION_BUSY" });
  });

  it("重开携带旧 epoch，返回服务端递增后的 epoch", async () => {
    const input = { session_id: base.session_id, session_epoch: 1 };
    const body = { ...input, session_epoch: 2, requirement_revision: 0, response_kind: "reset_done" };
    mock.handleAgentReset.mockResolvedValueOnce({ httpStatus: 200, body });
    const response = await reset(request(JSON.stringify(input)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
    expect(mock.handleAgentReset).toHaveBeenCalledWith(input, {});
    expect(mock.handleAgentTurn).not.toHaveBeenCalled();
  });

  it.each(["{", "null", "{}", '{"session_id":"x","session_epoch":-1}', JSON.stringify(message)])("拒绝无效 reset（用例 %#）", async raw => {
    expect((await reset(request(raw))).status).toBe(400);
    expect(mock.defaultDependencies).not.toHaveBeenCalled();
  });
});
