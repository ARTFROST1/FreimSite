/** Offline manager qualifications. MP is never a fallback. Host persists intent first. */
export const VERSION = '1.2.0';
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
export async function uploadOffline({ counter, token, csv, comment, fetcher = fetch, onResponse = () => {} }) {
  if (!/^\d+$/.test(String(counter)) || !token) throw new OfflineFailure('failed', 'Offline OAuth is not configured');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'conversion.csv');
  const url = new URL(`https://api-metrika.yandex.net/management/v1/counter/${counter}/offline_conversions/upload`);
  if (comment) url.searchParams.set('comment', comment);
  let response;
  try {
    response = await fetcher(url, { method: 'POST', headers: { Authorization: `OAuth ${token}` }, body: form,
      signal: AbortSignal.timeout(10000) });
  } catch (error) {
    onResponse(null);
    const safe=['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT'].includes(error?.cause?.code);
    throw new OfflineFailure(safe?'retry':'uncertain',safe?'Offline connection unavailable':'Upload outcome unknown; inspect before replay');
  }
  onResponse(response.status);
  if ([401,403].includes(response.status)) throw new OfflineFailure('retry',`Offline API HTTP ${response.status}`);
  if (response.status === 429) throw new OfflineFailure('retry', 'Offline API rate limit');
  if (!response.ok) throw new OfflineFailure(response.status >= 500 ? 'uncertain' : 'failed', `Offline API HTTP ${response.status}`);
  let body;
  try { body = await response.json(); } catch { throw new OfflineFailure('uncertain', 'Unreadable upload acknowledgement'); }
  if (!body?.uploading?.id || body.uploading.line_quantity !== 1) throw new OfflineFailure('uncertain', 'Unconfirmed upload receipt');
  return { uploadId: String(body.uploading.id) };
}

/** Observe actual operations only; no timer, request or idle expiry. */
export function createOAuthObserver({ now = () => Date.now() } = {}) {
  let checked = null, status = 'not_checked', http = null;
  return {
    record(code) {
      http=code; checked=now();
      status=code !== null && code>=200 && code<300 ? 'valid' : [401,403].includes(code) ? 'invalid' : 'unavailable';
    },
    stats() { return { ok: status !== 'invalid', mode:'on_demand',
      status, http, checked_age_seconds:checked === null ? null : (now()-checked)/1000 }; },
  };
}

/** Read an existing receipt only. This never imports a conversion. */
export async function offlineUploadStatus({counter,token,uploadId,fetcher=fetch,onResponse=()=>{}}) {
  if (!/^\d+$/.test(String(counter)) || !/^\d+$/.test(String(uploadId)) || !token) throw new OfflineFailure('retry','Offline OAuth/receipt is not configured');
  let response;
  try { response=await fetcher(`https://api-metrika.yandex.net/management/v1/counter/${counter}/offline_conversions/uploading/${uploadId}`,
    {headers:{Authorization:`OAuth ${token}`},signal:AbortSignal.timeout(10000)}); }
  catch { onResponse(null); throw new OfflineFailure('retry','Receipt status unavailable'); }
  onResponse(response.status);
  if (!response.ok) throw new OfflineFailure('retry',`Offline API HTTP ${response.status}`);
  let data;
  try { data=await response.json(); } catch { throw new OfflineFailure('retry','Unreadable receipt status'); }
  if (String(data?.uploading?.id)!==String(uploadId) || !['PREPARED','UPLOADED','EXPORTED','MATCHED','PROCESSED','LINKAGE_FAILURE'].includes(data.uploading.status)) {
    throw new OfflineFailure('retry','Invalid receipt status');
  }
  return data.uploading.status;
}
/** Adopt a lost acknowledgement by stable comment; absence never authorizes a new POST. */
export async function findOfflineUpload({counter,token,comment,fetcher=fetch,onResponse=()=>{}}) {
  if (!/^\d+$/.test(String(counter)) || !token || !comment) throw new OfflineFailure('retry','Offline lookup is not configured');
  let response;
  try { response=await fetcher(`https://api-metrika.yandex.net/management/v1/counter/${counter}/offline_conversions/uploadings?limit=1000`,
    {headers:{Authorization:`OAuth ${token}`},signal:AbortSignal.timeout(10000)}); }
  catch { onResponse(null); throw new OfflineFailure('retry','Receipt lookup unavailable'); }
  onResponse(response.status);
  if (!response.ok) throw new OfflineFailure('retry',`Offline API HTTP ${response.status}`);
  const data=await response.json();
  if (!Array.isArray(data?.uploadings)) throw new OfflineFailure('retry','Invalid receipt listing');
  const matches=data.uploadings.filter(r=>r.comment===comment&&r.line_quantity===1&&r.id);
  return matches.length===1?{uploadId:String(matches[0].id)}:null;
}
