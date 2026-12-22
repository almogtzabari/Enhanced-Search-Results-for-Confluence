import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const backgroundSource = readFileSync(
  resolve(process.cwd(), '../background/background.js'),
  'utf8',
);

function loadBackgroundRuntime({
  manifestVersion = 3,
  domainSettings = [{ domain: 'example.atlassian.net' }],
  hasScripting = true,
  hasTabsExecuteScript = true,
  hasPermissions = true,
  permissionGranted = true,
  hasOpenOptionsPage = true,
} = {}) {
  const runtimeOnMessageListeners = [];
  const runtimeOnConnectListeners = [];
  const runtimeOnInstalledListeners = [];
  const tabUpdatedListeners = [];
  const storageChangedListeners = [];

  const chrome = {
    runtime: {
      lastError: null,
      getManifest: vi.fn(() => (
        manifestVersion >= 3
          ? { manifest_version: manifestVersion, optional_host_permissions: ['https://*/*'] }
          : { manifest_version: manifestVersion, optional_permissions: ['https://*/*'] }
      )),
      getURL: vi.fn((path) => `chrome-extension://test/${path}`),
      openOptionsPage: hasOpenOptionsPage ? vi.fn((callback) => callback?.()) : undefined,
      onMessage: {
        addListener: vi.fn((listener) => runtimeOnMessageListeners.push(listener)),
      },
      onConnect: {
        addListener: vi.fn((listener) => runtimeOnConnectListeners.push(listener)),
      },
      onInstalled: {
        addListener: vi.fn((listener) => runtimeOnInstalledListeners.push(listener)),
      },
    },
    storage: {
      sync: {
        get: vi.fn((key, callback) => {
          if (key === 'domainSettings') {
            callback({ domainSettings });
            return;
          }
          callback({});
        }),
      },
      onChanged: {
        addListener: vi.fn((listener) => storageChangedListeners.push(listener)),
      },
    },
    tabs: {
      create: vi.fn(),
      onUpdated: {
        addListener: vi.fn((listener) => tabUpdatedListeners.push(listener)),
      },
    },
  };

  if (hasTabsExecuteScript) {
    chrome.tabs.executeScript = vi.fn((_tabId, _details, callback) => callback?.());
  }

  if (hasScripting) {
    chrome.scripting = {
      executeScript: vi.fn((_details, callback) => callback?.()),
    };
  }

  if (hasPermissions) {
    chrome.permissions = {
      contains: vi.fn((_query, callback) => callback(permissionGranted)),
      request: vi.fn((_query, callback) => callback(true)),
    };
  }

  const context = vm.createContext({
    chrome,
    console,
    URL,
    URLSearchParams,
    fetch: vi.fn(),
    crypto: webcrypto,
    AbortController,
    TextEncoder,
    indexedDB: {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });

  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  return {
    chrome,
    fetch: context.fetch,
    tabUpdatedListeners,
    runtimeOnMessageListeners,
    runtimeOnConnectListeners,
    runtimeOnInstalledListeners,
    storageChangedListeners,
  };
}

function catalogFixture(manifestVersion = 3, permissionGranted = true) {
  const { chrome, fetch, runtimeOnMessageListeners } = loadBackgroundRuntime({ manifestVersion, permissionGranted });
  const base = 'https://proxy.example.org/team/v1';
  const local = { openaiApiKey: 'fake-key', openaiKeyEndpoint: base };
  const sync = { enableAiFeatures: true, customApiEndpoint: base };
  chrome.storage.sync.get.mockImplementation((keys, cb) => cb(sync));
  chrome.storage.local = {
    get: (keys, cb) => cb(local),
    set: (values, cb) => { Object.assign(local, values); cb(); },
  };
  const send = (request = {}, page = 'options/options.html') => new Promise((resolveMessage) => {
    const handled = runtimeOnMessageListeners.some(listener => listener(
      { action: 'getModelCatalog', ...request }, { url: chrome.runtime.getURL(page) }, resolveMessage,
    ));
    if (!handled) resolveMessage(null);
  });
  return { fetch, local, sync, base, send, chrome };
}

const response = (json, status = 200) => ({ ok: status === 200, status, json: async () => json });

describe.each([2, 3])('model provider, manifest v%i', (version) => {
  it('paginates the saved endpoint, collapses concurrent requests and stores only catalog metadata', async () => {
    const { fetch, send, local, base } = catalogFixture(version);
    fetch.mockResolvedValueOnce(response({ data: [{ id: 'gpt-6-luna', extra: 'private' }, { id: 'sk-dummy' }], has_more: true, last_id: 'gpt-6-luna' }))
      .mockResolvedValueOnce(response({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-7', shutdown_date: '2030-01-01' }] }));
    const [a, b] = await Promise.all([send({ apiUrl: 'https://wrong.example.org' }), send({}, 'views/index.html?mode=content-modal')]);
    expect(a.models).toEqual([{ id: 'gpt-6-luna', shutdown: null }, { id: 'gpt-7', shutdown: '2030-01-01' }]);
    expect(b).toEqual(a);
    expect(await send()).toEqual(a);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([base + '/models', base + '/models?after=gpt-6-luna']);
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', method: 'GET', body: undefined });
    const cache = JSON.stringify(Object.entries(local).filter(([key]) => key.startsWith('modelCatalog:')));
    expect(cache).not.toMatch(/fake-key|private|proxy\.example/);
  });

  it('expires after a day, preserves the last good list and isolates key and endpoint changes', async () => {
    const { fetch, send, local, sync } = catalogFixture(version);
    fetch.mockResolvedValueOnce(response({ data: [{ id: 'gpt-6-luna' }] }))
      .mockResolvedValue(response({}, 403));
    const initial = await send();
    const key = Object.keys(local).find(name => name.startsWith('modelCatalog:'));
    local[key].checked -= 86400000;
    expect(await send()).toMatchObject({ models: initial.models, failed: true, status: 403 });
    await send();
    expect(fetch).toHaveBeenCalledTimes(2);
    await send({ force: true });
    expect(fetch).toHaveBeenCalledTimes(3);
    local.openaiApiKey = 'different';
    expect((await send()).models).toEqual([]);
    local.openaiApiKey = 'fake-key';
    sync.customApiEndpoint = 'https://another.example.org/v1';
    expect((await send()).needsSetup).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
    local.openaiKeyEndpoint = sync.customApiEndpoint;
    expect((await send()).models).toEqual([]);
  });

  it('never requests new permissions, consults disabled connections or uses an unpaired key', async () => {
    const { fetch, send, local, sync, chrome } = catalogFixture(version, false);
    expect((await send()).needsSetup).toBe(true);
    expect(chrome.permissions.request).not.toHaveBeenCalled();
    chrome.permissions.contains.mockImplementation((opts, cb) => cb(true));
    sync.enableAiFeatures = false;
    expect((await send()).needsSetup).toBe(true);
    sync.enableAiFeatures = true;
    delete local.openaiKeyEndpoint;
    expect((await send()).needsSetup).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires a real text response and never sends a page, prompt override or user-supplied URL during a test', async () => {
    const { fetch, send, base } = catalogFixture(version);
    const message = { action: 'testAiModel', model: 'custom-id', effort: 'low', apiUrl: 'https://wrong.example.org', input: 'private' };
    expect(await send(message, 'views/index.html')).toBeNull();
    expect(await send({ ...message, model: 'sk-dummy' })).toEqual({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(response({}, 400))
      .mockResolvedValueOnce(response({ status: 'incomplete', output_text: 'partial' }))
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(response({ output: [{ content: [{ type: 'output_text', text: 'OK' }] }] }));
    expect(await send(message)).toMatchObject({ status: 400, failed: true });
    expect((await send(message)).ok).toBe(false);
    expect((await send(message)).ok).toBe(false);
    expect((await send(message)).ok).toBe(true);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(base + '/responses');
    expect(JSON.parse(init.body)).toEqual({ model: 'custom-id', input: 'Reply with OK.', store: false, reasoning: { effort: 'low' } });
  });
});

describe('background runtime injection behavior', () => {
  it('injects with chrome.scripting.executeScript when available', () => {
    const runtime = loadBackgroundRuntime({
      hasScripting: true,
      hasTabsExecuteScript: true,
      hasPermissions: true,
      permissionGranted: true,
    });

    expect(runtime.tabUpdatedListeners).toHaveLength(1);
    runtime.tabUpdatedListeners[0](
      101,
      { status: 'complete' },
      { url: 'https://sub.example.atlassian.net/wiki/spaces/ENG' },
    );

    expect(runtime.chrome.permissions.contains).toHaveBeenCalledWith(
      { origins: ['*://example.atlassian.net/*'] },
      expect.any(Function),
    );
    expect(runtime.chrome.scripting.executeScript).toHaveBeenCalledWith(
      { target: { tabId: 101 }, files: ['extension/content/content.js'] },
      expect.any(Function),
    );
    expect(runtime.chrome.tabs.executeScript).not.toHaveBeenCalled();
  });

  it('falls back to chrome.tabs.executeScript when scripting API is unavailable', () => {
    const runtime = loadBackgroundRuntime({
      hasScripting: false,
      hasTabsExecuteScript: true,
      hasPermissions: true,
      permissionGranted: true,
    });

    runtime.tabUpdatedListeners[0](
      202,
      { status: 'complete' },
      { url: 'https://example.atlassian.net/wiki' },
    );

    expect(runtime.chrome.tabs.executeScript).toHaveBeenCalledWith(
      202,
      { file: 'extension/content/content.js' },
      expect.any(Function),
    );
  });

  it('does not inject when optional host permission is missing', () => {
    const runtime = loadBackgroundRuntime({
      hasScripting: true,
      hasTabsExecuteScript: true,
      hasPermissions: true,
      permissionGranted: false,
    });

    runtime.tabUpdatedListeners[0](
      303,
      { status: 'complete' },
      { url: 'https://example.atlassian.net/wiki' },
    );

    expect(runtime.chrome.permissions.contains).toHaveBeenCalledTimes(1);
    expect(runtime.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(runtime.chrome.tabs.executeScript).not.toHaveBeenCalled();
  });

  it('injects without permission checks when permissions API is unavailable', () => {
    const runtime = loadBackgroundRuntime({
      hasScripting: true,
      hasTabsExecuteScript: true,
      hasPermissions: false,
      permissionGranted: false,
    });

    runtime.tabUpdatedListeners[0](
      404,
      { status: 'complete' },
      { url: 'https://example.atlassian.net/wiki' },
    );

    expect(runtime.chrome.scripting.executeScript).toHaveBeenCalledWith(
      { target: { tabId: 404 }, files: ['extension/content/content.js'] },
      expect.any(Function),
    );
  });

  it('opens options page automatically on install/update', () => {
    const runtime = loadBackgroundRuntime({
      hasOpenOptionsPage: true,
    });

    expect(runtime.runtimeOnInstalledListeners).toHaveLength(1);
    runtime.runtimeOnInstalledListeners[0]({ reason: 'install' });
    expect(runtime.chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1);

    runtime.runtimeOnInstalledListeners[0]({ reason: 'update' });
    expect(runtime.chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(2);
  });

  it('falls back to opening options tab when openOptionsPage is unavailable', () => {
    const runtime = loadBackgroundRuntime({
      hasOpenOptionsPage: false,
    });

    expect(runtime.runtimeOnInstalledListeners).toHaveLength(1);
    runtime.runtimeOnInstalledListeners[0]({ reason: 'install' });
    expect(runtime.chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://test/options/options.html',
    });
  });
});
