const DEBUG = false;
const DB_NAME = 'ConfluenceSummariesDB';
const DB_VERSION = 5;
const SUMMARY_STORE = 'summaries';
const CONVERSATION_STORE = 'conversations';
const SAVED_SEARCH_STORE = 'saved_searches';

const log = {
    debug: (...args) => DEBUG && console.debug('[DEBUG]', ...args),
    info: (...args) => console.info('[INFO]', ...args),
    warn: (...args) => console.warn('[WARN]', ...args),
    error: (...args) => console.error('[ERROR]', ...args),
};

const grantedDomains = new Set();
let domainSettingsCache = [];
let domainSettingsCacheReady = false;
let domainSettingsLoadPromise = null;
let dbPromise = null;

function hasOptionalOriginPermissions(entries) {
    if (!Array.isArray(entries)) return false;
    return entries.some((entry) => (
        typeof entry === 'string'
        && (entry === '<all_urls>' || entry.includes('://'))
    ));
}

function supportsDynamicOriginPermissionRequests() {
    if (!chrome.permissions || !chrome.permissions.contains || !chrome.permissions.request) {
        return false;
    }
    const manifest = chrome.runtime?.getManifest?.();
    if (!manifest || typeof manifest !== 'object') {
        return false;
    }
    const mv = Number(manifest.manifest_version || 0);
    if (mv >= 3) {
        return hasOptionalOriginPermissions(manifest.optional_host_permissions);
    }
    return hasOptionalOriginPermissions(manifest.optional_permissions);
}

function normalizeHost(value) {
    return String(value || '').trim().toLowerCase().replace(/\.+$/, '');
}

function hostnameMatchesDomain(hostname, domain) {
    const host = normalizeHost(hostname);
    const target = normalizeHost(domain);
    if (!host || !target) return false;
    return host === target || host.endsWith(`.${target}`);
}

function normalizeDomainSettingsEntries(entries) {
    if (!Array.isArray(entries)) return [];
    return [...new Set(entries
        .map((entry) => normalizeHost(entry?.domain))
        .filter(Boolean))];
}

function setDomainSettingsCache(entries) {
    domainSettingsCache = normalizeDomainSettingsEntries(entries);
    domainSettingsCacheReady = true;
    return domainSettingsCache;
}

function loadDomainSettingsCache() {
    if (domainSettingsLoadPromise) return domainSettingsLoadPromise;

    domainSettingsLoadPromise = new Promise((resolve) => {
        chrome.storage.sync.get('domainSettings', (data) => {
            const error = chrome.runtime?.lastError;
            if (error) {
                log.error('Failed to load domain settings cache:', error.message || error);
                domainSettingsCacheReady = true;
                const fallbackDomains = domainSettingsCache;
                domainSettingsLoadPromise = null;
                resolve(fallbackDomains);
                return;
            }

            const nextDomains = setDomainSettingsCache(data?.domainSettings);
            domainSettingsLoadPromise = null;
            resolve(nextDomains);
        });
    });

    return domainSettingsLoadPromise;
}

function withDomainSettingsCache(handler) {
    if (domainSettingsCacheReady) {
        handler(domainSettingsCache);
        return;
    }

    loadDomainSettingsCache().then((domains) => {
        handler(domains);
    });
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.domainSettings) return;
    setDomainSettingsCache(changes.domainSettings.newValue);
});

// Preload cache on service worker startup to avoid repeated sync reads on first tab updates.
loadDomainSettingsCache();

function injectContentScript(tabId) {
    if (chrome.scripting && typeof chrome.scripting.executeScript === 'function') {
        chrome.scripting.executeScript({
            target: { tabId },
            files: ['extension/content/content.js']
        }, () => {
            if (chrome.runtime.lastError) {
                log.error('Injection failed:', chrome.runtime.lastError);
            }
        });
        return;
    }

    if (chrome.tabs && typeof chrome.tabs.executeScript === 'function') {
        chrome.tabs.executeScript(tabId, {
            file: 'extension/content/content.js'
        }, () => {
            if (chrome.runtime.lastError) {
                log.error('Injection failed:', chrome.runtime.lastError);
            }
        });
        return;
    }

    log.error('No supported script injection API found for this browser/runtime.');
}

// Listen for messages from content scripts or other parts of the extension
chrome.runtime.onMessage.addListener(function (request) {
    if (request.action === 'openTab') {
        chrome.tabs.create({ url: request.url });
    } else if (request.action === 'openSearchTab') {
        const params = new URLSearchParams({
            searchText: String(request.searchText || ''),
            baseUrl: String(request.baseUrl || '')
        });
        if (request.focusSearch) {
            params.set('focusSearch', '1');
        }
        const url = `${chrome.runtime.getURL('views/index.html')}?${params.toString()}`;
        chrome.tabs.create({ url });
    }
});

if (chrome.runtime?.onInstalled?.addListener) {
    chrome.runtime.onInstalled.addListener((details) => {
        if (!details || (details.reason !== 'install' && details.reason !== 'update')) return;

        const fallbackOpenOptionsTab = () => {
            try {
                chrome.tabs?.create?.({ url: chrome.runtime.getURL('options/options.html') });
            } catch (err) {
                log.error('Failed to open options page on install/update:', err);
            }
        };

        if (chrome.runtime?.openOptionsPage) {
            chrome.runtime.openOptionsPage(() => {
                if (chrome.runtime?.lastError) {
                    fallbackOpenOptionsTab();
                }
            });
            return;
        }

        fallbackOpenOptionsTab();
    });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.action !== 'ensureApiOriginPermission') return;

    let origin = '';
    try {
        origin = new URL(String(request.origin || '')).origin;
    } catch {
        sendResponse({ granted: false, error: 'Invalid API origin' });
        return false;
    }

    ensureOriginPermission(origin, {
        requestIfMissing: request?.requestIfMissing !== false
    })
        .then((result) => {
            sendResponse({
                granted: !!result.granted,
                error: result.error || ''
            });
        })
        .catch((err) => {
            sendResponse({
                granted: false,
                error: err?.message || 'Failed to request endpoint permission'
            });
        });

    return true;
});


// Listen for tab updates to inject content scripts dynamically
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return;

    const tabUrl = typeof tab?.url === 'string' ? tab.url : '';
    if (!tabUrl) return;

    let url;
    try {
        url = new URL(tabUrl);
    } catch {
        return;
    }

    if (!/^https?:$/.test(url.protocol)) return;

    withDomainSettingsCache((domains) => {
        if (!Array.isArray(domains) || domains.length === 0) return;

        const matchedDomain = domains.find((domain) => hostnameMatchesDomain(url.hostname, domain));
        if (!matchedDomain) return;

        const origin = `*://${matchedDomain}/*`;

        if (chrome.permissions && chrome.permissions.contains) {
            if (grantedDomains.has(origin)) {
                injectContentScript(tabId);
            } else {
                chrome.permissions.contains({ origins: [origin] }, (hasPermission) => {
                    const permissionError = chrome.runtime?.lastError;
                    if (permissionError) {
                        log.error(`Permission check failed for ${origin}:`, permissionError.message || permissionError);
                        return;
                    }
                    log.debug(`Permission check for ${origin}:`, hasPermission);
                    if (hasPermission) {
                        grantedDomains.add(origin);
                        injectContentScript(tabId);
                    } else {
                        log.debug('No permission for domain:', matchedDomain);
                    }
                });
            }
            return;
        }

        // Fallback path for runtimes that do not expose optional-host permission checks.
        injectContentScript(tabId);
    });
});

function openDb() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
        try {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onerror = () => {
                dbPromise = null;
                reject(request.error);
            };
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => {
                    try {
                        db.close();
                    } catch {
                        // ignore close errors
                    }
                    dbPromise = null;
                };
                db.onclose = () => {
                    dbPromise = null;
                };
                resolve(db);
            };
            request.onupgradeneeded = e => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(SUMMARY_STORE))
                    db.createObjectStore(SUMMARY_STORE, { keyPath: ['contentId', 'baseUrl'] });
                if (!db.objectStoreNames.contains(CONVERSATION_STORE))
                    db.createObjectStore(CONVERSATION_STORE, { keyPath: ['contentId', 'baseUrl'] });
                if (!db.objectStoreNames.contains(SAVED_SEARCH_STORE))
                    db.createObjectStore(SAVED_SEARCH_STORE, { keyPath: 'id' });
            };
        } catch (err) {
            dbPromise = null;
            reject(err);
        }
    });

    return dbPromise;
}

function runDbActionWithConnection(db, store, mode, operation, payload) {
    return new Promise((resolve, reject) => {
        log.debug(`[DB] dbAction called with store="${store}", mode="${mode}", operation="${operation}"`);
        let tx;
        try {
            tx = db.transaction(store, mode);
        } catch (err) {
            const wrappedError = new Error(`Transaction failed: ${err.message}`);
            wrappedError.name = err?.name || wrappedError.name;
            wrappedError.cause = err;
            reject(wrappedError);
            return;
        }

        const os = tx.objectStore(store);
        let req;
        try {
            if (operation === 'put') req = os.put(payload);
            else if (operation === 'get') req = os.get(payload);
            else if (operation === 'getAll') req = os.getAll();
            else if (operation === 'clear') req = os.clear();
            else if (operation === 'delete') req = os.delete(payload);
            else {
                reject(new Error(`Unsupported operation: ${operation}`));
                return;
            }
        } catch (err) {
            reject(err);
            return;
        }

        tx.oncomplete = () => log.debug(`[DB] ${operation} complete on ${store}`);
        tx.onerror = () => {
            log.error(`[DB] Transaction error: ${tx.error?.message || 'unknown error'}`);
            reject(tx.error);
        };

        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function dbAction(store, mode, operation, payload) {
    return openDb()
        .then((db) => runDbActionWithConnection(db, store, mode, operation, payload))
        .catch((err) => {
            const retryable = err?.name === 'InvalidStateError';
            if (!retryable) throw err;
            dbPromise = null;
            return openDb().then((db) => runDbActionWithConnection(db, store, mode, operation, payload));
        });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg.dbAction) return;
    const { store, mode, op, payload } = msg;
    dbAction(store, mode, op, payload)
        .then(result => sendResponse({ success: true, result }))
        .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // keep message channel open
});

function buildResponsesPayload({ model, messages, reasoningEffort }) {
    const safeMessages = Array.isArray(messages) ? messages : [];
    let instructions = '';
    const input = [];

    safeMessages.forEach((msg) => {
        if (!msg || typeof msg.content !== 'string') return;
        const role = msg.role || 'user';

        // Use the first system message as Responses API instructions.
        if (!instructions && role === 'system') {
            instructions = msg.content;
            return;
        }

        if (role === 'assistant' || role === 'developer' || role === 'user') {
            input.push({ role, content: msg.content });
        } else {
            input.push({ role: 'user', content: msg.content });
        }
    });

    const payload = { model, input };
    if (instructions) payload.instructions = instructions;
    if (reasoningEffort) payload.reasoning = { effort: reasoningEffort };
    return payload;
}

function performOpenAIRequest({ apiKey, apiUrl, model, messages, reasoningEffort }, sendResponse) {
    (async () => {
        try {
            const payload = buildResponsesPayload({ model, messages, reasoningEffort });

            const res = await fetch(apiUrl, {
                redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                },
                body: JSON.stringify(payload)
            });

            if (!res.ok) {
                const text = await res.text();
                sendResponse({ success: false, error: `HTTP ${res.status}: ${text}` });
            } else {
                const data = await res.json();
                sendResponse({ success: true, data });
            }
        } catch (err) {
            sendResponse({ success: false, error: err.message });
        }
    })();
}

function ensureOriginPermission(origin, { requestIfMissing = true } = {}) {
    return new Promise((resolve) => {
        if (!supportsDynamicOriginPermissionRequests()) {
            resolve({ granted: true, error: '' });
            return;
        }

        const originPattern = `${origin}/*`;
        chrome.permissions.contains({ origins: [originPattern] }, (hasPermission) => {
            const containsError = chrome.runtime?.lastError;
            if (containsError) {
                resolve({
                    granted: false,
                    error: containsError.message || 'Failed to check endpoint permission'
                });
                return;
            }
            if (hasPermission) {
                resolve({ granted: true, error: '' });
                return;
            }

            if (!requestIfMissing) {
                resolve({ granted: false, error: 'Endpoint permission is missing' });
                return;
            }

            chrome.permissions.request({ origins: [originPattern] }, (granted) => {
                const requestError = chrome.runtime?.lastError;
                if (requestError) {
                    resolve({
                        granted: false,
                        error: requestError.message || 'Failed to request endpoint permission'
                    });
                    return;
                }
                if (!granted) {
                    resolve({ granted: false, error: 'Permission denied for custom endpoint' });
                    return;
                }

                chrome.permissions.contains({ origins: [originPattern] }, (verified) => {
                    const verifyError = chrome.runtime?.lastError;
                    if (verifyError) {
                        resolve({
                            granted: false,
                            error: verifyError.message || 'Failed to verify endpoint permission'
                        });
                        return;
                    }
                    if (verified) {
                        resolve({ granted: true, error: '' });
                    } else {
                        resolve({ granted: false, error: 'Permission was not granted for custom endpoint' });
                    }
                });
            });
        });
    });
}

// Model discovery and tests are extension-only operations. Neither accepts a URL,
// credential, page content or prompt from the requesting document.
const catalogRequests = new Map();
const catalogMaxAge = 24 * 60 * 60 * 1000;
const retryDelay = 5 * 60 * 1000;

function readSettings(area, keys) {
    return new Promise((resolve, reject) => {
        chrome.storage[area].get(keys, (data) => {
            if (chrome.runtime.lastError) reject(new Error('Storage unavailable'));
            else resolve(data);
        });
    });
}

async function savedConnection() {
    const [local, sync] = await Promise.all([
        readSettings('local', ['openaiApiKey', 'openaiKeyEndpoint']),
        readSettings('sync', ['customApiEndpoint', 'enableAiFeatures', 'enableSummaries', 'enableFloatingSummarize']),
    ]);
    const enabled = sync.enableAiFeatures ?? (sync.enableSummaries || sync.enableFloatingSummarize);
    const base = sync.customApiEndpoint || 'https://api.openai.com/v1';
    const key = local.openaiApiKey?.trim();
    if (!enabled || !key || local.openaiKeyEndpoint !== base) return null;
    const url = new URL(base);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash
        || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) return null;
    const permission = await ensureOriginPermission(url.origin, { requestIfMissing: false });
    return permission.granted ? { base, key } : null;
}

async function fetchModelData(connection, path, signal, body) {
    const headers = { Authorization: 'Bearer ' + connection.key };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(connection.base + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal,
    });
    if (!response.ok) {
        const failure = new Error('Request failed');
        failure.status = response.status;
        throw failure;
    }
    return response.json();
}

function validModelId(id) {
    return typeof id === 'string' && /^[\w][\w.:/-]{0,199}$/.test(id) && !/^sk-/i.test(id);
}

async function listModels(connection, signal) {
    const models = new Map();
    let path = '/models';
    for (let page = 0; page < 20; page += 1) {
        const result = await fetchModelData(connection, path, signal);
        if (!Array.isArray(result?.data)) throw new Error('Bad catalog');
        for (const item of result.data) {
            if (!validModelId(item?.id)) continue;
            const shutdown = /^\d{4}-\d{2}-\d{2}$/.test(item.shutdown_date) ? item.shutdown_date : null;
            models.set(item.id, { id: item.id, shutdown });
            if (models.size > 10000) throw new Error('Catalog too large');
        }
        if (!result.has_more) {
            if (!models.size) throw new Error('Empty catalog');
            return Array.from(models.values());
        }
        if (!result.last_id || !models.has(result.last_id)) throw new Error('Missing cursor');
        path = '/models?after=' + encodeURIComponent(result.last_id);
    }
    throw new Error('Incomplete catalog');
}

async function readCatalog(connection, cacheKey, force) {
    const cached = (await readSettings('local', [cacheKey]))[cacheKey];
    const age = Date.now() - cached?.checked;
    const previous = Array.isArray(cached?.models) ? cached.models : [];
    if (!force && age >= 0 && age < (cached?.failed ? retryDelay : catalogMaxAge)) {
        return { ...cached, models: previous };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let entry;
    try {
        const models = await listModels(connection, controller.signal);
        entry = { models, checked: Date.now(), failed: false };
    } catch (error) {
        entry = { models: previous, checked: Date.now(), failed: true, status: error.status || 0 };
    } finally {
        clearTimeout(timer);
    }
    await new Promise((resolve) => chrome.storage.local.set({ [cacheKey]: entry }, () => {
        // A full storage area must not discard live results.
        if (chrome.runtime.lastError) entry.temporary = true;
        resolve();
    }));
    return entry;
}

async function modelCatalog(connection, force) {
    const input = new TextEncoder().encode(connection.base + '\n' + connection.key);
    const digest = await crypto.subtle.digest('SHA-256', input);
    const key = 'modelCatalog:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (!catalogRequests.has(key)) {
        const task = readCatalog(connection, key, force).finally(() => catalogRequests.delete(key));
        catalogRequests.set(key, task);
    }
    return catalogRequests.get(key);
}

async function testModel(connection, model, effort) {
    if (!validModelId(model)) return { ok: false };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
        const payload = { model, input: 'Reply with OK.', store: false };
        if (['low', 'medium', 'high'].includes(effort)) payload.reasoning = { effort };
        const result = await fetchModelData(connection, '/responses', controller.signal, payload);
        const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
        const output = hasText(result?.output_text) || result?.output?.some(item =>
            item.content?.some(part => part.type === 'output_text' && hasText(part.text)));
        return { ok: !!output && !result.error && (!result.status || result.status === 'completed') };
    } finally {
        clearTimeout(timer);
    }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!['getModelCatalog', 'testAiModel'].includes(request?.action)) return;
    const page = sender.url?.split(/[?#]/)[0];
    const options = page === chrome.runtime.getURL('options/options.html');
    if (!options && (request.action === 'testAiModel' || page !== chrome.runtime.getURL('views/index.html'))) return;
    savedConnection().then((connection) => {
        if (!connection) return { needsSetup: true };
        if (request.action === 'testAiModel') return testModel(connection, request.model, request.effort);
        return modelCatalog(connection, options && request.force === true);
    }).then(sendResponse, (error) => sendResponse({ failed: true, status: error.status || 0 }));
    return true;
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'openaiRequest') {
        let origin = '';
        try {
            origin = new URL(msg.payload.apiUrl).origin;
        } catch {
            sendResponse({ success: false, error: 'Invalid API URL' });
            return false;
        }
        const senderUrl = String(sender?.url || '');

        if (senderUrl.startsWith('moz-extension://')) {
            // Block sendMessage from Firefox extension pages — use port instead
            sendResponse({ success: false, error: 'Use port-based connection for Firefox' });
            return false;
        }

        ensureOriginPermission(origin, { requestIfMissing: false }).then((result) => {
            if (!result.granted) {
                sendResponse({ success: false, error: result.error || 'Permission denied for custom endpoint' });
                return;
            }
            performOpenAIRequest(msg.payload, sendResponse);
        });

        return true;
    }
});

chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'openaiPort') return;

    let isConnected = true;
    let keepAliveTimer = null;
    let activeFetchController = null;

    const postToPort = (payload) => {
        if (!isConnected) return false;
        try {
            port.postMessage(payload);
            return true;
        } catch {
            return false;
        }
    };

    const clearKeepAlive = () => {
        if (!keepAliveTimer) return;
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
    };

    const startKeepAlive = () => {
        clearKeepAlive();
        keepAliveTimer = setInterval(() => {
            if (!postToPort({ keepAlive: true })) {
                clearKeepAlive();
            }
        }, 25000); // every 25s to avoid 30s timeout
    };

    const abortActiveFetch = () => {
        if (!activeFetchController) return;
        activeFetchController.abort();
        activeFetchController = null;
    };

    const cleanupConnection = () => {
        clearKeepAlive();
        abortActiveFetch();
    };

    port.onDisconnect.addListener(() => {
        isConnected = false;
        cleanupConnection();
    });

    port.onMessage.addListener((msg) => {
        const { apiKey, apiUrl, model, messages, reasoningEffort } = msg || {};
        (async () => {
            let origin;
            try {
                origin = new URL(apiUrl).origin;
            } catch {
                postToPort({ success: false, error: 'Invalid API URL' });
                return;
            }

            const permission = await ensureOriginPermission(origin, { requestIfMissing: false });
            if (!permission.granted) {
                postToPort({ success: false, error: permission.error || 'Permission denied for custom endpoint' });
                return;
            }
            if (!isConnected) return;

            abortActiveFetch();
            const fetchController = new AbortController();
            activeFetchController = fetchController;
            startKeepAlive();

            try {
                const payload = buildResponsesPayload({ model, messages, reasoningEffort });
                const res = await fetch(apiUrl, {
                    redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${apiKey}`
                    },
                    body: JSON.stringify(payload),
                    signal: fetchController.signal
                });

                if (!res.ok) {
                    const text = await res.text();
                    postToPort({ success: false, error: `HTTP ${res.status}: ${text}` });
                    return;
                }

                const data = await res.json();
                postToPort({ success: true, data });
            } catch (err) {
                if (err?.name === 'AbortError') return;
                postToPort({ success: false, error: err?.message || 'OpenAI request failed' });
            } finally {
                if (activeFetchController === fetchController) {
                    activeFetchController = null;
                }
                clearKeepAlive();
            }
        })();
    });
});
