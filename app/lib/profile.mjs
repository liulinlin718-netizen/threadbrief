// The task record format stays compatible with pre-0.4 installations.
import { isRecord, error } from './storage-io.mjs';

export const EMPTY = () => ({ revision: 0, persona: '', background: '', overrides: {} });
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const EVENTS = Object.freeze({
  prepared: ['prepared'], submitted: ['pending', 'accepted', 'failed'],
  accepted: ['accepted'], applied: ['applied'], rejected: ['rejected'],
  failed: ['failed'], reset: ['prepared', 'pending', 'accepted', 'applied', 'failed'],
  host_observed: ['unknown', 'observed'], panel_visible: ['observed'],
});
const SCOPE_FIELDS = ['hostId', 'accountScope', 'threadId'];
const OBSERVATION_FIELDS = new Set(['event', 'turnId', 'revision', 'status', 'detail', 'receivedAt']);
export function copy(value) { return JSON.parse(JSON.stringify(value)); }
export function revision(value, label = 'expectedRevision') {
  if (!Number.isSafeInteger(value) || value < 0) throw error('VALIDATION_ERROR', `${label} must be a non-negative safe integer`);
  return value;
}

export function normalizeScope(scope) {
  if (!isRecord(scope)) throw error('VALIDATION_ERROR', 'scope must be an object');
  const result = {};
  for (const key of SCOPE_FIELDS) {
    const value = scope[key];
    if (typeof value !== 'string') throw error('VALIDATION_ERROR', `${key} must be a non-empty string`);
    result[key] = value.trim().normalize('NFC');
    if (!result[key] || result[key].length > 512 || /[\u0000-\u001f\u007f]/u.test(result[key])) {
      throw error('VALIDATION_ERROR', `${key} must contain 1–512 printable characters`);
    }
  }
  return result;
}

export function normalizeProfile(profile) {
  if (!isRecord(profile)) throw error('VALIDATION_ERROR', 'profile must be an object');
  for (const [key, limit] of [['persona', 8000], ['background', 24000]]) {
    if (typeof profile[key] !== 'string' || profile[key].length > limit) {
      throw error('VALIDATION_ERROR', `${key} must be a string of at most ${limit} characters`);
    }
  }
  if (!isRecord(profile.overrides)) throw error('VALIDATION_ERROR', 'overrides must be an object');
  const keys = Object.keys(profile.overrides);
  if (keys.length > 512) throw error('VALIDATION_ERROR', 'at most 512 capability overrides are supported');
  const entries = new Map();
  for (const raw of keys) {
    const key = raw.trim().normalize('NFC');
    if (!key || key.length > 256 || RESERVED.has(key) || /[\u0000-\u001f\u007f]/u.test(key) || entries.has(key)) {
      throw error('VALIDATION_ERROR', 'invalid or duplicate normalized capability id');
    }
    const mode = profile.overrides[raw];
    if (!['on', 'off', 'inherit'].includes(mode)) throw error('VALIDATION_ERROR', `invalid mode for ${key}`);
    entries.set(key, mode);
  }
  const overrides = {};
  for (const key of [...entries.keys()].sort()) {
    if (entries.get(key) !== 'inherit') overrides[key] = entries.get(key);
  }
  return { persona: profile.persona, background: profile.background, overrides };
}

export function snapshot(record) {
  return copy({ revision: record.revision, persona: record.persona, background: record.background, overrides: record.overrides });
}

export function selectedSkills(profile) {
  return Object.keys(profile.overrides).filter(id => id.startsWith('skill:') && profile.overrides[id] === 'on').sort();
}

// Enough history to stop previously requested skills or reset a cleared
// persona. No past prompt text, capability paths, names or account IDs.
export function preferenceHistory(records) {
  return {
    hadText: records.some(record => Boolean(record.persona || record.background)),
    skills: [...new Set(records.flatMap(selectedSkills))].sort(),
  };
}

export function checkExpected(current, expected) {
  if (current.revision !== expected) {
    throw error('REVISION_CONFLICT', 'This thread configuration changed; reload before saving.', {
      expectedRevision: expected, actualRevision: current.revision,
    });
  }
}

export function normalizeVersionName(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw error('VALIDATION_ERROR', '版本名称必须是文本，不能包含控制字符');
  }
  const name = value.trim().normalize('NFC');
  if ([...name].length > 80) throw error('VALIDATION_ERROR', '版本名称最多 80 个字符');
  return name;
}

export function checkHistoryExpected(metadata, expected) {
  if (metadata.historyRevision !== expected) {
    throw error('HISTORY_CONFLICT', '版本列表已在其他页面更改，请刷新后重试', {
      expectedHistoryRevision: expected, actualHistoryRevision: metadata.historyRevision,
    });
  }
}

export function normalizeObservation(input) {
  if (!isRecord(input) || Object.keys(input).some(key => !OBSERVATION_FIELDS.has(key))) {
    throw error('VALIDATION_ERROR', 'unsupported observation fields');
  }
  if (!Object.hasOwn(EVENTS, input.event) || !EVENTS[input.event].includes(input.status)) {
    throw error('VALIDATION_ERROR', 'observation event/status combination is invalid');
  }
  const result = { event: input.event, revision: revision(input.revision, 'observation revision'), status: input.status };
  for (const [key, limit] of [['turnId', 256], ['detail', 500]]) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string' || input[key].length > limit || (key === 'turnId' && !input[key].trim())) {
        throw error('VALIDATION_ERROR', `${key} must be a string of at most ${limit} characters`);
      }
      result[key] = input[key];
    }
  }
  const receivedAt = input.receivedAt ?? new Date().toISOString();
  if (typeof receivedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(receivedAt)
    || !Number.isFinite(Date.parse(receivedAt))) throw error('VALIDATION_ERROR', 'receivedAt must be an ISO UTC timestamp');
  result.receivedAt = new Date(receivedAt).toISOString();
  const paddedTimestamp = receivedAt.replace(/(?:\.(\d{1,3}))?Z$/u, (_, fraction) => `.${(fraction ?? '').padEnd(3, '0')}Z`);
  if (result.receivedAt !== paddedTimestamp) throw error('VALIDATION_ERROR', 'receivedAt contains an invalid calendar date');
  return result;
}
