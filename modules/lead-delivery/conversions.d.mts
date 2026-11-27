export const VERSION: string;
export class OfflineFailure extends Error { kind: 'retry' | 'failed' | 'uncertain'; }
export function offlineCsv(event: {goal: string; occurredAt: number; clientId?: string; yclid?: string}): string;
export function uploadOffline(options: {counter: number | string; token: string; csv: string; comment?: string; fetcher?: typeof fetch}): Promise<{uploadId: string}>;
export function createOAuthProbe(options: {counter: string | number; token: () => string; fetcher?: typeof fetch; now?: () => number}): {
  check(): Promise<void>;
  stats(): {ok: boolean; status: string; http: number | null; checked_age_seconds: number | null};
};
