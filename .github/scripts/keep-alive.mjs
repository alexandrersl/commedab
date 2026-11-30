// Maintien en éveil d'un environnement gratuit (specs techniques 9.5) : une session du compte de
// veille, une lecture en base par l'API Supabase, puis une connexion de client à PowerSync.
// Supabase compte les requêtes en base, PowerSync les connexions de clients : une simple requête
// HTTP sans session ne suffit ni à l'un ni à l'autre.
//
// PowerSync relève le nombre de connexions ouvertes toutes les 5 minutes : une connexion fermée
// entre deux relevés n'est jamais comptée. Le flux reste donc ouvert 6 minutes.

const need = (name) => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`Variable ${name} absente`);
  return value;
};

const supabaseUrl = need('SUPABASE_URL').replace(/\/$/, '');
const anonKey = need('SUPABASE_ANON_KEY');
const powersyncUrl = need('POWERSYNC_URL').replace(/\/$/, '');
const email = need('KEEPALIVE_EMAIL');
const password = need('KEEPALIVE_PASSWORD');

const TIMEOUT_MS = 30_000;

async function request(label, url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`${label} : HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  }
  return response;
}

const session = await request('Session', `${supabaseUrl}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: anonKey, 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
const { access_token: token } = await session.json();
if (typeof token !== 'string') throw new Error('Session : pas de jeton dans la réponse');
console.log('Supabase : session ouverte');

await request('Lecture', `${supabaseUrl}/rest/v1/category?select=id&limit=1`, {
  headers: { apikey: anonKey, authorization: `Bearer ${token}` },
});
console.log('Supabase : lecture en base faite');

const HOLD_MS = 6 * 60_000;
const held = new Error('Synchro : durée atteinte');
const sync = new AbortController();
const connecting = setTimeout(() => sync.abort(new Error('Synchro : pas de réponse')), TIMEOUT_MS);
const stream = await fetch(`${powersyncUrl}/sync/stream`, {
  method: 'POST',
  headers: {
    authorization: `Token ${token}`,
    'content-type': 'application/json',
    accept: 'application/x-ndjson',
  },
  body: JSON.stringify({
    buckets: [],
    include_checksum: true,
    raw_data: true,
    client_id: 'keep-alive',
  }),
  signal: sync.signal,
});
clearTimeout(connecting);
if (!stream.ok) {
  throw new Error(`Synchro : HTTP ${stream.status} ${(await stream.text()).slice(0, 200)}`);
}
console.log('PowerSync : client connecté');

const opened = Date.now();
setTimeout(() => sync.abort(held), HOLD_MS);
const reader = stream.body.getReader();
try {
  for (;;) {
    const { done } = await reader.read();
    if (done) {
      throw new Error(
        `Synchro : flux fermé au bout de ${Math.round((Date.now() - opened) / 1000)} s`,
      );
    }
  }
} catch (error) {
  if (sync.signal.reason !== held) throw error;
}
console.log(`PowerSync : connexion tenue ${HOLD_MS / 60_000} minutes`);
