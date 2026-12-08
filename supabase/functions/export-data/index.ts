// « Exporter mes données » (EF-5.5, specs techniques 5.6) : lit sous RLS, avec le JWT de la
// session, les données du household et les envoie en JSON à l'adresse du compte, par Resend.
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { html, subject, text } from './email.ts';

const TABLES: readonly [table: string, key: string, order: string][] = [
  ['category', 'categories', 'position'],
  ['product', 'products', 'name_normalized'],
  ['stock_event', 'purchases', 'occurred_at'],
  ['recipe', 'recipes', 'name'],
  ['recipe_ingredient', 'recipe_ingredients', 'created_at'],
  ['list_line', 'list_lines', 'created_at'],
  ['list_recipe', 'list_recipes', 'created_at'],
];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/** Lignes lues par requête : l'API plafonne chaque réponse (`max_rows`, config.toml). */
const PAGE = 1000;

/**
 * Toutes les lignes d'une table, par tranches : une seule lecture s'arrêterait au plafond de
 * l'API sans le dire. L'identifiant départage l'ordre, pour qu'aucune ligne ne change de
 * tranche. Nul si une lecture échoue.
 */
async function readAll(
  client: SupabaseClient,
  table: string,
  order: string,
): Promise<Record<string, unknown>[] | null> {
  const rows: Record<string, unknown>[] = [];
  for (;;) {
    const { data, error } = await client
      .from(table)
      .select('*')
      .order(order)
      .order('id')
      .range(rows.length, rows.length + PAGE - 1);
    if (error !== null) return null;
    if (data.length === 0) return rows;
    rows.push(...data);
  }
}

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function env(name: string): string {
  const value = Deno.env.get(name);
  if (value === undefined || value === '') throw new Error(`${name} manquant`);
  return value;
}

function withoutHousehold(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map(({ household_id: _, ...row }) => row);
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'POST') return reply(405, { error: 'POST attendu' });

  const authorization = request.headers.get('Authorization');
  if (authorization === null) return reply(401, { error: 'Session attendue' });
  const client = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: authorization } },
  });
  const { data: user, error: userError } = await client.auth.getUser();
  if (userError !== null || user.user.email === undefined) {
    return reply(401, { error: 'Session invalide' });
  }

  const exported: Record<string, unknown> = { exported_at: new Date().toISOString() };
  for (const [table, key, order] of TABLES) {
    const rows = await readAll(client, table, order);
    if (rows === null) return reply(500, { error: `Lecture de ${table} impossible` });
    exported[key] = withoutHousehold(rows);
  }

  const day = new Date().toISOString().slice(0, 10);
  const sent = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env('RESEND_API_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `Commedab <${env('SMTP_SENDER_EMAIL')}>`,
      to: [user.user.email],
      subject,
      text,
      html,
      attachments: [
        {
          filename: `commedab-${day}.json`,
          content: encodeBase64(JSON.stringify(exported, null, 2)),
        },
      ],
    }),
  });
  if (!sent.ok) return reply(502, { error: 'Envoi de l’e-mail impossible' });
  return reply(202, { sent: true });
});
