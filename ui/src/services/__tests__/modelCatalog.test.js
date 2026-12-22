import { describe, expect, it } from 'vitest';
import { modelChoices, isModelId } from '../modelCatalog.js';
import { normalizeApiBase } from '../../shared/openai.js';

describe('model choices', () => {
  it('groups text candidates, filters unsuitable models and retains the user choice', () => {
    const models = ['gpt-6-luna', 'gpt-7-new', 'gpt-5.6-sol', 'gpt-image-1', 'gpt-6-realtime', 'gpt-5-mini',
      'gpt-5-2025-08-07', 'gpt-4o-audio-preview', 'gpt-6-transcribe', 'gpt-6-search', 'embedding-small'];
    const { options, selectedWarning } = modelChoices(models.map(id => ({ id })), 'local/llm:2');
    expect(options.map(item => [item.group, item.value])).toEqual([
      ['Recommended', 'gpt-6-luna'], ['Available models', 'gpt-7-new'],
      ['Legacy', 'gpt-5.6-sol'], ['Custom model', 'local/llm:2'],
    ]);
    expect(selectedWarning).toContain('not listed');
  });

  it('handles shutdown dates without silently changing models', () => {
    const rows = [{ id: 'gpt-7', shutdown: '2030-02-01' }, { id: 'gpt-6-luna' }];
    expect(modelChoices(rows, 'gpt-7', '2030-01-31').selectedWarning).toContain('2030-02-01');
    expect(modelChoices(rows, 'gpt-7', '2030-02-01').selectedWarning).toContain('Retired');
    expect(modelChoices(rows, 'gpt-6-luna', '2030-02-01').options.map(o => o.value)).toEqual(['gpt-6-luna']);
    expect(modelChoices([], 'gpt-5').selectedWarning).toContain('Retired');
  });

  it('excludes provider-retired models from fallback choices but keeps a saved selection with a warning', () => {
    const records = [{ id: 'gpt-6.2-sol', shutdown: '2026-12-01' }, { id: 'whisper' }];
    const unselected = modelChoices(records, 'gpt-6-luna', '2026-12-02');
    expect(unselected.hasCatalog).toBe(false);
    expect(unselected.options.map(o => o.value)).not.toContain('gpt-6.2-sol');
    const selected = modelChoices(records, 'gpt-6.2-sol', '2026-12-02');
    expect(selected.options.find(o => o.value === 'gpt-6.2-sol').group).toBe('Custom model');
    expect(selected.selectedWarning).toContain('Retired');
  });

  it('recognizes a manually selected provider ID outside the known model families', () => {
    const records = [{ id: 'local/custom' }, { id: 'gpt-6-luna' }];
    expect(modelChoices(records, 'local/custom').selectedWarning).toBe('');
  });

  it('offers built-in choices without a usable list and validates custom IDs', () => {
    expect(modelChoices([{ id: 'whisper' }], 'custom').hasCatalog).toBe(false);
    expect(modelChoices([], 'custom').options.some(o => o.value === 'gpt-6.2-sol')).toBe(true);
    expect(isModelId('vendor/llm:4')).toBe(true);
    for (const id of ['', 'model with spaces', 'sk-test-secret', '<script>', 'a'.repeat(201)]) expect(isModelId(id)).toBe(false);
  });

  it('keeps proxy prefixes and refuses URLs that cannot safely receive credentials', () => {
    for (const suffix of ['', '/', '/responses', '/models/', '/chat/completions']) {
      expect(normalizeApiBase('https://example.org/proxy/v1' + suffix)).toBe('https://example.org/proxy/v1');
    }
    for (const url of ['https://user:pw@example.org/v1', 'http://example.org/', 'https://example.org/?secret=test', 'file:///tmp']) {
      expect(() => normalizeApiBase(url)).toThrow();
    }
    expect(normalizeApiBase('http://127.0.0.1:5000/v1')).toBe('http://127.0.0.1:5000/v1');
  });
});
