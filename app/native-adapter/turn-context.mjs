// The app-server context field is a replacement map, not a patch. Track
// only accepted client-owned fragments in memory, scoped to the current
// bridge connection. No persistent copies of other producers' context.
export function createTurnContext() {
  const threads = new Map();
  const data = threadId => {
    if (!threads.has(threadId)) threads.set(threadId, {});
    return threads.get(threadId);
  };
  let serial = 0;
  function capture(message) {
    if (message.id === undefined || !['turn/start', 'turn/steer'].includes(message.method)) return null;
    const { threadId, additionalContext, disabledPluginIds } = message.params ?? {};
    if (!threadId) return null;
    const hasContext = additionalContext != null && typeof additionalContext === 'object' && !Array.isArray(additionalContext);
    const hasPlugins = message.method === 'turn/start' && Array.isArray(disabledPluginIds)
      && disabledPluginIds.every(id => typeof id === 'string');
    if (!hasContext && !hasPlugins) return null;
    return { target: data(threadId), method: message.method, serial: ++serial,
      ...(hasContext ? { fragments: additionalContext } : {}),
      ...(hasPlugins ? { disabled: new Set(disabledPluginIds) } : {}) };
  }
  function accept(pending, response) {
    if (!pending || response.error || !response.result) return;
    const turn = response.result.turn;
    if (pending.method === 'turn/steer' ? !response.result.turnId
      : !turn?.id || turn.error || ['failed', 'interrupted'].includes(turn.status)) return;
    // A reply can arrive after a newer request or thread/closed. The target
    // object then belongs to the old generation and cannot revive the thread.
    for (const key of ['fragments', 'disabled']) {
      if (pending[key] !== undefined && (pending.target[key]?.serial ?? 0) < pending.serial) {
        pending.target[key] = { serial: pending.serial, value: pending[key] };
      }
    }
  }
  return {
    capture, accept,
    fragments: threadId => threads.get(threadId)?.fragments?.value,
    disabled: (threadId, explicit) => Array.isArray(explicit) ? new Set(explicit) : threads.get(threadId)?.disabled?.value,
    close: threadId => threads.delete(threadId),
  };
}

// Restrict JSONL transformation to the transport it implements. Other CLI
// commands and non-stdio listeners retain their original byte streams.
export function isStdioAppServer(args) {
  let index = 0;
  while (index < args.length && args[index] !== 'app-server') {
    const arg = args[index++];
    if (['-c', '--config', '--enable', '--disable', '-p', '--profile', '-C', '--cd'].includes(arg)) index++;
    else if (!arg.startsWith('-') || ['--', '--help', '-h', '--version', '-V'].includes(arg)) return false;
  }
  if (args[index++] !== 'app-server') return false;
  for (; index < args.length; index++) {
    const arg = args[index];
    if (['--help', '-h', 'help', 'generate-json-schema', 'generate-ts', 'daemon', '--print-startup-config', '--startup-oauth', '--startup-sign-out', 'proxy'].includes(arg)) return false;
    if (arg === '--listen' && args[++index] !== 'stdio://') return false;
    if (arg.startsWith('--listen=') && arg !== '--listen=stdio://') return false;
  }
  return true;
}

// Never persist the provider's full notification. Cache reuse is an observation,
// not a promise about the next request or the performance of a single card.
export function observedUsage(params) {
  const usage = params?.tokenUsage?.last;
  const keys = ['inputTokens', 'cachedInputTokens', 'outputTokens'];
  if (!usage || !keys.every(k => Number.isSafeInteger(usage[k]) && usage[k] >= 0)) return null;
  return Object.fromEntries(keys.map(k => [k, usage[k]]));
}
