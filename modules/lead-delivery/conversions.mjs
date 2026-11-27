/** Offline manager qualifications. MP is never a fallback. Host persists intent first. */
export const VERSION = '1.1.0';
export class OfflineFailure extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
export function offlineCsv({ goal, occurredAt, clientId = '', yclid = '' }) {
  if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(goal) || !Number.isSafeInteger(occurredAt) || occurredAt < 0) {
    throw new OfflineFailure('failed', 'Invalid conversion');
  }
  const field = /^\d{1,30}$/.test(clientId) ? 'ClientId' : /^[A-Za-z0-9_-]{1,256}$/.test(yclid) ? 'Yclid' : '';
  if (!field) throw new OfflineFailure('failed', 'Missing attribution identifier');
  return `${field},Target,DateTime\n${field === 'ClientId' ? clientId : yclid},${goal},${occurredAt}\n`;
}
export async function uploadOffline({ counter, token, csv, comment, fetcher = fetch }) {
  if (!/^\d+$/.test(String(counter)) || !token) throw new OfflineFailure('failed', 'Offline OAuth is not configured');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'conversion.csv');
  const url = new URL(`https://api-metrika.yandex.net/management/v1/counter/${counter}/offline_conversions/upload`);
  if (comment) url.searchParams.set('comment', comment);
  let response;
  try {
    response = await fetcher(url, { method: 'POST', headers: { Authorization: `OAuth ${token}` }, body: form,
      signal: AbortSignal.timeout(10000) });
  } catch { throw new OfflineFailure('uncertain', 'Upload outcome unknown; inspect before replay'); }
  if (response.status === 429) throw new OfflineFailure('retry', 'Offline API rate limit');
  if (!response.ok) throw new OfflineFailure(response.status >= 500 ? 'uncertain' : 'failed', `Offline API HTTP ${response.status}`);
  let body;
  try { body = await response.json(); } catch { throw new OfflineFailure('uncertain', 'Unreadable upload acknowledgement'); }
  if (!body?.uploading?.id || body.uploading.line_quantity !== 1) throw new OfflineFailure('uncertain', 'Unconfirmed upload receipt');
  return { uploadId: String(body.uploading.id) };
}

/** Read-only OAuth watchdog; independent of conversion volume. */
export function createOAuthProbe({ counter, token, fetcher = (...args) => fetch(...args), now = () => Date.now() }) {
  let checked = null, status = 'checking', http = null, running = null;
  return {
    async check() {
      if (running) return running;
      if (checked !== null && now() - checked < 60000) return;
      running = (async () => {
        if (!counter || !token()) { status = 'missing'; http = null; checked = now(); return; }
        try {
          const response = await fetcher(`https://api-metrika.yandex.net/management/v1/counter/${counter}/offline_conversions/uploadings?limit=1`, {
            headers: { Authorization: `OAuth ${token()}` }, signal: AbortSignal.timeout(10000),
          });
          http = response.status;
          const body = await response.json();
          status = response.ok && Array.isArray(body.uploadings) ? 'valid' : [401, 403].includes(http) ? 'invalid' : 'unavailable';
        } catch { status = 'unavailable'; http = null; }
        checked = now();
      })();
      try { await running; } finally { running = null; }
    },
    stats() { return { ok: status === 'valid' && checked !== null && now() - checked < 180000,
      status, http, checked_age_seconds: checked === null ? null : (now() - checked) / 1000 }; },
  };
}
