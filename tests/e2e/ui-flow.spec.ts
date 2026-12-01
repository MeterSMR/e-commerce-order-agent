import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { AgentTurnRequest, ChatTurnResponse, ComparisonTableVM, ProductCardVM, ProductCatalogFile } from '../../src/lib/types';
import { formatDisplayName, formatGpu, formatPrice, formatRam, formatStorage } from '../../src/lib/formatters';

test.use({ viewport: { width: 1280, height: 800 } });

const firstExample = '预算 10000 元以内，想玩英雄联盟，至少 16GB 内存';
const firstIds = ['ZOL-2137392', 'ZOL-2137416', 'ZOL-2139966'];
const secondIds = ['ZOL-2139965', 'ZOL-2128706', 'ZOL-2128664'];
const catalog: ProductCatalogFile = JSON.parse(readFileSync('data/runtime/products.json', 'utf8'));
const products = new Map(catalog.items.map(item => [item.sku_id, item]));
const firstTitle = formatDisplayName(products.get(firstIds[0]!)!);

// Route fixtures exercise the browser contract, independently of any provider or key.
function cards(ids: string[]): ProductCardVM[] {
  return ids.map(sku_id => {
    const item = products.get(sku_id)!;
    return {
      sku_id, display_name: formatDisplayName(item), price_label: formatPrice(item.price), price_condition_note: item.price.price_conditions,
      specs: { cpu: item.specs.cpu_model, gpu_with_vram: formatGpu(item.specs), ram: formatRam(item.specs.ram_gb), storage: formatStorage(item.specs.storage_gb) },
      game_suitability_note: null, highlights: ['适合当前的游戏需求。'], limitations: [],
    };
  });
}

function reply(req: AgentTurnRequest, patch: Partial<ChatTurnResponse> = {}): ChatTurnResponse {
  return {
    session_id: req.session_id, request_id: req.request_id, session_epoch: req.session_epoch,
    requirement_revision: 1, response_kind: 'qa_answer', ui_badge: 'idle', preserve_current_batch: true,
    condition_summary: { visible: true, budget_label: '最高 10,000 元', required_games: ['英雄联盟（最低配置·默认）'], optional_games: [], hardware_constraints: ['内存 ≥ 16GB'], soft_preferences: [] },
    price_disclaimer: { visible: true, captured_at: '2026-11-05', text: '历史参考价（2026-11-05 采集），仅供参考，实际购买价格以销售平台为准。' },
    assistant_text: null, recommendation_batch: null, comparison_table: null, unable_to_recommend: null, execution_error: null,
    ...patch,
  };
}

function batch(req: AgentTurnRequest, idx = 1): ChatTurnResponse {
  return reply(req, { response_kind: 'recommendation', preserve_current_batch: false, recommendation_batch: {
    batch_index: idx, total_qualified_count: 8, has_more: true, change_notice: null,
    batch_header_summary: '本批 3 款，均满足英雄联盟最低配置。配置达标不代表实际画质与帧率。',
    cards: cards(idx === 1 ? firstIds : secondIds),
  } });
}

function comparison(req: Extract<AgentTurnRequest, { action: 'compare' }>): ChatTurnResponse {
  const columns = req.sku_ids.map(id => ({ sku_id: id, display_name: formatDisplayName(products.get(id)!) }));
  const table: ComparisonTableVM = {
    sku_ids: req.sku_ids, columns,
    rows: [
      { key: 'cpu', label: '处理器', values: req.sku_ids.map(id => {
        const item = products.get(id)!;
        return item.specs.cpu_model + '（性能分 ' + item.benchmarks.cpu_mark!.toLocaleString('zh-CN') + '）';
      }) },
      { key: 'selection_advice', label: '选择建议', values: columns.map(() => '结合预算和携带需求选择。') },
    ],
    footer_note: '性能分越高综合性能越强，仅供参考；配置达标不代表实际画质与帧率表现。',
  };
  return reply(req, { response_kind: 'comparison', comparison_table: table });
}

function unable(req: AgentTurnRequest): ChatTurnResponse {
  return reply(req, { response_kind: 'unable_to_recommend', ui_badge: 'unable_to_recommend',
    requirement_revision: req.client_requirement_revision + 1, preserve_current_batch: false,
    unable_to_recommend: { reason_category: 'no_match', title: '当前条件下无法推荐', explanation: '已核对目录，没有符合要求的机型。', next_steps: ['可以调整预算后再查。'] },
  });
}

function error(req: AgentTurnRequest): ChatTurnResponse {
  return reply(req, { response_kind: 'execution_error', ui_badge: 'execution_error',
    execution_error: { error_code: 'TIMEOUT', message: '本次核验超时。', can_retry: req.action !== 'retry', failed_request_id: req.request_id },
  });
}

async function setup(page: Page, respond: (req: AgentTurnRequest) => ChatTurnResponse | Promise<ChatTurnResponse>) {
  const requests: AgentTurnRequest[] = [];
  const resets: Array<{ session_id: string; session_epoch: number }> = [];
  await page.route('**/api/agent/reset', async route => {
    const req = route.request().postDataJSON();
    resets.push(req);
    await route.fulfill({ json: { ...req, session_epoch: req.session_epoch + 1, requirement_revision: 0, response_kind: 'reset_done' } });
  });
  await page.route('**/api/agent/turn', async route => {
    const req = route.request().postDataJSON() as AgentTurnRequest;
    requests.push(req);
    const result = await respond(req);
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  await expect(page.getByTestId('widget-panel')).toHaveCount(0);
  await page.getByTestId('widget-launcher').click();
  return { requests, resets };
}

async function send(page: Page, text = firstExample) {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('chat-send-btn').click();
}

async function noOverflow(node: Locator) {
  expect(await node.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
}

test('侧边停靠、920px 空态、示例仅填入；收起保留当前输入', async ({ page }) => {
  const { requests } = await setup(page, batch);
  const panel = page.getByTestId('widget-panel');
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())?.width).toBe(920);
  await noOverflow(panel);
  await expect(page.getByTestId('welcome-empty-state')).toContainText('黑神话：悟空');
  for (const id of ['condition-summary', 'widget-reset-btn', 'price-disclaimer', 'task-status-badge', 'widget-launcher']) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await page.getByTestId('example-prompt-0').click();
  await expect(page.getByTestId('chat-input')).toHaveValue(firstExample);
  await expect(page.getByTestId('chat-input')).toBeFocused();
  await page.getByTestId('example-prompt-1').click();
  await page.getByTestId('widget-collapse-btn').click();
  await expect(panel).toHaveCount(0);
  const launcher = page.getByTestId('widget-launcher');
  const rect = await launcher.boundingBox();
  expect(rect && 1280 - (rect.x + rect.width)).toBeLessThanOrEqual(20);
  await launcher.click();
  await expect(page.getByTestId('chat-input')).toHaveValue('想买台游戏本，预算 9000 左右，主要玩无畏契约，偶尔玩原神');
  expect(requests).toHaveLength(0);
});

test('三卡并排、2–3 款比较无横向溢出，换批与改条件都移除旧卡和旧表', async ({ page }) => {
  await setup(page, req => req.action === 'compare' ? comparison(req) : req.action === 'load_more' ? batch(req, 2) : req.client_requirement_revision > 0 ? unable(req) : batch(req));
  await send(page);
  const panel = page.getByTestId('widget-panel');
  const current = page.getByTestId('recommendation-batch');
  const visibleCards = current.getByTestId(/^product-card-/);
  await expect(visibleCards).toHaveCount(3);
  const rects = await visibleCards.evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right }; }));
  expect(rects[0]!.y).toBe(rects[1]!.y); expect(rects[1]!.y).toBe(rects[2]!.y);
  expect(rects[0]!.right).toBeLessThan(rects[1]!.x); expect(rects[1]!.right).toBeLessThan(rects[2]!.x);
  await noOverflow(panel); await noOverflow(current);
  await expect(visibleCards.first()).toContainText('1TB');
  const title = visibleCards.first().getByTitle(firstTitle);
  await expect(title).toHaveCSS('-webkit-line-clamp', '2');
  await expect(page.getByTestId('condition-summary')).toContainText('10,000');
  await expect(page.getByTestId('price-disclaimer')).toContainText('2026-11-05');
  const boxes = current.getByRole('checkbox');
  await boxes.nth(0).check();
  await expect(page.getByTestId('compare-submit-btn')).toBeDisabled();
  for (const count of [2, 3]) {
    await boxes.nth(count - 1).check();
    await page.getByTestId('compare-submit-btn').click();
    const table = page.getByRole('table', { name: '机型配置与取舍对比' });
    await expect(table.getByRole('columnheader')).toHaveCount(count + 1);
    await expect(table).toContainText('性能分 49,385');
    await expect(table.getByTitle(firstTitle)).toHaveCSS('-webkit-line-clamp', '2');
    await noOverflow(page.getByTestId('comparison-table')); await noOverflow(table); await noOverflow(panel);
  }
  await page.getByTestId('load-more-btn').click();
  await expect(page.getByTestId('product-card-' + secondIds[0])).toBeVisible();
  for (const id of firstIds) await expect(page.getByTestId('product-card-' + id)).toHaveCount(0);
  await expect(page.getByTestId('comparison-table')).toHaveCount(0);
  await expect(boxes.nth(0)).not.toBeChecked();
  await boxes.nth(0).check(); await boxes.nth(1).check();
  await page.getByTestId('compare-submit-btn').click();
  await expect(page.getByTestId('comparison-table')).toBeVisible();
  await send(page, '预算改成 4000，其他条件不变');
  await expect(page.getByTestId('unable-to-recommend-card')).toBeVisible();
  await expect(page.getByTestId('error-retry-btn')).toHaveCount(0);
  await expect(current).toHaveCount(0);
  await expect(page.getByTestId('comparison-table')).toHaveCount(0);
});

test('换批故障保原批，异常卡只能重试一次，刷新生成空白新会话', async ({ page }) => {
  const { requests } = await setup(page, req => req.action === 'message' ? batch(req) : error(req));
  await send(page);
  await page.getByTestId('load-more-btn').click();
  const errorCard = page.getByTestId('execution-error-card');
  await expect(errorCard).toBeVisible();
  await expect(page.getByTestId('product-card-' + firstIds[0])).toBeVisible();
  await errorCard.getByTestId('error-retry-btn').click();
  await expect(errorCard).toContainText('重新发送需求');
  await expect(page.getByTestId('error-retry-btn')).toHaveCount(0);
  expect(requests[2]).toMatchObject({ action: 'retry', failed_request_id: requests[1]!.request_id });
  await page.reload();
  await expect(page.getByTestId('widget-panel')).toHaveCount(0);
  await page.getByTestId('widget-launcher').click();
  await expect(page.getByTestId('welcome-empty-state')).toBeVisible();
  await expect(page.getByTestId('price-disclaimer')).toHaveCount(0);
  await send(page);
  await expect(page.getByTestId('recommendation-batch')).toBeVisible();
  expect(requests[3]!.session_id).not.toBe(requests[0]!.session_id);
});

test('处理中禁止重复发送，可立即重开；迟到结果不覆盖新会话', async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const { requests, resets } = await setup(page, async req => {
    if (req.session_epoch === 1) { await delayed; return batch(req); }
    return unable(req);
  });
  await send(page);
  await expect.poll(() => requests.length).toBe(1);
  await expect(page.getByTestId('chat-send-btn')).toBeDisabled();
  await expect(page.getByTestId('chat-input')).toBeDisabled();
  await expect(page.getByTestId('task-status-badge')).toHaveText('处理中…');
  await page.getByTestId('widget-reset-btn').click();
  await expect(page.getByTestId('welcome-empty-state')).toBeVisible();
  await send(page, '预算改为 3000');
  await expect(page.getByTestId('unable-to-recommend-card')).toBeVisible();
  release();
  await expect(page.getByTestId('recommendation-batch')).toHaveCount(0);
  expect(resets[0]).toMatchObject({ session_id: requests[0]!.session_id, session_epoch: 1 });
  expect(requests[1]).toMatchObject({ session_id: requests[0]!.session_id, session_epoch: 2, client_requirement_revision: 0 });
});

test('拒绝与当前请求 ID、修订号或 epoch 不符的完整响应', async ({ page }) => {
  let turnIndex = 0;
  await setup(page, req => {
    turnIndex++;
    if (turnIndex === 1) return batch(req);
    const mismatches = [{ request_id: 'wrong-id' }, { requirement_revision: 0 }, { session_epoch: 0 }];
    return { ...unable(req), ...mismatches[turnIndex - 2] };
  });
  await send(page);
  await expect(page.getByTestId('recommendation-batch')).toBeVisible();
  for (const input of ['确认价格', '确认内存', '确认重量']) {
    await send(page, input);
    await expect(page.getByTestId('chat-input')).toBeEnabled();
    await expect(page.getByTestId('unable-to-recommend-card')).toHaveCount(0);
    await expect(page.getByTestId('product-card-' + firstIds[0])).toBeVisible();
  }
});
