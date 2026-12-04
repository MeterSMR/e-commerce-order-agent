import 'server-only';
import type { SessionState } from '@/lib/types';
import { getConfig } from './config';

export function freshSession(sessionId: string, epoch = 1): SessionState {
  const now = Date.now();
  return {
    session_id: sessionId, session_epoch: epoch, task_ended: false, created_at: now, last_active_at: now,
    requirements: {
      requirement_revision: 0, budget: { kind: 'none' }, games: [], unsupported_non_gaming_use_raw: null,
      hardware: { min_ram_gb: null, min_storage_gb: null, max_weight_kg: null, min_refresh_hz: null,
        screen_size_min_in: null, screen_size_max_in: null, os_family: null },
      soft_preferences: [], mentioned_attributes: { weight: false, screen: false }, experience_target: null,
      last_change_summary: null,
    },
    products: [], rule_cache: {}, catalog_loaded: false, loaded_game_rule_keys: [], confirmed_missing_keys: [],
    price_captured_at: null, benchmark_sources: null, game_rules_confirmed_at: null,
    evaluations_revision: -1, evaluations: {}, ranked_qualified_sku_ids: [], adhoc_game_checks: {},
    pending_confirmations: [], awaiting_clarification: null, clarification_used: 0, shown_sku_ids: [], current_batch_sku_ids: [],
    current_batch_cards: null, last_comparison_table: null, retry_context: null, history: [], in_flight: null,
  };
}

export class SessionStore {
  private sessions = new Map<string, SessionState>();
  constructor(private config = getConfig()) {}

  sweep(now = Date.now()) {
    for (const [id, session] of this.sessions) {
      if (!session.in_flight && now - session.last_active_at >= this.config.SESSION_TTL_MS) this.sessions.delete(id);
    }
  }

  getOrCreate(id: string) {
    this.sweep();
    let session = this.sessions.get(id);
    if (!session) {
      if (this.sessions.size >= this.config.MAX_IN_MEMORY_SESSIONS) {
        let oldest: SessionState | undefined;
        for (const s of this.sessions.values()) {
          if (!s.in_flight && (!oldest || s.last_active_at < oldest.last_active_at)) oldest = s;
        }
        if (!oldest) throw new Error('SESSION_CAPACITY');
        this.sessions.delete(oldest.session_id);
      }
      session = freshSession(id);
      this.sessions.set(id, session);
    }
    session.last_active_at = Date.now();
    return session;
  }

  tryAcquireLock(session: SessionState, requestId: string) {
    if (session.in_flight) return null;
    session.in_flight = { request_id: requestId, abort_controller: new AbortController(), started_at: Date.now() };
    return session.in_flight;
  }

  releaseLockIfOwner(session: SessionState, requestId: string) {
    if (session.in_flight?.request_id === requestId) {
      session.in_flight = null;
      session.last_active_at = Date.now();
    }
  }

  resetSession(id: string, expectedEpoch?: number) {
    const session = this.getOrCreate(id);
    if (expectedEpoch !== undefined && expectedEpoch !== session.session_epoch) return null;
    session.in_flight?.abort_controller.abort('RESET');
    const fresh = freshSession(id, session.session_epoch + 1);
    this.sessions.set(id, fresh);
    return fresh;
  }
}

const registry = globalThis as typeof globalThis & { __laptopAgentSessionStore?: SessionStore };
export function getSessionStore() {
  if (!registry.__laptopAgentSessionStore) {
    const store = new SessionStore();
    setInterval(() => store.sweep(), getConfig().SESSION_SWEEP_INTERVAL_MS).unref();
    registry.__laptopAgentSessionStore = store;
  }
  return registry.__laptopAgentSessionStore;
}
