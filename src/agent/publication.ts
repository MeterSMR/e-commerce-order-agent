import 'server-only';
import type { z } from 'zod';
import type { ChatTurnResponse } from '@/lib/types';
import { sliceNextBatch } from '@/rules/ranking';
import { buildComparisonTableVM, buildRecommendationBatchVM } from '@/rules/view-model';
import { runPublishGate } from '@/rules/publish-gate';
import type { BatchCopySchema, ComparisonCopySchema } from './schemas';
import { makeResponse, priceCapturedAt, productIndex, type TurnRuntime } from './context-builder';

export class RejectedAction extends Error {
  constructor(message: string, readonly code = 'invalid_reply') { super(message); }
}

export function batchDraft(rt: TurnRuntime, ids: string[], cards: z.infer<typeof BatchCopySchema>['cards']) {
  const { session } = rt;
  const batch = sliceNextBatch(session.ranked_qualified_sku_ids, session.shown_sku_ids);
  const response = makeResponse(rt, 'recommendation');
  response.recommendation_batch = buildRecommendationBatchVM({
    batchSkuIds: ids, batchIndex: batch.batchIndex, totalQualifiedCount: session.ranked_qualified_sku_ids.length,
    hasMore: batch.hasMore, productsById: productIndex(session), evaluations: session.evaluations,
    req: session.requirements, cardCopies: cards,
  });
  response.preserve_current_batch = false;
  if (session.shown_sku_ids.length) response.recommendation_batch.change_notice = null;
  return response;
}

export function compareDraft(rt: TurnRuntime, ids: string[], copies: z.infer<typeof ComparisonCopySchema>['items']) {
  const { session } = rt;
  const response = makeResponse(rt, 'comparison');
  response.comparison_table = buildComparisonTableVM({
    skuIds: ids, productsById: productIndex(session), evaluations: session.evaluations,
    req: session.requirements, comparisonCopies: copies,
  });
  return response;
}

// Validate the entire assembled envelope before changing any user-visible session state.
export function publish(
  rt: TurnRuntime, response: ChatTurnResponse, expectedSkuIds: string[], copySkuIds?: string[],
  allowedSourceUrls?: string[], { consumeClarification = true }: { consumeClarification?: boolean } = {},
) {
  const { session } = rt;
  rt.assertActive();
  const gate = runPublishGate({
    response, session, expectedSkuIds, products: session.products, copySkuIds, expectedPriceDate: priceCapturedAt(session),
    allowUrls: allowedSourceUrls !== undefined, allowedSourceUrls, consumeClarification,
  });
  rt.event('publish_gate', { passed: gate.passed, violations: gate.violations.map(({ stage, code }) => ({ stage, code })) });
  if (!gate.passed) throw new RejectedAction(gate.violations.map(v => v.stage + '/' + v.code + ' ' + v.message).join('；'), 'publish_gate');
  if (response.recommendation_batch) {
    const cards = response.recommendation_batch.cards;
    session.shown_sku_ids.push(...cards.map(c => c.sku_id));
    session.current_batch_sku_ids = cards.map(c => c.sku_id);
    session.current_batch_cards = cards;
    session.last_comparison_table = null;
  } else if (response.comparison_table) {
    session.last_comparison_table = response.comparison_table;
  } else if (response.response_kind === 'clarification' && consumeClarification) {
    session.clarification_used++;
  }
  return response;
}
