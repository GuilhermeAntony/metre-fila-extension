import { QUEUE_URL } from '../config.js';
import { normalizeSnapshot, retryAfter } from './protocol.js';

export class ApiError extends Error {
  constructor(kind, waitMs = 0) { super(kind); this.kind = kind; this.waitMs = waitMs; }
}
export async function getSnapshot({ signal, fetchImpl = fetch, now = Date.now } = {}) {
  let response;
  const requestSignal = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(12_000)]);
  try {
    response = await fetchImpl(QUEUE_URL, {
      method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error',
      headers: { Accept: 'application/json' },
      signal: requestSignal
    });
  } catch (error) {
    if (signal?.aborted) throw new ApiError('cancelled');
    throw new ApiError('offline');
  }
  if (response.status === 401 || response.status === 403) throw new ApiError('expired');
  if (response.status === 429 || response.status === 503) throw new ApiError('limited', retryAfter(response.headers.get('Retry-After'), now()));
  if (!response.ok) throw new ApiError('server');
  if (!response.headers.get('Content-Type')?.toLowerCase().includes('application/json')) throw new ApiError('contract');
  // Bound body size without first allocating an unbounded body. No response-body logs.
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError('contract');
  const decoder = new TextDecoder(); let length = 0, body = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 2_000_000) { await reader.cancel(); throw new ApiError('contract'); }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return normalizeSnapshot(JSON.parse(body));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (signal?.aborted) throw new ApiError('cancelled');
    if (requestSignal.aborted || error instanceof TypeError) throw new ApiError('offline');
    throw new ApiError('contract');
  } finally { reader.releaseLock(); }
}
