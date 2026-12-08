import 'server-only';
import { sliceNextBatch } from '@/rules/ranking';
import { validateUiCompare } from '@/rules/compare-validator';
import { BatchCopySchema, ComparisonCopySchema } from './schemas';
import { buildWriteContext, makeResponse, type TurnRuntime } from './context-builder';
import { batchDraft, compareDraft, publish, RejectedAction } from './publication';

async function write(rt: TurnRuntime, mode: 'batch' | 'compare', ids: string[]) {
  const context = buildWriteContext(rt.session, ids, { includeScores: mode === 'compare' });
  let feedback: string | null = null;
  while (true) {
    rt.assertActive();
    rt.event('mode3_write', { kind: mode, sku_ids: ids });
    const raw = await rt.call(mode, { ...context, feedback });
    rt.assertActive();
    try {
      if (mode === 'batch') {
        const result = BatchCopySchema.safeParse(raw);
        if (!result.success) throw new RejectedAction('卡片文案结构不符，请按指定结构重写。');
        const cards = result.data.cards;
        return publish(rt, batchDraft(rt, ids, cards), ids, cards.map(c => c.sku_id));
      }
      const result = ComparisonCopySchema.safeParse(raw);
      if (!result.success) throw new RejectedAction('对比文案结构不符，请按指定结构重写。');
      const copies = result.data.items;
      return publish(rt, compareDraft(rt, ids, copies), ids, copies.map(c => c.sku_id));
    } catch (error) {
      if (!(error instanceof RejectedAction)) throw error;
      feedback = error.message;
      rt.correct(feedback);
    }
  }
}

export async function runMode3BatchWrite(rt: TurnRuntime, targetIds?: string[]) {
  const { session } = rt;
  const next = sliceNextBatch(session.ranked_qualified_sku_ids, session.shown_sku_ids).batchSkuIds;
  if (!next.length) {
    const response = makeResponse(rt, 'exhausted_batch');
    response.assistant_text = session.shown_sku_ids.length ? '当前条件下的合格商品已全部展示。' : '可以先告诉我你的预算和想玩的游戏。';
    return response;
  }
  if (targetIds && (targetIds.length !== next.length || targetIds.some((id, i) => id !== next[i]))) throw new Error('GATE_EXHAUSTED');
  return write(rt, 'batch', next);
}

export async function runMode3CompareWrite(rt: TurnRuntime, ids: string[]) {
  const result = validateUiCompare(ids, rt.session.current_batch_sku_ids);
  if (result.kind !== 'valid_compare') throw new Error('INVALID_COMPARE');
  return write(rt, 'compare', result.sku_ids);
}
