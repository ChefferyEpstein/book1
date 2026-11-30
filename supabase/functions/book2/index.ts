// Book2 Edge Function entry. Authentication is the existing Book1 name + PIN (checked in SQL);
// the service-role key never leaves this function.
import {createHandler} from './handler.mjs';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ORIGINS = /^(https:\/\/chefferyepstein\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i;

async function rpc(fn: string, args: Record<string, unknown>) {
  const res = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error((data && (data.message || data.hint)) || `rpc ${fn} failed (${res.status})`);
  return data;
}

const handle = createHandler({ rpc, log: (...a: unknown[]) => console.error('[book2]', ...a) });

Deno.serve(async (req) => {
  const origin = req.headers.get('Origin') || '';
  const cors: Record<string, string> = {
    'Access-Control-Allow-Origin': ORIGINS.test(origin) ? origin : 'https://chefferyepstein.github.io',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return new Response(JSON.stringify({ error: 'POST only' }), { status: 405, headers: { ...cors, 'Content-Type': 'application/json' } });
  const raw = await req.text();
  if (raw.length > 8000) return new Response(JSON.stringify({ error: 'Request too large' }), { status: 413, headers: { ...cors, 'Content-Type': 'application/json' } });
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* handled below */ }
  const out = await handle(body);
  return new Response(JSON.stringify(out.json), { status: out.status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
});
