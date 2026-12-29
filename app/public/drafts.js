export const profile = config => ({
  persona: config?.persona || '', background: config?.background || '', overrides: { ...(config?.overrides || {}) },
});
export const signature = config => JSON.stringify([config?.persona || '', config?.background || '',
  Object.entries(config?.overrides || {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);

export function validatePreset(input) {
  if (!input || typeof input.persona !== 'string' || input.persona.length > 8000
    || typeof input.background !== 'string' || input.background.length > 24000
    || !input.overrides || Array.isArray(input.overrides) || typeof input.overrides !== 'object'
    || Object.keys(input.overrides).length > 512) throw new Error('预设格式错误或内容过长');
  for (const [id, value] of Object.entries(input.overrides)) {
    if (id.length > 256 || !id || id !== id.trim().normalize('NFC') || /[\u0000-\u001f\u007f]/u.test(id)
      || ['__proto__', 'constructor', 'prototype'].includes(id) || !['on', 'off'].includes(value)) throw new Error('预设中有无效开关');
  }
  return profile(input);
}

// Per-tab recovery only. Never store the panel URL, raw task IDs, catalog,
// execution receipts, prompts or login information in an exported preset.
export function draftCache(thread) {
  const key = 'threadbrief:draft:' + thread.id;
  return {
    read() {
      try {
        const data = JSON.parse(sessionStorage.getItem(key));
        if (!Number.isSafeInteger(data?.base) || data.base < 0 || data.host !== thread.hostId
          || data.namespace !== thread.namespace) return null;
        return { base: data.base, value: validatePreset(data.value) };
      } catch { return null; }
    },
    write(base, value) {
      try {
        if (value) sessionStorage.setItem(key, JSON.stringify({ base, value: profile(value), host: thread.hostId, namespace: thread.namespace }));
        else sessionStorage.removeItem(key);
      } catch { /* Browser policy/quota may disable recovery. Saving still works. */ }
    },
  };
}

export function exportPreset(value) {
  const blob = new Blob([JSON.stringify({ format: 'threadbrief-preset', version: 1, ...profile(value) }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'threadbrief-preset.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function importPreset(file) {
  if (!file || file.size > 1_200_000) throw new Error('预设文件过大');
  let data;
  try { data = JSON.parse((await file.text()).replace(/^\uFEFF/u, '')); }
  catch { throw new Error('请选择有效的 JSON 文件'); }
  if (data?.format !== 'threadbrief-preset' || data?.version !== 1) throw new Error('不支持的预设格式');
  return validatePreset(data);
}

export function profileText({ persona, background }) {
  return [persona && `人设\n${persona}`, background && `背景\n${background}`].filter(Boolean).join('\n\n');
}
