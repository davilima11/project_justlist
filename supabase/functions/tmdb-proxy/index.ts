// JustList — TMDB proxy (Supabase Edge Function)
//
// Esconde a TMDB_API_KEY do bundle do navegador. O site chama esta função e
// ela repassa a requisição ao TMDB injetando a chave lida do secret.
//
// Rotas suportadas (todas via POST com corpo JSON):
//   { path: "search/tv",     query: { ... } }
//   { path: "search/movie",  query: { ... } }
//   { path: "tv/{id}",                       query: { append_to_response?: "videos" } }
//   { path: "movie/{id}",                    query: { append_to_response?: "videos" } }
//   { path: "tv/{id}/watch/providers",       query: { ... } }
//   { path: "movie/{id}/watch/providers",    query: { ... } }
//
// A função valida o `path`, mescla a query string recebida com defaults
// seguros (language=pt-BR, include_adult=false) e retorna o JSON cru do TMDB.
// Qualquer outro path retorna 400. Erros do TMDB são repassados com status 502.
//
// Deploy:
//   supabase functions deploy tmdb-proxy --project-ref <SEU_PROJECT_REF>
//   supabase secrets set TMDB_API_KEY=<sua_chave> --project-ref <SEU_PROJECT_REF>

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Paths permitidos, casados por inteiro. Um prefixo como "tv/" deixaria passar
// "tv/../account", que o parser de URL normaliza para outro endpoint.
const ALLOWED_PATH = /^(?:search\/(?:tv|movie)|(?:tv|movie)\/\d+(?:\/watch\/providers)?)$/;

function isPathAllowed(path: unknown): path is string {
  return typeof path === 'string' && ALLOWED_PATH.test(path.replace(/^\/+/, ''));
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

Deno.serve(async (req: Request) => {
  // Preflight CORS. Status 204 não pode ter corpo: `new Response('ok', { status: 204 })` lança erro.
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed. Use POST.' }, 405, { Allow: 'POST, OPTIONS' });
  }

  const apiKey = Deno.env.get('TMDB_API_KEY');
  if (!apiKey) {
    console.error('TMDB_API_KEY secret não configurado.');
    return jsonResponse({ error: 'Proxy misconfigured: missing TMDB_API_KEY.' }, 500);
  }

  let body: { path?: unknown; query?: Record<string, string> };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  const { path, query } = body;
  if (!isPathAllowed(path)) {
    return jsonResponse({ error: 'Path not allowed.' }, 400);
  }

  // Só repassa parâmetros conhecidos; chave, idioma e conteúdo adulto são sempre do proxy.
  const mergedQuery = new URLSearchParams();
  if (query && typeof query === 'object') {
    for (const name of ['query', 'page']) {
      const value = (query as Record<string, unknown>)[name];
      if (typeof value === 'string' || typeof value === 'number') mergedQuery.set(name, String(value));
    }
  }
  // Vídeos (trailers) só nos detalhes; sem isso o language=pt-BR filtraria para vídeos em português.
  if ((query as Record<string, unknown> | undefined)?.append_to_response === 'videos') {
    mergedQuery.set('append_to_response', 'videos');
    mergedQuery.set('include_video_language', 'pt,en,null');
  }
  mergedQuery.set('api_key', apiKey);
  mergedQuery.set('language', 'pt-BR');
  mergedQuery.set('include_adult', 'false');

  const tmdbUrl = `https://api.themoviedb.org/3/${path.replace(/^\/+/, '')}?${mergedQuery.toString()}`;

  // Cache curto no cliente (CDN/edge) para reduzir custo de quota TMDB.
  const fetchInit: RequestInit & { cf?: Record<string, unknown> } = {
    method: 'GET',
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'JustList-Proxy/1.0',
    },
  };

  try {
    const tmdbRes = await fetch(tmdbUrl, fetchInit);

    if (!tmdbRes.ok) {
      const text = await tmdbRes.text();
      console.error(`TMDB upstream error ${tmdbRes.status}: ${text}`);
      return jsonResponse(
        { error: 'TMDB upstream error', status: tmdbRes.status },
        502,
      );
    }

    const data = await tmdbRes.json();
    return jsonResponse(data, 200, {
      'Cache-Control': 'public, max-age=300', // 5 min
    });
  } catch (err) {
    console.error('Erro ao contatar TMDB:', err);
    return jsonResponse({ error: 'Failed to reach TMDB.' }, 502);
  }
});
