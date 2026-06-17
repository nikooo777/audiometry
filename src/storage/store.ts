/**
 * localStorage persistence with a quota / private-mode failure path (§8).
 * Writes are wrapped so a QuotaExceededError or unavailable localStorage warns
 * the caller instead of silently losing data.
 */

import {
  APP_VERSION,
  SCHEMA_VERSION,
  STORAGE_KEY,
  type Session,
  type SessionStore,
} from './schema.ts'

export interface SaveResult {
  ok: boolean
  error?: 'quota' | 'unavailable'
  message?: string
}

function emptyStore(): SessionStore {
  return { schemaVersion: SCHEMA_VERSION, appVersion: APP_VERSION, sessions: [] }
}

export function loadStore(): SessionStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyStore()
    const parsed = JSON.parse(raw) as SessionStore
    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      // No migrations yet (v1). Keep data but don't crash on a newer/older shape.
      return { ...emptyStore(), sessions: parsed.sessions ?? [] }
    }
    return parsed
  } catch {
    return emptyStore()
  }
}

function persist(store: SessionStore): SaveResult {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
    return { ok: true }
  } catch (e) {
    const err = e as { name?: string }
    if (err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
      return {
        ok: false,
        error: 'quota',
        message: 'Browser storage is full. Export this session as JSON to keep it.',
      }
    }
    return {
      ok: false,
      error: 'unavailable',
      message: 'Storage is unavailable (private mode?). Export this session as JSON to keep it.',
    }
  }
}

/** Insert or replace a session by id. */
export function saveSession(session: Session): SaveResult {
  const store = loadStore()
  const idx = store.sessions.findIndex((s) => s.id === session.id)
  if (idx >= 0) store.sessions[idx] = session
  else store.sessions.push(session)
  store.sessions.sort((a, b) => b.startedAt - a.startedAt)
  return persist(store)
}

export function deleteSession(id: string): SaveResult {
  const store = loadStore()
  store.sessions = store.sessions.filter((s) => s.id !== id)
  return persist(store)
}

export function listSessions(): Session[] {
  return loadStore().sessions
}

export function exportSessionJson(session: Session): string {
  return JSON.stringify(session, null, 2)
}

export function importSessionJson(json: string): Session {
  const session = JSON.parse(json) as Session
  if (!session.id || !Array.isArray(session.binaural)) {
    throw new Error('Not a valid Audiometer session export.')
  }
  return session
}
