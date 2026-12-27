// Yellow Box Esportes — acesso PostgREST com service_role (nunca exposto ao navegador).
import { env } from './http.ts';

function endpoint(path: string): string {
  return `${env('SUPABASE_URL')}/rest/v1/${path}`;
}

function headers(extra: Record<string, string> = {}): HeadersInit {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

export async function selectRows<T>(table: string, query = ''): Promise<T[]> {
  const url = endpoint(query ? `${table}?${query}` : table);
  const res = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`PostgREST SELECT ${table}: ${res.status} ${await res.text()}`);
  return await res.json() as T[];
}

export async function selectOne<T>(table: string, query: string): Promise<T | null> {
  const rows = await selectRows<T>(table, query);
  return rows[0] ?? null;
}

export async function insertRow<T>(
  table: string,
  row: Record<string, unknown>,
  onConflict?: string,
  resolution: 'merge-duplicates' | 'ignore-duplicates' = 'merge-duplicates',
): Promise<T> {
  const res = await fetch(endpoint(table), {
    method: 'POST',
    headers: headers({
      Prefer: onConflict
        ? `resolution=${resolution},return=representation,on_conflict=${onConflict}`
        : 'return=representation',
    }),
    body: JSON.stringify(row),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`PostgREST INSERT ${table}: ${res.status} ${await res.text()}`);
  const rows = await res.json() as T[];
  return rows[0];
}

export async function updateRow<T>(table: string, query: string, patch: Record<string, unknown>): Promise<T | null> {
  const res = await fetch(endpoint(`${table}?${query}`), {
    method: 'PATCH',
    headers: headers({ Prefer: 'return=representation' }),
    body: JSON.stringify(patch),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`PostgREST UPDATE ${table}: ${res.status} ${await res.text()}`);
  const rows = await res.json() as T[];
  return rows[0] ?? null;
}
