import type { ParsedTurnOutput, ProductItem } from '@/lib/types';

export type CompareValidationResult =
  | { kind: 'valid_compare'; sku_ids: string[] }
  | { kind: 'single_sku_fallback'; sku_id: string }
  | { kind: 'no_active_batch' }
  | { kind: 'out_of_batch_rejected'; reason: string }
  | { kind: 'invalid_count'; count: number; min: 2; max: 3 };

const rejected = (): CompareValidationResult => ({ kind: 'out_of_batch_rejected', reason: '只能比较当前批次中明确指定的机型。' });

export function validateUiCompare(selectedSkuIds: string[], currentBatchSkuIds: string[]): CompareValidationResult {
  if (!currentBatchSkuIds.length) return { kind: 'no_active_batch' };
  if (selectedSkuIds.some(id => !currentBatchSkuIds.includes(id))) return rejected();
  const count = new Set(selectedSkuIds).size;
  if (count !== selectedSkuIds.length || count < 2 || count > 3) return { kind: 'invalid_count', count, min: 2, max: 3 };
  return { kind: 'valid_compare', sku_ids: [...selectedSkuIds] };
}

export function resolveNaturalLanguageCompare(
  targetRef: ParsedTurnOutput['target_reference'], currentBatchSkuIds: string[], productsById: Map<string, ProductItem>,
): CompareValidationResult {
  if (!currentBatchSkuIds.length) return { kind: 'no_active_batch' };
  if (targetRef.scope === 'suspected_out_of_batch') return rejected();
  let targets: string[];
  if (targetRef.scope === 'none' || targetRef.scope === 'all_current_batch') {
    targets = [...currentBatchSkuIds];
  } else {
    targets = [];
    for (const index of targetRef.batch_indices_1based) {
      const id = currentBatchSkuIds[index - 1];
      if (!id) return rejected();
      targets.push(id);
    }
    const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    for (const name of targetRef.mentioned_model_names) {
      const text = normalize(name);
      const matches = currentBatchSkuIds.filter(id =>
        text && (normalize(id) === text || normalize(productsById.get(id)?.model_name ?? '').includes(text)));
      if (matches.length !== 1) return rejected();
      targets.push(matches[0]!);
    }
  }
  const distinct = [...new Set(targets)];
  if (distinct.length === 1) return { kind: 'single_sku_fallback', sku_id: distinct[0]! };
  return validateUiCompare(distinct, currentBatchSkuIds);
}
