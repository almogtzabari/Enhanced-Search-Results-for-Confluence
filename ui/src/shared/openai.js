export function normalizeApiBase(apiUrl) {
  const raw = String(apiUrl || '').trim() || 'https://api.openai.com/v1';
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
    || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS base URL without credentials, query parameters or fragments.');
  }
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|responses|models)$/i, '');
}

export function normalizeResponsesUrl(apiUrl) {
  return normalizeApiBase(apiUrl) + '/responses';
}
