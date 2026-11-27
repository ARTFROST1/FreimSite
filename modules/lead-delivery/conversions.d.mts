export const VERSION: string;
export class OfflineFailure extends Error { kind: 'retry' | 'failed' | 'uncertain'; }
export function offlineCsv(event: {goal: string; occurredAt: number; clientId?: string; yclid?: string}): string;
export function uploadOffline(options: {counter: number | string; token: string; csv: string; comment?: string; fetcher?: typeof fetch; onResponse?: (code: number | null) => void}): Promise<{uploadId: string}>;
export function createOAuthObserver(options?: {now?: () => number}): {
  record(code: number | null): void;
  stats(): {ok: boolean; mode: string; status: string; http: number | null; checked_age_seconds: number | null};
};
