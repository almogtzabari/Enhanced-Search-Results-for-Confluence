import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AI_MODEL_OPTIONS } from '../shared/constants.js';

const retired = new Set([
  'gpt-5-chat-latest', 'gpt-5.2-chat-latest', 'o3', 'o4-mini',
  'gpt-5', 'gpt-5-pro', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5-codex',
]);

const shutdownDates = new Map([
  ['gpt-4o', '2027-01-14'], ['gpt-4o-mini', '2027-01-14'],
  ['gpt-4.1', '2027-01-14'], ['gpt-4.1-mini', '2027-01-14'], ['gpt-4.1-nano', '2027-01-14'],
  ['gpt-5.1', '2027-04-01'],
]);
const known = new Map(AI_MODEL_OPTIONS.map(item => [item.value, item]));
const nonText = /(?:^|[-_.:])(audio|realtime|image|vision-preview|tts|transcribe|search|embedding|moderation|translate|speech|video|diarize|chat-latest|deep-research|instruct)(?:$|[-_.:])/i;

export function isModelId(id) {
  return typeof id === 'string' && /^[\w][\w.:/-]{0,199}$/.test(id) && !/^sk-/i.test(id);
}

function isTextCandidate(id) {
  return /^(?:gpt-\d|o\d)/i.test(id) && !nonText.test(id);
}

export function modelChoices(records, selected, today = new Date().toISOString().slice(0, 10)) {
  const recommended = [];
  const available = [];
  const legacy = [];
  let selectedWarning = '';
  let listed = false;
  const expiredIds = new Set();
  const addChoice = ({ id, shutdown }) => {
    if (!isModelId(id)) return;
    const builtIn = known.get(id);
    const date = shutdown || builtIn?.shutdown || shutdownDates.get(id);
    const expired = retired.has(id.replace(/-\d{4}-\d{2}-\d{2}$/, '')) || (date && date <= today);
    if (expired) {
      expiredIds.add(id);
      return;
    }
    if (!builtIn && !isTextCandidate(id)) return;
    const option = { value: id, label: builtIn?.label || id };
    if (date) {
      option.label += ' · Ends ' + date;
      if (id === selected) selectedWarning = 'Scheduled shutdown on ' + date + '. Choose a replacement.';
    }
    if (selected === id) listed = true;
    if (/^gpt-[1-5](?:[.-]|$)/.test(id) || date) legacy.push(option);
    else if (builtIn) recommended.push(option);
    else available.push(option);
  };

  records?.forEach(addChoice);
  const hasCatalog = recommended.length + available.length + legacy.length > 0;
  if (!hasCatalog) {
    // A provider may retire a bundled model earlier than its public shutdown date.
    for (const { value } of AI_MODEL_OPTIONS) {
      if (!expiredIds.has(value)) addChoice({ id: value });
    }
  }

  const options = [];
  const add = (group, rows) => rows.forEach(row => options.push({ ...row, group }));
  recommended.sort((a, b) => AI_MODEL_OPTIONS.indexOf(known.get(a.value)) - AI_MODEL_OPTIONS.indexOf(known.get(b.value)));
  add('Recommended', recommended);
  add('Available models', available);
  add('Legacy', legacy);
  if (!listed && selected) {
    const end = known.get(selected)?.shutdown || shutdownDates.get(selected);
    if (end) selectedWarning = 'Scheduled shutdown on ' + end + '. Choose a replacement.';
    if (expiredIds.has(selected) || retired.has(selected) || (end && end <= today)) {
      selectedWarning = 'Retired model. Choose a replacement.';
    }
    if (!selectedWarning && hasCatalog && !records.some(item => item.id === selected)) {
      selectedWarning = 'Saved model is not listed by this provider. Test it before use.';
    }
    add('Custom model', [{ value: selected, label: selected + (selectedWarning ? ' · Check availability' : ' (custom)') }]);
  }
  return { options, selectedWarning, hasCatalog };
}

export function modelRequest(message) {
  return new Promise((resolve) => {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime?.sendMessage) {
      resolve({ needsSetup: true });
      return;
    }
    try {
      runtime.sendMessage(message, (result) => {
        resolve(runtime.lastError || !result ? { failed: true } : result);
      });
    } catch {
      resolve({ failed: true });
    }
  });
}

export function useModelCatalog(enabled, selected) {
  const [catalog, setCatalog] = useState({});
  const serial = useRef(0);
  const refresh = async (force = false) => {
    if (!enabled) return;
    const ticket = ++serial.current;
    setCatalog(old => ({ ...old, loading: true }));
    const response = await modelRequest({ action: 'getModelCatalog', force });
    if (ticket === serial.current) setCatalog(response);
  };

  useEffect(() => {
    setCatalog({});
    if (!enabled) return undefined;
    const reload = () => {
      if (!document.hidden) void refresh();
    };
    const onChange = (changes, area) => {
      if ((area === 'sync' && (changes.customApiEndpoint || changes.enableAiFeatures))
        || (area === 'local' && (changes.openaiApiKey || changes.openaiKeyEndpoint))) {
        setCatalog({});
        void refresh();
      } else if (area === 'local') {
        const update = Object.entries(changes).find(([key]) => key.startsWith('modelCatalog:'));
        if (update && update[1].newValue?.checked !== update[1].oldValue?.checked) void refresh();
      }
    };
    const events = globalThis.chrome?.storage?.onChanged;
    void refresh();
    events?.addListener?.(onChange);
    document.addEventListener('visibilitychange', reload);
    const timer = setInterval(reload, 24 * 60 * 60 * 1000);
    return () => {
      serial.current += 1;
      clearInterval(timer);
      events?.removeListener?.(onChange);
      document.removeEventListener('visibilitychange', reload);
    };
  }, [enabled]);

  const choices = useMemo(() => modelChoices(catalog.models, selected), [catalog.models, selected]);
  let status = 'Built-in models';
  if (catalog.loading) status = 'Refreshing models…';
  else if (catalog.needsSetup) status = 'Save your API key and endpoint to discover models.';
  else if (catalog.failed) {
    const detail = catalog.status ? ' (HTTP ' + catalog.status + ')' : '';
    status = 'Refresh failed' + detail + '. Using ' + (choices.hasCatalog ? 'cached' : 'built-in') + ' models.';
  } else if (choices.hasCatalog) {
    status = 'Updated ' + new Date(catalog.checked).toLocaleString() + (catalog.temporary ? ' · Cache unavailable' : '');
  } else if (catalog.models) status = 'No recognized text models. Using built-in models.';
  return { ...choices, status, refresh, loading: !!catalog.loading };
}
