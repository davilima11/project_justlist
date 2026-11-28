import { createClient } from '@supabase/supabase-js';

import {
  createId,
  escapeHtml as escHtml,
  getContentType,
  getSeriesPlatforms,
  isRemovedPlatformName,
  mapAniListMedia,
  mapOriginCountry,
  mapTvmazeShow,
  normalizeImageUrl,
  normalizePlatformName,
  normalizeSeriesItem,
  normalizeSeriesName,
  parseYouTubeKey,
  pickTmdbTrailer,
  serializePlatforms,
} from './utils.js';
import {
  applyLanguage,
  getLanguage,
  isEnglishLanguage,
  setLanguage,
  t,
  translateContentType,
  translateValue,
} from './i18n.js';

// Ativa o CSS das fontes carregado como "print" no index.html (fora do caminho crítico).
document.getElementById('webFonts')?.setAttribute('media', 'all');

// ── STATE ──
let series = [];
const YEAR_MIN_DEFAULT = 1900;
const YEAR_MAX_DEFAULT = new Date().getFullYear();
const DATA_PAGE_SIZE = 500;
let filters = { contentType: [], type: [], genre: [], platform: [], year: { min: null, max: null } };
let searchQuery = '';
let currentView = 'grid';
let editingId = null;
let currentPosterData = null;
let isLoading = true;
let isSaving = false;
let isDeleting = false;
let isSendingAuthLink = false;
let isSigningInWithGoogle = false;
let lastRandomSeriesId = null;
let randomDrawTimers = [];
let activeModalReturnFocus = null;
let catalogSearchController = null;
let catalogDetailController = null;
let formSessionId = 0;
let currentUser = null;
let isAuthReady = false;
let isRemoteDataWritable = false;
let availableYearRange = { min: YEAR_MIN_DEFAULT, max: YEAR_MAX_DEFAULT };
let authDataRequestId = 0;
let pendingDeleteId = null;
let hasAnimatedGrid = false; // a cascata de entrada da grade roda só na primeira carga
let hasAnimatedEmpty = false; // idem para a arte do estado vazio

const STORAGE_KEY = 'justlist_series_v1';
const SNAPSHOT_KEY = 'justlist_series_snapshot_v1';
const FILTERS_COLLAPSED_KEY = 'justlist_filters_collapsed';
const mobileSidebarMedia = window.matchMedia('(max-width: 768px)');

// ── TMDB ──
// A chave da API nunca fica no bundle: as chamadas passam pela Edge Function
// tmdb-proxy do Supabase (ver supabase/functions/tmdb-proxy/README.md).
const TMDB_PROXY_URL =
  import.meta.env?.VITE_TMDB_PROXY_URL ||
  'https://vwrjxsietwsybvpxmdvg.supabase.co/functions/v1/tmdb-proxy';
const TMDB_IMG_THUMB = 'https://image.tmdb.org/t/p/w185';
const TMDB_IMG_POSTER = 'https://image.tmdb.org/t/p/w500';
const TMDB_CACHE_KEY = 'justlist_tmdb_cache_v1';

// O gateway do Supabase exige apikey + Authorization (verify_jwt); sem eles toda chamada volta 401.
async function tmdbProxy(path, query = {}, signal) {
  const { data } = await supabaseClient.auth.getSession();
  const token = data?.session?.access_token || SUPABASE_ANON_KEY;
  const response = await fetch(TMDB_PROXY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ path, query }),
    signal,
  });
  if (!response.ok) throw new Error(`TMDB proxy failed (${response.status})`);
  return response.json();
}

// Mapa de gêneros TMDB (TV) -> gêneros do JustList
const TMDB_GENRE_MAP = {
  // Gêneros compartilhados por filmes e séries
  28: ['Ação'],                          // Action
  12: ['Ação'],                          // Adventure
  16: ['Família'],                       // Animation
  35: ['Comédia'],
  80: ['Crime'],
  99: ['Outros'],                        // Documentary
  18: ['Drama'],
  10751: ['Família'],
  14: ['Fantasia'],
  36: ['Histórico'],
  27: ['Terror'],
  10402: ['Outros'],                     // Music
  9648: ['Detetive'],                    // Mystery
  10749: ['Romance'],
  878: ['Ficção científica'],
  53: ['Suspense'],
  10752: ['Militar'],                    // War
  37: ['Outros'],                        // Western

  // Gêneros específicos de TV
  10759: ['Ação'],                       // Action & Adventure
  10765: ['Fantasia', 'Ficção científica'],
  10766: ['Drama'],                      // Soap
  10768: ['Militar', 'Político'],        // War & Politics
};

let tmdbCache = {};
try { tmdbCache = JSON.parse(localStorage.getItem(TMDB_CACHE_KEY) || '{}'); } catch(e) { tmdbCache = {}; }
function saveTmdbCache() {
  try {
    localStorage.setItem(TMDB_CACHE_KEY, JSON.stringify(tmdbCache));
  } catch (error) {
    console.warn('Não foi possível salvar o cache local do TMDB:', error);
  }
}

// Bandeiras por país (badge de tipo)
const COUNTRY_FLAG = {
  'Coreia': '🇰🇷',
  'China': '🇨🇳',
  'EUA': '🇺🇸',
  'Espanha': '🇪🇸',
  'Turquia': '🇹🇷',
  'Japão': '🇯🇵',
  'Outros': '🌍'
};

// Retorna o ano lendo do registro ou do cache TMDB.
function getSeriesYear(s) {
  if (s && s.year) return String(s.year).slice(0, 4);
  if (s && s.first_air_date) return String(s.first_air_date).slice(0, 4);
  if (s && s.release_date) return String(s.release_date).slice(0, 4);
  const cached = s && s.id ? tmdbCache[s.id] : null;
  if (cached && cached.year) return String(cached.year).slice(0, 4);
  return '';
}

let pendingTmdb = null; // {year} para preservar o ano importado do TMDB
let tmdbSearchTimer = null;
let tmdbLastQuery = '';
let searchRenderTimer = null;

function mapTmdbGenres(genres) {
  if (!Array.isArray(genres)) return [];
  const mapped = new Set();
  genres.forEach(g => {
    const id = typeof g === 'object' ? g.id : g;
    const names = TMDB_GENRE_MAP[id];
    if (!names) return;
    (Array.isArray(names) ? names : [names]).forEach(name => mapped.add(name));
  });
  return Array.from(mapped);
}

// Normaliza os nomes usados pelo TMDB para os nomes exibidos no JustList.
// Serviços ainda não conhecidos são mantidos com o nome retornado pelo TMDB.
function mapTmdbProviderName(providerName) {
  const original = String(providerName || '').trim();
  const name = original.toLocaleLowerCase('pt-BR');
  if (!name) return '';
  if (isRemovedPlatformName(name)) return '';
  if (name.includes('universal+')) return 'Universal+';

  if (name.includes('netflix')) return 'Netflix';
  if (name.includes('amazon prime video') || name === 'prime video') return 'Prime Video';
  if (name.includes('disney plus') || name === 'disney+') return 'Disney+';
  if (name.includes('apple tv plus') || name === 'apple tv+') return 'Apple TV+';
  if (name.includes('rakuten viki') || name === 'viki') return 'Viki';
  if (name.includes('iqiyi')) return 'iQIYI';
  if (name.includes('wetv')) return 'WeTV';
  if (name === 'max' || name.includes('hbo max')) return 'Max';
  if (name.includes('globoplay')) return 'Globoplay';
  if (name.includes('paramount')) return 'Paramount+';
  if (name.includes('crunchyroll')) return 'Crunchyroll';
  if (name.includes('pluto tv')) return 'Pluto TV';
  if (name === 'mubi' || name.includes('mubi')) return 'MUBI';
  if (name.includes('claro')) return 'Claro tv+';
  if (name.includes('looke')) return 'Looke';

  return original;
}

function ensureGenreOption(genre) {
  const value = String(genre || '').trim();
  if (!value) return;

  const formContainer = document.getElementById('genreChips');
  if (formContainer && !Array.from(formContainer.querySelectorAll('.genre-chip')).some(chip => chip.dataset.value === value)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'genre-chip';
    chip.dataset.value = value;
    chip.setAttribute('aria-pressed', 'false');
    chip.textContent = value;
    formContainer.appendChild(chip);
  }

  const filterContainer = document.getElementById('filterGenre');
  if (filterContainer && !Array.from(filterContainer.querySelectorAll('.chip')).some(chip => chip.dataset.value === value)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.filter = 'genre';
    chip.dataset.value = value;
    chip.setAttribute('aria-pressed', 'false');
    chip.textContent = value;
    filterContainer.appendChild(chip);
  }
  sortFilterOptions();
}

function ensurePlatformOption(platform) {
  const value = normalizePlatformName(platform);
  if (!value) return;

  const formContainer = document.getElementById('platformChips');
  if (formContainer && !Array.from(formContainer.querySelectorAll('.platform-chip')).some(chip => chip.dataset.value === value)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'platform-chip';
    chip.dataset.mediaKind = 'both';
    chip.dataset.value = value;
    chip.setAttribute('aria-pressed', 'false');
    chip.textContent = value;
    formContainer.appendChild(chip);
  }

  const filterContainer = document.getElementById('filterPlatform');
  if (filterContainer && !Array.from(filterContainer.querySelectorAll('.chip')).some(chip => chip.dataset.value === value)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.filter = 'platform';
    chip.dataset.value = value;
    chip.setAttribute('aria-pressed', 'false');
    chip.textContent = value;
    filterContainer.appendChild(chip);
  }
  sortFilterOptions();
}

function sortFilterOptions() {
  const locale = getLanguage();
  ['filterContentType', 'filterType', 'filterGenre', 'filterPlatform', 'genreChips', 'platformChips'].forEach(id => {
    const container = document.getElementById(id);
    if (!container) return;
    const items = Array.from(container.children);
    items.sort((a, b) => {
      const aValue = a.dataset.value || a.textContent;
      const bValue = b.dataset.value || b.textContent;
      const aOther = String(aValue).toLocaleLowerCase('pt-BR') === 'outros';
      const bOther = String(bValue).toLocaleLowerCase('pt-BR') === 'outros';
      if (aOther !== bOther) return aOther ? 1 : -1;
      return translateValue(aValue, locale)
        .localeCompare(translateValue(bValue, locale), locale, { sensitivity: 'base' });
    });
    items.forEach(item => container.appendChild(item));
  });
}

function syncPlatformOptionsFromSavedItems() {
  series.forEach(item => {
    getSeriesPlatforms(item).forEach(ensurePlatformOption);
    const genres = Array.isArray(item.genres) ? item.genres : [];
    genres.forEach(ensureGenreOption);
  });
}

function setTmdbPlatformStatus(message = '', state = 'info') {
  const status = document.getElementById('tmdbPlatformStatus');
  if (!status) return;
  status.textContent = message;
  status.style.display = message ? 'block' : 'none';
  status.style.color = state === 'success'
    ? '#4ade80'
    : state === 'error'
      ? '#f87171'
      : 'var(--text-dim)';
}

async function fetchTmdbWatchPlatforms(tmdbId, contentType, signal) {
  const endpoint = contentType === 'movie' ? 'movie' : 'tv';
  const data = await tmdbProxy(`${endpoint}/${tmdbId}/watch/providers`, {}, signal);
  const brazil = data.results && data.results.BR;
  if (!brazil) return [];

  // Não inclui aluguel e compra: apenas assinatura, gratuito e com anúncios.
  const providers = [
    ...(brazil.flatrate || []),
    ...(brazil.free || []),
    ...(brazil.ads || [])
  ];

  return [...new Set(
    providers
      .map(provider => mapTmdbProviderName(provider.provider_name))
      .filter(Boolean)
  )];
}

function applyTmdbPlatforms(platforms) {
  if (!Array.isArray(platforms) || platforms.length === 0) return;
  platforms.forEach(ensurePlatformOption);
  document.querySelectorAll('.platform-chip').forEach(chip => {
    const selected = platforms.includes(chip.dataset.value);
    chip.classList.toggle('selected', selected);
    chip.setAttribute('aria-pressed', String(selected));
  });
}

function readLocalSeries(...keys) {
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      return parsed.map(normalizeSeriesItem).filter(Boolean);
    } catch (error) {
      console.warn(`Não foi possível ler ${key}:`, error);
    }
  }
  return [];
}

function writeLocalSeries(key, items) {
  localStorage.setItem(key, JSON.stringify(items));
}

function saveRemoteSnapshot(items) {
  if (!currentUser?.id) return;
  try {
    writeLocalSeries(`${SNAPSHOT_KEY}:${currentUser.id}`, items);
  } catch (error) {
    console.warn('Não foi possível salvar uma cópia offline da lista:', error);
  }
}

function getFormContentType() {
  const select = document.getElementById('inputContentType');
  const value = select && select.value;
  return ['movie', 'anime'].includes(value) ? value : 'series';
}

function updateContentTypeFormUI(contentType, editing = false) {
  const normalized = getContentType({ content_type: contentType });
  const isMovie = normalized === 'movie';
  const isAnime = normalized === 'anime';
  const select = document.getElementById('inputContentType');
  const originSelect = document.getElementById('inputType');
  if (select) select.value = normalized;

  if (isAnime && originSelect && !originSelect.value) originSelect.value = 'Japão';

  const typeLabel = translateContentType(normalized).toLowerCase();
  const english = isEnglishLanguage();
  document.getElementById('formModalTitle').textContent = `${editing ? (english ? 'Edit' : 'Editar') : (english ? 'Add' : 'Adicionar')} ${typeLabel}`;
  document.getElementById('inputNameLabel').textContent = isMovie
    ? (english ? 'Movie name' : 'Nome do filme')
    : (isAnime ? (english ? 'Anime name' : 'Nome do anime') : (english ? 'Series name' : 'Nome da série'));
  document.getElementById('inputName').placeholder = isMovie ? 'Ex: Parasite' : (isAnime ? 'Ex: Attack on Titan' : 'Ex: Alchemy of Souls');
  document.getElementById('inputSynopsis').placeholder = english ? `Write a brief description of the ${typeLabel}...` : `Escreva uma breve descrição do ${typeLabel}...`;
  document.getElementById('tmdbSearchLabelText').textContent = isMovie ? t('searchMovie') : (isAnime ? t('searchAnime') : t('searchSeries'));
  document.getElementById('tmdbSearchInput').placeholder = isMovie ? 'Ex: Parasita, Duna, Interestelar...' : (isAnime ? 'Ex: Naruto, One Piece, Jujutsu Kaisen...' : 'Ex: Goblin, Crash Landing on You...');

  const platformLabel = document.getElementById('platformFieldLabel');
  const platformMark = document.getElementById('platformRequiredMark');
  const platformHint = document.getElementById('platformFieldHint');
  if (platformLabel) platformLabel.textContent = t('platforms');
  if (platformMark) platformMark.style.display = '';
  if (platformHint) platformHint.textContent = isEnglishLanguage()
    ? 'Select one or more platforms. When importing from TMDB, availability in Brazil is marked automatically.'
    : 'Selecione uma ou mais plataformas. Ao importar do TMDB, a disponibilidade no Brasil será marcada automaticamente.';
  setTmdbPlatformStatus('');

  document.querySelectorAll('.platform-chip').forEach(chip => {
    const mediaKind = chip.dataset.mediaKind || 'screen';
    const visible = true;
    chip.style.display = visible ? '' : 'none';
    if (!visible) {
      chip.classList.remove('selected');
      chip.setAttribute('aria-pressed', 'false');
    }
  });
}
async function tmdbSearch(query) {
  const resultsBox = document.getElementById('tmdbResults');
  const spinner = document.getElementById('tmdbSearchSpinner');
  if (!query || query.trim().length < 2) {
    resultsBox.classList.remove('visible');
    return;
  }

  const contentType = getFormContentType();
  const endpoint = contentType === 'movie' ? 'movie' : 'tv';
  catalogSearchController?.abort();
  const controller = new AbortController();
  catalogSearchController = controller;
  tmdbLastQuery = `${contentType}:${query}`;
  const requestKey = tmdbLastQuery;
  fallbackResults = [];
  spinner.classList.add('visible');
  resultsBox.setAttribute('aria-busy', 'true');

  resultsBox.innerHTML = RESULT_SKELETON_ROW.repeat(3);
  resultsBox.classList.add('visible');

  try {
    const data = await tmdbProxy(`search/${endpoint}`, { query, page: 1 }, controller.signal);
    if (requestKey !== tmdbLastQuery) return;
    const results = data.results || [];
    // TMDB vazio: anime e série caem direto na busca de reserva; filme fica só no TMDB.
    if (results.length || !FALLBACK_SOURCES[contentType]) renderTmdbResults(results, false, contentType, query);
    else await runFallbackSearch(query, contentType, controller, requestKey, 'empty');
  } catch (e) {
    if (e.name === 'AbortError' || requestKey !== tmdbLastQuery) return;
    console.error(e);
    if (FALLBACK_SOURCES[contentType]) await runFallbackSearch(query, contentType, controller, requestKey, 'error');
    else renderTmdbResults(null, true, contentType);
  } finally {
    if (requestKey === tmdbLastQuery) {
      spinner.classList.remove('visible');
      resultsBox.setAttribute('aria-busy', 'false');
      if (catalogSearchController === controller) catalogSearchController = null;
    }
  }
}

const TMDB_ERROR_HTML = `<div class="tmdb-empty">Erro ao buscar no TMDB. Verifique sua conexão.</div>`;
const RESULT_SKELETON_ROW = `<div class="tmdb-skel-row">
    <div class="tmdb-skel-poster skeleton"></div>
    <div class="tmdb-skel-info">
      <div class="skel-line skeleton" style="width:70%"></div>
      <div class="skel-line skeleton" style="width:40%"></div>
    </div>
  </div>`;
const RESULT_POSTER_PLACEHOLDER = `<div class="tmdb-result-poster-placeholder">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
  </div>`;
const resultSourceBadge = label => `<span class="tmdb-result-source">${escHtml(label)}</span>`;

function renderTmdbResults(results, hasError, contentType = getFormContentType(), query = '') {
  const box = document.getElementById('tmdbResults');
  if (hasError) {
    box.innerHTML = TMDB_ERROR_HTML;
    box.classList.add('visible');
    return;
  }
  if (!results || !results.length) {
    box.innerHTML = `<div class="tmdb-empty">Nenhum resultado encontrado.</div>`;
    box.classList.add('visible');
    return;
  }

  const isMovie = contentType === 'movie';
  const isAnime = contentType === 'anime';
  const typeLabel = isMovie ? 'Filme' : (isAnime ? 'Anime' : 'Série');
  const placeholder = RESULT_POSTER_PLACEHOLDER;
  const fallback = FALLBACK_SOURCES[contentType];
  const fallbackButton = fallback && query
    ? `<button type="button" class="tmdb-fallback-button" data-fallback-search data-query="${escHtml(query)}" data-content-type="${escHtml(contentType)}">${escHtml(t('fallbackSearch', { source: fallback.label }))}</button>`
    : '';

  box.innerHTML = results.slice(0, 8).map(r => {
    const resultId = Number.parseInt(r.id, 10);
    if (!Number.isFinite(resultId)) return '';
    const name = isMovie ? (r.title || r.original_title || '') : (r.name || r.original_name || '');
    const originalName = isMovie ? r.original_title : r.original_name;
    const date = isMovie ? r.release_date : r.first_air_date;
    const year = date ? date.slice(0, 4) : '—';
    const country = Array.isArray(r.origin_country) && r.origin_country.length
      ? ` · ${r.origin_country.join(', ')}`
      : '';
    const original = originalName && originalName !== name ? ` · ${escHtml(originalName)}` : '';
    const posterUrl = normalizeImageUrl(r.poster_path ? `${TMDB_IMG_THUMB}${r.poster_path}` : '');
    const posterHtml = r.poster_path
      ? `<img class="tmdb-result-poster" src="${escHtml(posterUrl)}" alt="" loading="lazy" decoding="async" />`
      : placeholder;
    return `<button type="button" class="tmdb-result" data-tmdb-id="${resultId}" data-content-type="${escHtml(contentType)}">
      ${posterHtml}
      <div class="tmdb-result-info">
        <div class="tmdb-result-name">${escHtml(name)}</div>
        <div class="tmdb-result-meta">${escHtml(year)} · ${escHtml(typeLabel)}${escHtml(country)}${original}</div>
      </div>
      ${resultSourceBadge('TMDB')}
    </button>`;
  }).join('') + fallbackButton;
  box.classList.add('visible');
}

// ── BUSCA DE RESERVA (AniList para anime, TVmaze para série) ──
// Chamadas direto do navegador: as duas APIs são públicas, sem chave e com CORS liberado.
const ANILIST_URL = 'https://graphql.anilist.co';
const TVMAZE_URL = 'https://api.tvmaze.com';
// trailer { id site } já vem na busca para a futura coluna trailer_key; por enquanto não é salvo.
const ANILIST_SEARCH_QUERY = `query ($search: String) {
  Page(perPage: 8) {
    media(search: $search, type: ANIME, isAdult: false, sort: SEARCH_MATCH) {
      id
      title { romaji english native }
      description(asHtml: false)
      genres
      countryOfOrigin
      startDate { year }
      seasonYear
      coverImage { extraLarge large medium }
      trailer { id site }
    }
  }
}`;
// Retry-After não é exposto via CORS na maioria das respostas; o padrão segue o que cada API documenta.
const FALLBACK_SOURCES = {
  anime: { id: 'anilist', label: 'AniList', defaultRetryAfter: 60 },
  series: { id: 'tvmaze', label: 'TVmaze', defaultRetryAfter: 5 },
};
const fallbackCooldownUntil = {};
let fallbackResults = [];

function fallbackRateLimitError(seconds) {
  const error = new Error('Fallback rate limited');
  error.retryAfter = Math.max(1, Math.ceil(seconds));
  return error;
}

async function fetchFallbackResults(contentType, query, signal) {
  const source = FALLBACK_SOURCES[contentType];
  // Durante o cooldown de um 429 nenhuma requisição sai, para não estender o bloqueio.
  const waitMs = (fallbackCooldownUntil[source.id] || 0) - Date.now();
  if (waitMs > 0) throw fallbackRateLimitError(waitMs / 1000);

  const response = source.id === 'anilist'
    ? await fetch(ANILIST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: ANILIST_SEARCH_QUERY, variables: { search: query } }),
      signal,
    })
    : await fetch(`${TVMAZE_URL}/search/shows?q=${encodeURIComponent(query)}`, { signal });

  const data = await response.json().catch(() => null);
  const rateLimited = response.status === 429
    || (Array.isArray(data?.errors) && data.errors.some(error => error?.status === 429));
  if (rateLimited) {
    const retryAfter = Number.parseInt(response.headers.get('Retry-After'), 10) || source.defaultRetryAfter;
    fallbackCooldownUntil[source.id] = Date.now() + retryAfter * 1000;
    throw fallbackRateLimitError(retryAfter);
  }
  if (!response.ok || !data || data.errors?.length) throw new Error(`${source.label} failed (${response.status})`);

  return source.id === 'anilist'
    ? (data.data?.Page?.media || []).map(mapAniListMedia).filter(Boolean)
    : (Array.isArray(data) ? data : []).slice(0, 8).map(item => mapTvmazeShow(item?.show)).filter(Boolean);
}

function renderFallbackRows(results, contentType) {
  const typeLabel = contentType === 'anime' ? 'Anime' : 'Série';
  const label = FALLBACK_SOURCES[contentType].label;
  const offset = fallbackResults.length;
  fallbackResults = fallbackResults.concat(results);
  return results.map((r, index) => {
    const meta = [r.year || '—', typeLabel, r.origin, r.originalName].filter(Boolean).join(' · ');
    const posterHtml = r.thumb
      ? `<img class="tmdb-result-poster" src="${escHtml(r.thumb)}" alt="" loading="lazy" decoding="async" />`
      : RESULT_POSTER_PLACEHOLDER;
    return `<button type="button" class="tmdb-result" data-fallback-index="${offset + index}">
      ${posterHtml}
      <div class="tmdb-result-info">
        <div class="tmdb-result-name">${escHtml(r.name)}</div>
        <div class="tmdb-result-meta">${escHtml(meta)}</div>
      </div>
      ${resultSourceBadge(label)}
    </button>`;
  }).join('');
}

// tmdbState: 'results' (veio do botão), 'empty' ou 'error' (busca automática).
async function runFallbackSearch(query, contentType, controller, requestKey, tmdbState) {
  const box = document.getElementById('tmdbResults');
  const source = FALLBACK_SOURCES[contentType];
  let html;
  try {
    const results = await fetchFallbackResults(contentType, query, controller.signal);
    if (requestKey !== tmdbLastQuery) return;
    html = results.length
      ? renderFallbackRows(results, contentType)
      : `<div class="tmdb-empty">${escHtml(t(tmdbState === 'empty' ? 'fallbackNoneBoth' : 'fallbackNone', { source: source.label }))}</div>`;
  } catch (e) {
    if (e?.name === 'AbortError' || requestKey !== tmdbLastQuery) return;
    console.warn(`Não foi possível buscar no ${source.label}:`, e);
    const message = e.retryAfter
      ? t('fallbackRateLimited', { source: source.label, seconds: e.retryAfter })
      : t('fallbackError', { source: source.label });
    html = `<div class="tmdb-empty">${escHtml(message)}</div>`;
  }

  const slot = box.querySelector('[data-fallback-slot]');
  if (slot) slot.outerHTML = html;
  else box.innerHTML = (tmdbState === 'error' ? TMDB_ERROR_HTML : '') + html;
  box.classList.add('visible');
}

async function searchFallbackFromButton(button) {
  const { query, contentType } = button.dataset;
  const requestKey = tmdbLastQuery;
  if (!FALLBACK_SOURCES[contentType] || requestKey !== `${contentType}:${query}`) return;

  catalogSearchController?.abort();
  const controller = new AbortController();
  catalogSearchController = controller;
  const box = document.getElementById('tmdbResults');
  const spinner = document.getElementById('tmdbSearchSpinner');
  spinner.classList.add('visible');
  box.setAttribute('aria-busy', 'true');
  button.outerHTML = `<div data-fallback-slot>${RESULT_SKELETON_ROW}</div>`;

  try {
    const firstNew = fallbackResults.length;
    await runFallbackSearch(query, contentType, controller, requestKey, 'results');
    // O botão sumiu do DOM: o foco vai para o primeiro resultado novo, ou volta para a busca.
    if (requestKey === tmdbLastQuery) {
      (box.querySelector(`[data-fallback-index="${firstNew}"]`) || document.getElementById('tmdbSearchInput')).focus();
    }
  } finally {
    if (catalogSearchController === controller) {
      catalogSearchController = null;
      spinner.classList.remove('visible');
      box.setAttribute('aria-busy', 'false');
    }
  }
}

function applyImportedOrigin(origin) {
  if (!origin) return;
  const typeSelect = document.getElementById('inputType');
  typeSelect.value = Array.from(typeSelect.options).some(option => option.value === origin) ? origin : 'Outros';
}

function applyImportedGenres(genres) {
  document.querySelectorAll('.genre-chip').forEach(chip => {
    const selected = genres.includes(chip.dataset.value);
    chip.classList.toggle('selected', selected);
    chip.setAttribute('aria-pressed', String(selected));
  });
}

function applyImportedPoster(poster) {
  if (poster) {
    currentPosterData = poster;
    showPosterPreview(poster);
  } else {
    // Sem pôster na fonte: não herda o pôster do título anterior.
    currentPosterData = null;
    resetPosterUI();
  }
}

const youTubeWatchUrl = key => (key ? `https://www.youtube.com/watch?v=${key}` : '');

// Sem trailer na fonte o campo é limpo, para não herdar o trailer do título anterior.
function applyImportedTrailer(key) {
  document.getElementById('inputTrailer').value = youTubeWatchUrl(key);
}

// Os dados já vieram na busca, então escolher um resultado de reserva não faz nova requisição.
function applyFallbackResult(result) {
  if (!result) return;
  const contentType = result.source === 'anilist' ? 'anime' : 'series';
  const label = FALLBACK_SOURCES[contentType].label;
  // Um detalhe do TMDB ainda carregando não pode sobrescrever o que foi escolhido aqui.
  catalogDetailController?.abort();
  catalogDetailController = null;
  document.getElementById('tmdbSearchSpinner').classList.remove('visible');

  updateContentTypeFormUI(contentType, Boolean(editingId));
  document.getElementById('inputName').value = result.name;
  applyImportedOrigin(result.origin);
  document.getElementById('inputSynopsis').value = result.synopsis;
  applyImportedGenres(result.genres);
  applyImportedPoster(result.poster);
  applyImportedTrailer(result.trailer?.site === 'youtube' ? parseYouTubeKey(result.trailer.id) : '');
  pendingTmdb = { year: result.year };

  // As fontes de reserva não informam plataformas: a seleção atual fica como está.
  setTmdbPlatformStatus(t('fallbackPlatformsManual', { source: label }));
  const searchInput = document.getElementById('tmdbSearchInput');
  searchInput.value = '';
  document.getElementById('tmdbResults').classList.remove('visible');
  // O resultado clicado sumiu com a lista: sem isto o foco cai no body, fora do modal.
  searchInput.focus();
  showToast(t('fallbackImported', { source: label }), 'success');
}

function invalidateCatalogRequests() {
  clearTimeout(tmdbSearchTimer);
  tmdbSearchTimer = null;
  catalogSearchController?.abort();
  catalogDetailController?.abort();
  catalogSearchController = null;
  catalogDetailController = null;
  tmdbLastQuery = '';
  formSessionId += 1;

  const results = document.getElementById('tmdbResults');
  const spinner = document.getElementById('tmdbSearchSpinner');
  if (results) {
    results.classList.remove('visible');
    results.setAttribute('aria-busy', 'false');
  }
  spinner?.classList.remove('visible');
}

async function selectTmdbResult(tmdbId, contentType = getFormContentType()) {
  const box = document.getElementById('tmdbResults');
  const spinner = document.getElementById('tmdbSearchSpinner');
  const normalizedType = contentType === 'movie' ? 'movie' : (contentType === 'anime' ? 'anime' : 'series');
  const endpoint = normalizedType === 'movie' ? 'movie' : 'tv';
  // Uma busca de reserva ainda pendente não pode reaparecer e sobrescrever este título.
  catalogSearchController?.abort();
  catalogSearchController = null;
  tmdbLastQuery = '';
  box.setAttribute('aria-busy', 'false');
  catalogDetailController?.abort();
  const controller = new AbortController();
  catalogDetailController = controller;
  const requestSessionId = formSessionId;
  spinner.classList.add('visible');

  try {
    setTmdbPlatformStatus('Buscando plataformas disponíveis no Brasil…');

    const [detailsResult, providersResult] = await Promise.allSettled([
      tmdbProxy(`${endpoint}/${tmdbId}`, { append_to_response: 'videos' }, controller.signal),
      fetchTmdbWatchPlatforms(tmdbId, normalizedType, controller.signal)
    ]);

    if (controller.signal.aborted || requestSessionId !== formSessionId || !document.getElementById('formModal').classList.contains('open')) return;
    if (detailsResult.status !== 'fulfilled') throw detailsResult.reason;
    const d = detailsResult.value;

    updateContentTypeFormUI(normalizedType, Boolean(editingId));
    document.getElementById('inputName').value = normalizedType === 'movie' ? (d.title || '') : (d.name || '');

    // Filmes antigos do TMDB podem vir sem origin_country; aí vale o país de produção.
    const countryCodes = d.origin_country?.length
      ? d.origin_country
      : (d.production_countries || []).map(country => country.iso_3166_1);
    applyImportedOrigin(mapOriginCountry(countryCodes));

    document.getElementById('inputSynopsis').value = d.overview || '';
    applyImportedGenres(mapTmdbGenres(d.genres || []));
    applyImportedPoster(d.poster_path ? normalizeImageUrl(`${TMDB_IMG_POSTER}${d.poster_path}`) : '');
    applyImportedTrailer(pickTmdbTrailer(d.videos?.results));

    const date = normalizedType === 'movie' ? d.release_date : d.first_air_date;
    const importedYear = Number.parseInt((date || '').slice(0, 4), 10);
      pendingTmdb = {
        year: Number.isInteger(importedYear) ? importedYear : null
      };

    let importedPlatforms = [];
    if (providersResult.status === 'fulfilled') {
      importedPlatforms = providersResult.value;
      if (importedPlatforms.length > 0) {
        applyTmdbPlatforms(importedPlatforms);
        setTmdbPlatformStatus(
          `${importedPlatforms.length} ${importedPlatforms.length === 1 ? 'plataforma encontrada' : 'plataformas encontradas'} no Brasil: ${importedPlatforms.join(', ')}.`,
          'success'
        );
      } else {
        setTmdbPlatformStatus('O TMDB não informou plataformas por assinatura ou gratuitas para o Brasil. Você ainda pode selecionar manualmente.');
      }
    } else {
      console.warn('Não foi possível consultar as plataformas no TMDB:', providersResult.reason);
      setTmdbPlatformStatus('Não foi possível consultar as plataformas agora. Você ainda pode selecionar manualmente.', 'error');
    }

    document.getElementById('tmdbSearchInput').value = '';
    box.classList.remove('visible');
    showToast(
      importedPlatforms.length
        ? `Dados e plataformas importados do TMDB.`
        : `Dados do ${normalizedType === 'movie' ? 'filme' : (normalizedType === 'anime' ? 'anime' : 'série')} importados do TMDB.`,
      'success'
    );
  } catch (e) {
    if (e?.name === 'AbortError' || controller.signal.aborted || requestSessionId !== formSessionId) return;
    console.error(e);
    showToast('Erro ao importar do TMDB.', 'error');
  } finally {
    if (catalogDetailController === controller) {
      catalogDetailController = null;
      spinner.classList.remove('visible');
    }
  }
}


function searchExternalCatalog(query) {
  return tmdbSearch(query);
}

// ── SUPABASE ──
// Troque pelos dados do seu projeto Supabase:
// Project Settings > Data API > Project URL e anon/public key.
const SUPABASE_URL = 'https://vwrjxsietwsybvpxmdvg.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ3cmp4c2lldHdzeWJ2cHhtZHZnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIyNTc2NTUsImV4cCI6MjA5NzgzMzY1NX0.yi4l0ZK5oVH2DKHPVA-MY6zfYSxVhhDD29-kkDT1DkA';
const SUPABASE_TABLE = 'series';
const supabaseClient = (
  SUPABASE_URL.startsWith('https://') &&
  SUPABASE_ANON_KEY &&
  !SUPABASE_ANON_KEY.startsWith('COLE_AQUI')
) ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      detectSessionInUrl: true,
      persistSession: true,
    },
  }) : null;

function canManage() {
  return !supabaseClient || (Boolean(currentUser) && isRemoteDataWritable);
}

function syncAuthUi() {
  const authButton = document.getElementById('authButton');
  const authLabel = document.getElementById('authButtonLabel');
  const googleAuthButton = document.getElementById('googleAuthButton');
  const addButton = document.getElementById('addContentButton');
  const fab = document.getElementById('fab');
  const managementEnabled = canManage();

  addButton.hidden = !managementEnabled;
  fab.hidden = !managementEnabled;

  if (!supabaseClient) {
    authButton.hidden = true;
    if (googleAuthButton) googleAuthButton.hidden = true;
    return;
  }

  authButton.hidden = false;
  authButton.disabled = !isAuthReady;
  authButton.toggleAttribute('aria-busy', !isAuthReady);
  authLabel.textContent = currentUser ? t('signOut') : t('signIn');
  authButton.title = currentUser
    ? `${t('signOut')} ${currentUser.email || ''}`.trim()
    : t('signInOrCreate');
  authButton.setAttribute('aria-label', authButton.title);
  if (googleAuthButton) {
    googleAuthButton.disabled = !isAuthReady || isSigningInWithGoogle;
    googleAuthButton.toggleAttribute('aria-busy', isSigningInWithGoogle);
  }
}

function requireManagementAccess() {
  if (canManage()) return true;
  if (currentUser && !isRemoteDataWritable) {
    showToast('A sua lista ainda não terminou de sincronizar.', 'error');
    return false;
  }
  showToast('Entre ou crie uma conta para alterar a sua lista.', 'info');
  openModal('authModal');
  return false;
}

async function initializeAuth() {
  if (!supabaseClient) {
    isAuthReady = true;
    syncAuthUi();
    return;
  }

  const { data, error } = await supabaseClient.auth.getSession();
  if (error) console.error('Não foi possível restaurar a sessão:', error);
  currentUser = data?.session?.user || null;
  isAuthReady = true;
  syncAuthUi();

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    const previousUserId = currentUser?.id ?? null;
    currentUser = session?.user || null;
    isAuthReady = true;
    syncAuthUi();
    // INITIAL_SESSION, TOKEN_REFRESHED e o SIGNED_IN de revalidação ao focar a aba
    // mantêm o mesmo usuário: só recarrega a lista quando a conta muda.
    if ((currentUser?.id ?? null) === previousUserId) return;
    void refreshDataForCurrentUser();
  });
}

function getAuthErrorMessage(error) {
  const message = String(error?.message || error?.error_description || '').toLowerCase();

  if (message.includes('redirect') || message.includes('url')) {
    return 'O endereço do site não está autorizado no Supabase. Adicione a URL do GitHub Pages em Authentication → URL Configuration.';
  }
  if (message.includes('signups') || message.includes('sign up') || message.includes('signup')) {
    return 'O cadastro por e-mail está desativado no Supabase. Ative novos cadastros em Authentication → Providers → Email.';
  }
  if (message.includes('email provider') || message.includes('provider is disabled')) {
    return 'O provedor Email está desativado no Supabase. Ative-o em Authentication → Providers.';
  }
  if (message.includes('provider') && (message.includes('not enabled') || message.includes('unsupported'))) {
    return 'O login com Google ainda não está habilitado no Supabase. Ative Google em Authentication → Providers e confira o Client ID e o Client Secret.';
  }
  if (message.includes('rate limit') || message.includes('too many')) {
    return 'O limite de envio de e-mails do Supabase foi atingido. Aguarde alguns minutos e tente novamente.';
  }
  if (message.includes('smtp') || message.includes('error sending')) {
    return 'O Supabase não conseguiu enviar o e-mail. Verifique o provedor Email e a configuração SMTP do projeto.';
  }
  if (message.includes('fetch') || message.includes('network')) {
    return 'Não foi possível conectar ao Supabase. Verifique sua internet e tente novamente.';
  }
  return 'Não foi possível enviar o link. Verifique as configurações de Email e URL do Supabase.';
}

async function sendMagicLink() {
  if (!supabaseClient || isSendingAuthLink) return;
  const emailInput = document.getElementById('authEmail');
  const email = emailInput.value.trim();
  if (!emailInput.checkValidity()) {
    emailInput.reportValidity();
    return;
  }

  const submitButton = document.getElementById('authSubmitButton');
  const submitLabel = document.getElementById('authSubmitLabel');
  isSendingAuthLink = true;
  submitButton.disabled = true;
  submitButton.setAttribute('aria-busy', 'true');
  submitLabel.textContent = 'Enviando…';

  try {
    const redirectUrl = new URL('./', location.href).href;
    const { error } = await supabaseClient.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: redirectUrl,
        shouldCreateUser: true,
      },
    });
    if (error) throw error;
    document.getElementById('authForm').reset();
    closeModal('authModal');
    showToast('Link de acesso enviado. Verifique seu e-mail.', 'success');
  } catch (error) {
    console.error(error);
    showToast(getAuthErrorMessage(error), 'error');
  } finally {
    isSendingAuthLink = false;
    submitButton.disabled = false;
    submitButton.removeAttribute('aria-busy');
    submitLabel.textContent = 'Enviar link de acesso';
  }
}

async function signInWithGoogle() {
  if (!supabaseClient || !isAuthReady || isSigningInWithGoogle) return;

  const googleButton = document.getElementById('googleAuthButton');
  const googleLabel = document.getElementById('googleAuthLabel');
  const emailButton = document.getElementById('authSubmitButton');
  if (!googleButton || !googleLabel || !emailButton) return;

  isSigningInWithGoogle = true;
  googleButton.disabled = true;
  googleButton.setAttribute('aria-busy', 'true');
  emailButton.disabled = true;
  googleLabel.textContent = 'Abrindo o Google…';

  try {
    const redirectUrl = new URL('./', location.href).href;
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: redirectUrl },
    });
    if (error) throw error;
  } catch (error) {
    console.error(error);
    showToast(getAuthErrorMessage(error), 'error');
    isSigningInWithGoogle = false;
    googleButton.disabled = false;
    googleButton.removeAttribute('aria-busy');
    emailButton.disabled = false;
    googleLabel.textContent = 'Continuar com Google';
  }
}

async function toggleAuth() {
  if (!supabaseClient || !isAuthReady) return;
  if (!currentUser) {
    openModal('authModal');
    return;
  }

  const { error } = await supabaseClient.auth.signOut();
  if (error) {
    console.error(error);
    showToast('Não foi possível sair da conta.', 'error');
    return;
  }
  showToast('Sessão encerrada.', 'info');
}

// ── STORAGE ──
function getUserSnapshotKey(userId = currentUser?.id) {
  return userId ? `${SNAPSHOT_KEY}:${userId}` : null;
}

async function refreshDataForCurrentUser() {
  const requestId = ++authDataRequestId;
  isLoading = true;
  series = [];
  isRemoteDataWritable = false;
  syncAuthUi();
  render();

  try {
    if (await loadData(requestId)) syncPlatformOptionsFromSavedItems();
  } catch (error) {
    if (requestId === authDataRequestId) {
      console.error(error);
      showToast('Não foi possível carregar a sua lista.', 'error');
    }
  } finally {
    if (requestId === authDataRequestId) {
      isLoading = false;
      syncAuthUi();
      render();
    }
  }
}

// Carrega a lista inteira em páginas. Retorna false (sem tocar no estado) se,
// durante a espera, outra carga começou ou o usuário da sessão mudou.
async function loadData(requestId) {
  if (!supabaseClient) {
    series = readLocalSeries(STORAGE_KEY);
    updateAvailableYearRange(series);
    return true;
  }

  const userId = currentUser?.id;
  if (!userId) {
    series = [];
    updateAvailableYearRange(series);
    return true;
  }

  const isStale = () => requestId !== authDataRequestId || currentUser?.id !== userId;
  const items = [];
  // Avança pelo tamanho real da página para não pular linhas se o servidor limitar max-rows.
  for (let offset = 0; ;) {
    const { data, error } = await supabaseClient
      .from(SUPABASE_TABLE)
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + DATA_PAGE_SIZE - 1);

    if (isStale()) return false;

    if (error) {
      console.error(error);
      series = readLocalSeries(getUserSnapshotKey());
      updateAvailableYearRange(series);
      showToast(
        series.length
          ? 'Supabase indisponível. Exibindo a última cópia salva.'
          : 'Não foi possível carregar a lista do Supabase.',
        'error',
      );
      return true;
    }

    const page = data || [];
    if (page.length === 0) break;
    items.push(...page.map(normalizeSeriesItem).filter(Boolean));
    offset += page.length;
  }

  series = items;
  updateAvailableYearRange(series);
  isRemoteDataWritable = true;
  saveRemoteSnapshot(series);
  return true;
}

async function insertSeries(item) {
  if (!supabaseClient) {
    writeLocalSeries(STORAGE_KEY, [item, ...series]);
    return item;
  }

  const userId = currentUser?.id;
  if (!userId) throw new Error('É necessário estar autenticado para salvar.');

  const { data, error } = await supabaseClient
    .from(SUPABASE_TABLE)
    .insert({ ...item, user_id: userId })
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function updateSeries(id, item) {
  if (!supabaseClient) {
    const idx = series.findIndex(x => String(x.id) === String(id));
    if (idx !== -1) series[idx] = { ...series[idx], ...item };
    writeLocalSeries(STORAGE_KEY, series);
    return series.find(x => String(x.id) === String(id));
  }

  const userId = currentUser?.id;
  if (!userId) throw new Error('É necessário estar autenticado para atualizar.');

  const { data, error } = await supabaseClient
    .from(SUPABASE_TABLE)
    .update(item)
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function removeSeriesFromDb(id) {
  if (!supabaseClient) {
    series = series.filter(x => String(x.id) !== String(id));
    writeLocalSeries(STORAGE_KEY, series);
    return;
  }

  const userId = currentUser?.id;
  if (!userId) throw new Error('É necessário estar autenticado para excluir.');

  const { data, error } = await supabaseClient
    .from(SUPABASE_TABLE)
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id')
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error('A exclusão não foi autorizada ou o registro já não existe.');
}

// ── SIDEBAR ──
function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  const isOpen = sidebar.classList.toggle('open');
  overlay.classList.toggle('open', isOpen);
  overlay.setAttribute('aria-hidden', String(!isOpen));
  setMobileFilterButtonState(isOpen);
  syncPageInteractionState();
  if (isOpen) sidebar.focus();
}

// No celular o botão abre/fecha o drawer: rótulo e aria-expanded seguem o estado dele.
function setMobileFilterButtonState(isOpen) {
  const button = document.getElementById('filterToggleBtn');
  if (!button) return;
  button.setAttribute('aria-expanded', String(isOpen));
  button.dataset.i18nLabel = isOpen ? 'hideFilters' : 'showFilters';
  button.dataset.i18nTitle = isOpen ? 'hideFilters' : 'showFilters';
  applyLanguage();
}

function setFiltersCollapsed(collapsed, persist = true) {
  const appLayout = document.querySelector('.app-layout');
  if (!appLayout) return;
  appLayout.classList.toggle('filters-collapsed', collapsed);
  const expanded = !collapsed;
  const buttons = [
    document.getElementById('filterToggleBtn'),
    document.getElementById('sidebarCollapseButton'),
  ].filter(Boolean);
  buttons.forEach(button => {
    button.setAttribute('aria-expanded', String(expanded));
    button.dataset.i18nLabel = expanded ? 'hideFilters' : 'showFilters';
    button.dataset.i18nTitle = expanded ? 'hideFilters' : 'showFilters';
  });
  applyLanguage();
  if (persist) {
    try { localStorage.setItem(FILTERS_COLLAPSED_KEY, String(collapsed)); } catch (error) { console.warn(error); }
  }
}

function toggleFilters() {
  if (mobileSidebarMedia.matches) {
    toggleSidebar();
    return;
  }
  const collapsed = document.querySelector('.app-layout')?.classList.contains('filters-collapsed');
  setFiltersCollapsed(!collapsed);
}

function loadSavedFiltersState() {
  let collapsed = false;
  try { collapsed = localStorage.getItem(FILTERS_COLLAPSED_KEY) === 'true'; } catch (error) { console.warn(error); }
  if (!mobileSidebarMedia.matches) setFiltersCollapsed(collapsed, false);
  else setMobileFilterButtonState(false);
}

function closeSidebar() {
  const sidebar = document.getElementById('sidebar');
  const button = document.getElementById('filterToggleBtn');
  const shouldRestoreFocus = sidebar.contains(document.activeElement);
  sidebar.classList.remove('open');
  const overlay = document.getElementById('sidebarOverlay');
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  // closeSidebar também roda no desktop (ex.: ao abrir um modal): lá o botão segue o recolhimento.
  if (mobileSidebarMedia.matches) setMobileFilterButtonState(false);
  syncPageInteractionState();
  if (shouldRestoreFocus) button.focus({ preventScroll: true });
}

// ── RENDER ──
function renderSkeletons(count = 12) {
  const skel = `<div class="skeleton-card">
    <div class="skel-poster skeleton"></div>
    <div class="skel-body">
      <div class="skel-line skeleton w-80"></div>
      <div class="skel-line skeleton w-50"></div>
      <div class="skel-line skeleton w-30"></div>
    </div>
  </div>`;
  return Array(count).fill(skel).join('');
}

function getContentCounts(items = series) {
  return items.reduce((counts, item) => {
    const type = getContentType(item);
    counts[type] = (counts[type] || 0) + 1;
    return counts;
  }, { series: 0, movie: 0, anime: 0 });
}

function render() {
  const grid = document.getElementById('seriesGrid');
  const filtered = getFiltered();
  const counts = getContentCounts(series);

  const randomBtn = document.getElementById('randomSeriesBtn');
  if (randomBtn) {
    randomBtn.disabled = isLoading;
    randomBtn.title = isLoading
      ? (isEnglishLanguage() ? 'Wait for the list to load' : 'Aguarde o carregamento da lista')
      : filtered.length > 0
        ? t('sortHint', { count: filtered.length, label: filtered.length === 1 ? t('title') : t('titles') })
        : t('noTitlesAvailable');
  }

  if (isLoading || series.length === 0) {
    document.getElementById('navCount').textContent = '';
  } else {
    const labels = { series: t('series'), movie: t('movie'), anime: t('anime') };
    const parts = Object.keys(counts).filter(type => counts[type]).map(type => `${counts[type]} ${labels[type]}`);
    document.getElementById('navCount').textContent = parts.join(' · ');
  }
  renderHero(counts);

  const info = document.getElementById('resultsInfo');
  const hasFilters = searchQuery || filters.contentType.length || filters.type.length || filters.genre.length || filters.platform.length || isYearFilterActive();
  if (isLoading) {
    info.innerHTML = '<span style="opacity:.6">Carregando...</span>';
  } else if (hasFilters) {
    info.innerHTML = `${t('resultsShowing')} <strong>${filtered.length}</strong> ${isEnglishLanguage() ? 'of' : 'de'} <strong>${series.length}</strong> ${t('titles')}`;
  } else {
    info.innerHTML = series.length > 0
      ? `<strong>${series.length}</strong> ${t('titles')} ${series.length === 1 ? t('registered') : t('registeredPlural')}`
      : '';
  }

  renderMobileActiveFilters();
  grid.className = 'series-grid' + (currentView === 'list' ? ' list-view' : '');

  if (isLoading) {
    grid.innerHTML = renderSkeletons(12);
    return;
  }

  if (series.length === 0) {
    const emptyTitle = currentUser ? t('emptyList') : t('signInToSeeList');
    const emptyDescription = currentUser
      ? t('emptyListDescription')
      : t('signInDescription');
    const emptyActionLabel = currentUser ? t('firstTitle') : t('signInOrCreate');
    grid.toggleAttribute('data-enter', !hasAnimatedEmpty);
    hasAnimatedEmpty = true;
    grid.innerHTML = `
      <div class="empty-state empty-state-welcome" style="grid-column:1/-1">
        <div class="empty-art" aria-hidden="true"><span data-content-type="anime"></span><span data-content-type="movie"></span><span data-content-type="series"></span></div>
        <h2>${emptyTitle}</h2>
        <p>${emptyDescription}</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-action="open-content-chooser">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 5v14M5 12h14"/></svg>
            ${emptyActionLabel}
          </button>
        </div>
        ${currentUser ? `<div class="kbd-hint">${isEnglishLanguage() ? 'Tip: press' : 'Dica: pressione'} <span class="kbd">N</span> ${isEnglishLanguage() ? 'to add quickly' : 'para adicionar rápido'}</div>` : ''}
      </div>`;
    return;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M8 11h6M11 8v6"/></svg>
        <h2>${t('noResults')}</h2>
        <p>${t('noResultsDescription')}</p>
        <div class="empty-actions"><button class="btn btn-ghost" data-action="clear-all">${isEnglishLanguage() ? 'Clear filters and search' : 'Limpar filtros e pesquisa'}</button></div>
      </div>`;
    return;
  }

  grid.innerHTML = filtered.map((item, index) => renderCard(item, index)).join('');
  grid.toggleAttribute('data-enter', !hasAnimatedGrid);
  hasAnimatedGrid = true;
  requestAnimationFrame(applyBadgeOverflow);
}

// ── HERO: contagem por tipo + fundo ambiente tirado do pôster mais recente ──
function renderHero(counts) {
  const hero = document.getElementById('listHero');
  if (!hero) return;
  const stats = document.getElementById('heroStats');
  const labels = { series: t('series'), movie: t('movie'), anime: t('anime') };
  stats.innerHTML = isLoading || series.length === 0
    ? ''
    : Object.keys(counts)
      .filter(type => counts[type])
      .map(type => `<span class="hero-stat" data-content-type="${type}"><strong>${counts[type]}</strong> ${escHtml(labels[type].toLowerCase())}</span>`)
      .join('');

  const featured = series.find(item => normalizeImageUrl(item.poster));
  const posterUrl = featured ? normalizeImageUrl(featured.poster) : '';
  if (hero.dataset.poster !== posterUrl) {
    hero.dataset.poster = posterUrl;
    hero.style.setProperty('--hero-poster', posterUrl ? `url("${posterUrl.replace(/["\\]/g, encodeURIComponent)}")` : 'none');
  }
}

// ── TRANSIÇÃO CARD ↔ DETALHE (View Transitions) ──
// Só com ponteiro: ações de teclado não animam. Sem suporte ou com
// movimento reduzido, a atualização acontece direto.
let detailSourceCard = null;

function canMorphPoster(event) {
  return Boolean(document.startViewTransition)
    && event?.detail > 0
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function morphPoster({ fromCard, toCard, update }) {
  const root = document.documentElement;
  if (fromCard) fromCard.querySelector('.card-poster-wrap')?.style.setProperty('view-transition-name', 'jl-poster');
  root.classList.add('vt-modal');
  if (!fromCard) root.classList.add('vt-detail-named');
  const transition = document.startViewTransition(() => {
    fromCard?.querySelector('.card-poster-wrap')?.style.removeProperty('view-transition-name');
    root.classList.toggle('vt-detail-named', Boolean(fromCard));
    toCard?.querySelector('.card-poster-wrap')?.style.setProperty('view-transition-name', 'jl-poster');
    update();
  });
  transition.finished.finally(() => {
    toCard?.querySelector('.card-poster-wrap')?.style.removeProperty('view-transition-name');
    root.classList.remove('vt-modal', 'vt-detail-named');
  });
}

function openDetailFromCard(id, event) {
  const card = event.target.closest('.series-card');
  detailSourceCard = card;
  if (!card || !canMorphPoster(event)) { openDetail(id); return; }
  morphPoster({ fromCard: card, update: () => openDetail(id) });
}

function closeDetailToCard(event) {
  const card = detailSourceCard?.isConnected ? detailSourceCard : null;
  detailSourceCard = null;
  const modal = document.getElementById('detailModal');
  const showsCardDetail = modal.querySelector('.detail-poster-wrap') && !modal.querySelector('.random-result-badge');
  if (!card || !showsCardDetail || !canMorphPoster(event)) { closeModal('detailModal'); return; }
  morphPoster({ toCard: card, update: () => closeModal('detailModal') });
}

// ── BADGE OVERFLOW: mostra +N só quando não cabe ──
function applyBadgeOverflow() {
  document.querySelectorAll('.badge-overflow-row').forEach(row => {
    const counter = row.querySelector('.badge-overflow-counter');
    if (!counter) return;

    const badges = Array.from(row.querySelectorAll('.badge:not(.badge-overflow-counter)'));

    // Começa a medição com todos os badges visíveis.
    badges.forEach(badge => {
      badge.style.display = '';
    });
    counter.style.display = 'none';
    counter.style.visibility = '';
    counter.textContent = '';

    const rowWidth = row.clientWidth;
    if (rowWidth <= 0 || badges.length === 0) return;

    // Evita cortes de 1 ou 2 pixels causados por arredondamento do navegador.
    const safeRowWidth = Math.max(0, rowWidth - 2);
    const styles = getComputedStyle(row);
    const gap = Number.parseFloat(styles.columnGap || styles.gap) || 0;
    const badgeWidths = badges.map(badge => badge.getBoundingClientRect().width);
    const allBadgesWidth = badgeWidths.reduce((total, width) => total + width, 0)
      + gap * Math.max(0, badges.length - 1);

    // Todos cabem: não há necessidade do contador.
    if (allBadgesWidth <= safeRowWidth) return;

    // Testa o contador já com o texto real (+1, +2, +10...), pois sua
    // largura muda conforme a quantidade de itens escondidos.
    let visibleCount = 0;
    let hiddenCount = badges.length;

    counter.style.display = '';
    counter.style.visibility = 'hidden';

    for (let candidateVisible = badges.length - 1; candidateVisible >= 0; candidateVisible--) {
      const candidateHidden = badges.length - candidateVisible;
      counter.textContent = `+${candidateHidden}`;

      const counterWidth = counter.getBoundingClientRect().width;
      const visibleBadgesWidth = badgeWidths
        .slice(0, candidateVisible)
        .reduce((total, width) => total + width, 0);
      const itemCount = candidateVisible + 1; // badges visíveis + contador
      const totalWidth = visibleBadgesWidth
        + counterWidth
        + gap * Math.max(0, itemCount - 1);

      if (totalWidth <= safeRowWidth) {
        visibleCount = candidateVisible;
        hiddenCount = candidateHidden;
        break;
      }
    }

    badges.forEach((badge, index) => {
      badge.style.display = index < visibleCount ? '' : 'none';
    });

    counter.textContent = `+${hiddenCount}`;
    counter.style.visibility = '';
    counter.style.display = '';
  });
}

function renderCard(s, idx) {
  // Intervalos que encolhem (60, 48, 38ms…) e teto de ~300ms: uma onda, não uma fila.
  const delay = Math.round(300 * (1 - Math.pow(0.8, idx || 0)));
  const animStyle = `style="animation-delay:${delay}ms"`;
  const safeId = escHtml(String(s.id));
  const safeName = escHtml(s.name);
  const genres = Array.isArray(s.genres) ? s.genres : (s.genre ? [s.genre] : []);
  const posterUrl = normalizeImageUrl(s.poster);
  const posterHtml = posterUrl
    ? `<img class="card-poster" src="${escHtml(posterUrl)}" alt="${safeName}" loading="lazy" decoding="async" data-poster-fallback="card" />`
    : createCardPosterPlaceholder(s.name);

  const contentType = getContentType(s);
  const contentTypeLabel = translateContentType(getContentType(s));
  const contentTypeBadge = `<span class="badge badge-content-type" data-content-type="${escHtml(contentType)}">${escHtml(contentTypeLabel)}</span>`;
  const flag = COUNTRY_FLAG[s.type] || '';
  const year = getSeriesYear(s);
  const yearBadgeGrid = year ? `<span class="badge badge-year">${escHtml(year)}</span>` : '';
  const platforms = getSeriesPlatforms(s);

  const originBadge = s.type
    ? `<span class="badge badge-type" title="Origem: ${escHtml(translateValue(s.type))}">${flag ? `<span class="badge-flag" aria-hidden="true">${flag}</span>` : ''}${escHtml(translateValue(s.type))}</span>`
    : '';

  const platformBadges = platforms.map(platform =>
    `<span class="badge badge-platform" data-platform="${escHtml(platform)}" title="${escHtml(translateValue(platform))}">${escHtml(translateValue(platform))}</span>`
  ).join('');

  const genreBadges = genres.map(genre =>
    `<span class="badge badge-genre" title="${escHtml(translateValue(genre))}">${escHtml(translateValue(genre))}</span>`
  ).join('');

  const primaryMeta = originBadge || platformBadges
    ? `<div class="card-meta-row card-meta-row-primary badge-overflow-row">${originBadge}${platformBadges}<span class="badge badge-more badge-overflow-counter" style="display:none"></span></div>`
    : '';
  const genreMeta = genreBadges
    ? `<div class="card-meta-row card-meta-row-genres badge-overflow-row">${genreBadges}<span class="badge badge-more badge-overflow-counter" style="display:none"></span></div>`
    : '';

  const cardInfo = primaryMeta || genreMeta
    ? `<div class="card-meta-groups">${primaryMeta}${genreMeta}</div>`
    : '';

  const hoverOverlay = currentView === 'grid' ? `
    <div class="card-hover-overlay">
      ${s.synopsis ? `<div class="card-hover-synopsis">${escHtml(s.synopsis)}</div>` : ''}
      <span class="card-hover-cta">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
        Ver detalhes
      </span>
    </div>` : '';

  const posterBadges = `<div class="card-poster-badges">${contentTypeBadge}${yearBadgeGrid}</div>`;
  const posterBlock = `<div class="card-poster-wrap">${posterBadges}${posterHtml}${currentView === 'grid' ? hoverOverlay : ''}</div>`;
  const openButton = `<button type="button" class="card-open-button" data-action="open-series" data-series-id="${safeId}" aria-label="Ver detalhes de ${safeName}"></button>`;
  const manageCardActions = canManage();

  if (currentView === 'list') {
    return `<article class="series-card" ${animStyle} data-series-id="${safeId}">
      ${openButton}
      ${posterBlock}
      <div class="card-body">
        <div class="card-title">${safeName}</div>
        ${cardInfo}
      </div>
      ${manageCardActions ? `<div class="card-actions">
        <button type="button" class="card-action-btn card-action-edit" data-action="edit-series" data-series-id="${safeId}" aria-label="Editar ${safeName}" title="Editar">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        <button type="button" class="card-action-btn card-action-delete" data-action="delete-series" data-series-id="${safeId}" aria-label="Excluir ${safeName}" title="Excluir">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="m19 6-.867 12.142A2 2 0 0 1 16.138 20H7.862a2 2 0 0 1-1.995-1.858L5 6m5 0V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2"/></svg>
        </button>
      </div>` : ''}
    </article>`;
  }

  return `<article class="series-card" ${animStyle} data-series-id="${safeId}">
    ${openButton}
    ${posterBlock}
    ${manageCardActions ? `<div class="card-actions">
      <button type="button" class="card-action-btn card-action-edit" data-action="edit-series" data-series-id="${safeId}" aria-label="Editar ${safeName}" title="Editar">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
      </button>
      <button type="button" class="card-action-btn card-action-delete" data-action="delete-series" data-series-id="${safeId}" aria-label="Excluir ${safeName}" title="Excluir">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="m19 6-.867 12.142A2 2 0 0 1 16.138 20H7.862a2 2 0 0 1-1.995-1.858L5 6m5 0V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2"/></svg>
      </button>
    </div>` : ''}
    <div class="card-body">
      <div class="card-title">${safeName}</div>
      ${cardInfo}
    </div>
  </article>`;
}

// ── FILTER / SEARCH ──
function isYearFilterActive() {
  return filters.year.min !== null
    && filters.year.max !== null
    && (filters.year.min > availableYearRange.min || filters.year.max < availableYearRange.max);
}

function updateAvailableYearRange(items = series) {
  const years = items
    .map(item => Number.parseInt(getSeriesYear(item), 10))
    .filter(year => Number.isFinite(year) && year >= YEAR_MIN_DEFAULT && year <= YEAR_MAX_DEFAULT);
  const nextRange = {
    min: years.length ? Math.min(YEAR_MIN_DEFAULT, ...years) : YEAR_MIN_DEFAULT,
    max: years.length ? Math.max(YEAR_MAX_DEFAULT, ...years) : YEAR_MAX_DEFAULT,
  };
  const wasInactive = !isYearFilterActive();
  availableYearRange = nextRange;
  if (filters.year.min === null || wasInactive) filters.year.min = nextRange.min;
  if (filters.year.max === null || wasInactive) filters.year.max = nextRange.max;
  filters.year.min = Math.max(nextRange.min, Math.min(filters.year.min, nextRange.max));
  filters.year.max = Math.max(filters.year.min, Math.min(filters.year.max, nextRange.max));
  updateYearRangeUI();
}

function updateYearRangeUI() {
  const range = document.getElementById('yearRange');
  const minInput = document.getElementById('yearMin');
  const maxInput = document.getElementById('yearMax');
  const minOutput = document.getElementById('yearMinValue');
  const maxOutput = document.getElementById('yearMaxValue');
  const fill = document.getElementById('yearRangeFill');
  if (!range || !minInput || !maxInput) return;

  const { min, max } = availableYearRange;
  minInput.min = String(min);
  minInput.max = String(max);
  maxInput.min = String(min);
  maxInput.max = String(max);
  minInput.value = String(filters.year.min ?? min);
  maxInput.value = String(filters.year.max ?? max);
  if (minOutput) minOutput.textContent = minInput.value;
  if (maxOutput) maxOutput.textContent = maxInput.value;
  const span = Math.max(1, max - min);
  const start = ((Number(minInput.value) - min) / span) * 100;
  const end = ((Number(maxInput.value) - min) / span) * 100;
  if (fill) {
    fill.style.left = `${start}%`;
    fill.style.right = `${100 - end}%`;
  }
  range.dataset.min = String(min);
  range.dataset.max = String(max);
}

function handleYearRangeInput(event) {
  const input = event.target;
  const min = Number.parseInt(document.getElementById('yearMin').value, 10);
  const max = Number.parseInt(document.getElementById('yearMax').value, 10);
  if (input.id === 'yearMin' && min > max) document.getElementById('yearMax').value = String(min);
  if (input.id === 'yearMax' && max < min) document.getElementById('yearMin').value = String(max);
  filters.year.min = Number.parseInt(document.getElementById('yearMin').value, 10);
  filters.year.max = Number.parseInt(document.getElementById('yearMax').value, 10);
  updateYearRangeUI();
  updateFiltersClearBtn();
  render();
}

function getFiltered() {
  return series.filter(s => {
    const genres = Array.isArray(s.genres) ? s.genres : (s.genre ? [s.genre] : []);
    const platforms = getSeriesPlatforms(s);

    if (searchQuery) {
      const q = normalizeSeriesName(searchQuery);
      if (!normalizeSeriesName(s.name).includes(q)) return false;
    }
    if (filters.contentType.length && !filters.contentType.includes(getContentType(s))) return false;
    if (filters.type.length && !filters.type.includes(s.type)) return false;
    // Gêneros combinados usam a lógica "E": o item precisa conter todos os gêneros selecionados.
    if (filters.genre.length && !filters.genre.every(g => genres.includes(g))) return false;
    if (filters.platform.length && !filters.platform.some(platform => platforms.includes(platform))) return false;
    if (isYearFilterActive()) {
      const year = Number.parseInt(getSeriesYear(s), 10);
      if (!Number.isFinite(year) || year < filters.year.min || year > filters.year.max) return false;
    }
    return true;
  });
}

function toggleFilter(el) {
  const filterKey = el.dataset.filter;
  const value = el.dataset.value;
  const arr = filters[filterKey];

  const idx = arr.indexOf(value);
  if (idx === -1) arr.push(value);
  else arr.splice(idx, 1);
  const selected = arr.includes(value);
  el.classList.toggle('active', selected);
  el.setAttribute('aria-pressed', String(selected));
  updateFiltersClearBtn();
  render();
}

function renderMobileActiveFilters() {
  const container = document.getElementById('mobileActiveFilters');
  if (!container) return;

  const labels = { contentType: t('content'), type: t('origin'), genre: t('genre'), platform: t('platform'), year: t('yearFilter') };
  const active = [];
  ['contentType', 'type', 'genre', 'platform'].forEach(filterKey => {
    filters[filterKey].forEach(value => active.push({
      filterKey,
      value,
      displayValue: filterKey === 'contentType' ? translateContentType(value) : translateValue(value)
    }));
  });
  if (isYearFilterActive()) {
    active.push({
      filterKey: 'year',
      value: `${filters.year.min}-${filters.year.max}`,
      displayValue: `${filters.year.min}–${filters.year.max}`,
    });
  }

  container.classList.toggle('visible', active.length > 0);
  if (active.length === 0) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = active.map(({ filterKey, value, displayValue }) => `
    <button class="mobile-filter-chip" data-action="remove-mobile-filter" data-filter="${filterKey}" data-value="${escHtml(value)}" aria-label="${escHtml(t('selectedFilter', { filter: labels[filterKey], value: displayValue }))}">
      <span>${escHtml(labels[filterKey])}: ${escHtml(displayValue)}</span>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 6 6 18M6 6l12 12"/></svg>
    </button>`).join('') + `
    <button class="mobile-filters-clear" data-action="clear-filters">${t('clearAll')}</button>`;
}

function removeMobileFilter(button) {
  const filterKey = button.dataset.filter;
  const value = button.dataset.value;
  if (!filters[filterKey]) return;

  if (filterKey === 'year') {
    filters.year.min = availableYearRange.min;
    filters.year.max = availableYearRange.max;
    updateYearRangeUI();
    updateFiltersClearBtn();
    render();
    return;
  }

  filters[filterKey] = filters[filterKey].filter(item => item !== value);
  document.querySelectorAll(`.chip[data-filter="${filterKey}"]`).forEach(chip => {
    if (chip.dataset.value === value) {
      chip.classList.remove('active');
      chip.setAttribute('aria-pressed', 'false');
    }
  });
  updateFiltersClearBtn();
  render();
}

function clearFilters() {
  filters = {
    contentType: [],
    type: [],
    genre: [],
    platform: [],
    year: { min: availableYearRange.min, max: availableYearRange.max },
  };
  document.querySelectorAll('.chip.active').forEach(c => {
    c.classList.remove('active');
    c.setAttribute('aria-pressed', 'false');
  });
  updateYearRangeUI();
  updateFiltersClearBtn();
  render();
}

function clearSearch() {
  searchQuery = '';
  document.getElementById('searchInput').value = '';
  document.getElementById('searchClear').classList.remove('visible');
  render();
}

function clearAll() {
  clearFilters();
  clearSearch();
}

function updateFiltersClearBtn() {
  const total = filters.contentType.length + filters.type.length + filters.genre.length + filters.platform.length + (isYearFilterActive() ? 1 : 0);
  document.getElementById('filtersClear').classList.toggle('visible', total > 0);
  const badge = document.getElementById('filterCountBadge');
  badge.textContent = total;
  badge.classList.toggle('visible', total > 0);
}

// ── VIEW ──
function setView(v) {
  currentView = v;
  document.getElementById('viewGrid').classList.toggle('active', v === 'grid');
  document.getElementById('viewList').classList.toggle('active', v === 'list');
  document.getElementById('viewGrid').setAttribute('aria-pressed', String(v === 'grid'));
  document.getElementById('viewList').setAttribute('aria-pressed', String(v === 'list'));
  render();
}

// ── MODAL HELPERS ──
const MODAL_IDS = ['detailModal', 'formModal', 'confirmModal', 'contentTypeModal', 'authModal'];
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getOpenModal() {
  const overlay = MODAL_IDS.map(id => document.getElementById(id))
    .find(element => element?.classList.contains('open'));
  return overlay?.querySelector('[role="dialog"]') || null;
}

function syncPageInteractionState() {
  const hasOpenModal = Boolean(getOpenModal());
  const sidebar = document.getElementById('sidebar');
  const hasOpenSidebar = mobileSidebarMedia.matches && sidebar.classList.contains('open');
  const pageLocked = hasOpenModal || hasOpenSidebar;

  document.body.style.overflow = pageLocked ? 'hidden' : '';
  document.body.classList.toggle('modal-open', hasOpenModal);
  document.querySelector('.site-header').inert = pageLocked;
  document.querySelector('.app-layout').inert = hasOpenModal;
  document.getElementById('mainContent').inert = hasOpenSidebar;
  document.getElementById('fab').inert = pageLocked;
  sidebar.inert = hasOpenModal || (mobileSidebarMedia.matches && !hasOpenSidebar);

  if (mobileSidebarMedia.matches) {
    sidebar.setAttribute('aria-hidden', String(!hasOpenSidebar));
  } else {
    sidebar.removeAttribute('aria-hidden');
  }
}

function handleSidebarBreakpointChange() {
  if (!mobileSidebarMedia.matches) {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebarOverlay').classList.remove('open');
    document.getElementById('sidebarOverlay').setAttribute('aria-hidden', 'true');
    const collapsed = document.querySelector('.app-layout')?.classList.contains('filters-collapsed');
    setFiltersCollapsed(Boolean(collapsed), false);
  } else {
    setMobileFilterButtonState(false);
  }
  syncPageInteractionState();
}

if (mobileSidebarMedia.addEventListener) {
  mobileSidebarMedia.addEventListener('change', handleSidebarBreakpointChange);
} else {
  mobileSidebarMedia.addListener(handleSidebarBreakpointChange);
}

syncPageInteractionState();

function openModal(id) {
  const overlay = document.getElementById(id);
  if (!overlay) return;

  if (!getOpenModal() && document.activeElement instanceof HTMLElement) {
    activeModalReturnFocus = document.activeElement;
  }

  overlay.setAttribute('aria-hidden', 'false');
  overlay.classList.add('open');
  syncPageInteractionState();

  setTimeout(() => {
    const dialog = overlay.querySelector('[role="dialog"]');
    const target = dialog?.querySelector('[autofocus]')
      || dialog?.querySelector('input:not([type="hidden"]), button:not([disabled]), select, textarea');
    if (typeof target?.focus === 'function') target.focus({ preventScroll: true });
    else if (typeof dialog?.focus === 'function') {
      dialog.tabIndex = -1;
      dialog.focus({ preventScroll: true });
    }
  }, 50);
}

function closeModal(id) {
  const overlay = document.getElementById(id);
  if (!overlay) return;
  if (id === 'formModal' && isSaving) return;
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  if (id === 'formModal') invalidateCatalogRequests();
  if (id === 'detailModal') {
    clearRandomDrawTimers();
    stopTrailer();
  }
  if (id === 'confirmModal') pendingDeleteId = null;
  syncPageInteractionState();

  const remainingModal = getOpenModal();
  if (remainingModal) {
    const nextFocus = remainingModal.querySelector(FOCUSABLE_SELECTOR);
    if (typeof nextFocus?.focus === 'function') nextFocus.focus();
  } else if (activeModalReturnFocus?.isConnected) {
    activeModalReturnFocus.focus();
    activeModalReturnFocus = null;
  }
}

// ── ADD / EDIT MODAL ──
function openContentTypeChooser() {
  if (!requireManagementAccess()) return;
  closeSidebar();
  openModal('contentTypeModal');
}

function startAddContent(contentType) {
  if (!requireManagementAccess()) return;
  closeModal('contentTypeModal');
  openAddModal(contentType);
}

function openAddModal(contentType = 'series') {
  invalidateCatalogRequests();
  editingId = null;
  currentPosterData = null;
  pendingTmdb = null;
  document.getElementById('editId').value = '';
  document.getElementById('inputContentType').value = getContentType({ content_type: contentType });
  document.getElementById('inputName').value = '';
  document.getElementById('inputType').value = '';
  document.querySelectorAll('.platform-chip.selected').forEach(chip => {
    chip.classList.remove('selected');
    chip.setAttribute('aria-pressed', 'false');
  });
  document.getElementById('inputSynopsis').value = '';
  document.getElementById('inputTrailer').value = '';
  document.getElementById('inputPosterUrl').value = '';
  document.getElementById('tmdbSearchInput').value = '';
  document.getElementById('tmdbResults').classList.remove('visible');
  setTmdbPlatformStatus('');
  document.querySelectorAll('.genre-chip.selected').forEach(chip => {
    chip.classList.remove('selected');
    chip.setAttribute('aria-pressed', 'false');
  });
  resetPosterUI();
  updateContentTypeFormUI(contentType, false);
  openModal('formModal');
  setTimeout(() => document.getElementById('tmdbSearchInput').focus(), 100);
}

function openEditModal(id) {
  if (!requireManagementAccess()) return;
  const item = series.find(entry => String(entry.id) === String(id));
  if (!item) return;
  invalidateCatalogRequests();
  editingId = id;
  currentPosterData = item.poster || null;
  pendingTmdb = null;

  const contentType = getContentType(item);
  document.getElementById('editId').value = id;
  document.getElementById('inputContentType').value = contentType;
  document.getElementById('inputName').value = item.name;
  document.getElementById('inputType').value = item.type;

  const platforms = getSeriesPlatforms(item);
  document.querySelectorAll('.platform-chip').forEach(chip => {
    const selected = platforms.includes(chip.dataset.value);
    chip.classList.toggle('selected', selected);
    chip.setAttribute('aria-pressed', String(selected));
  });

  document.getElementById('inputSynopsis').value = item.synopsis || '';
  document.getElementById('inputTrailer').value = youTubeWatchUrl(parseYouTubeKey(item.trailer_key));
  document.getElementById('inputPosterUrl').value = '';
  document.getElementById('tmdbSearchInput').value = '';
  document.getElementById('tmdbResults').classList.remove('visible');
  setTmdbPlatformStatus('');

  const genres = Array.isArray(item.genres) ? item.genres : (item.genre ? [item.genre] : []);
  document.querySelectorAll('.genre-chip').forEach(chip => {
    const selected = genres.includes(chip.dataset.value);
    chip.classList.toggle('selected', selected);
    chip.setAttribute('aria-pressed', String(selected));
  });

  if (item.poster) showPosterPreview(item.poster);
  else resetPosterUI();

  updateContentTypeFormUI(contentType, true);
  closeModal('detailModal');
  openModal('formModal');
  setTimeout(() => document.getElementById('inputName').focus(), 100);
}

async function saveSeries() {
  if (isSaving) return;
  if (!requireManagementAccess()) return;
  const form = document.getElementById('seriesForm');
  if (!form.checkValidity()) {
    form.reportValidity();
    return;
  }

  const name = document.getElementById('inputName').value.trim();
  const contentType = getFormContentType();
  const type = document.getElementById('inputType').value;
  const synopsis = document.getElementById('inputSynopsis').value.trim();
  const genres = Array.from(document.querySelectorAll('.genre-chip.selected')).map(chip => chip.dataset.value);
  const platforms = Array.from(document.querySelectorAll('.platform-chip.selected')).map(chip => chip.dataset.value);
  const contentLabel = translateContentType(contentType).toLowerCase();
  const targetId = editingId;
  const pendingTmdbAtSave = pendingTmdb;

  if (!name) {
    showToast(`Informe o nome do ${contentLabel}.`, 'error');
    document.getElementById('inputName').focus();
    return;
  }

  const duplicate = series.find(item =>
    String(item.id) !== String(targetId) &&
    getContentType(item) === contentType &&
    normalizeSeriesName(item.name) === normalizeSeriesName(name)
  );
  if (duplicate) {
    const inputName = document.getElementById('inputName');
    const duplicateListLabel = `${translateContentType(contentType).toLowerCase()}s`;
    showToast(`“${duplicate.name}” já está na sua lista de ${duplicateListLabel}.`, 'error');
    inputName.focus();
    inputName.select();
    return;
  }

  if (!type) { showToast('Selecione a origem.', 'error'); return; }
  if (genres.length === 0) { showToast('Selecione pelo menos um gênero.', 'error'); return; }
  if (platforms.length === 0) { showToast('Selecione pelo menos uma plataforma.', 'error'); return; }

  const trailerInput = document.getElementById('inputTrailer');
  const trailerKey = parseYouTubeKey(trailerInput.value);
  if (trailerInput.value.trim() && !trailerKey) {
    showToast(t('trailerInvalid'), 'error');
    trailerInput.focus();
    return;
  }

  const existingItem = targetId
    ? series.find(item => String(item.id) === String(targetId))
    : null;
  const importedYear = Number.parseInt(pendingTmdbAtSave && pendingTmdbAtSave.year, 10);
  const savedYear = Number.parseInt(existingItem ? getSeriesYear(existingItem) : '', 10);
  const year = Number.isFinite(importedYear) && importedYear > 0
    ? importedYear
    : (Number.isFinite(savedYear) && savedYear > 0 ? savedYear : null);

  const payload = {
    name,
    content_type: contentType,
    type,
    genres,
    platform: serializePlatforms(platforms),
    synopsis,
    poster: normalizeImageUrl(currentPosterData) || null,
    year
  };
  // Só envia trailer_key quando há trailer ou quando é preciso apagar o que estava salvo:
  // assim quem não usa trailer continua salvando mesmo antes de supabase/trailer.sql ser aplicado.
  if (trailerKey || existingItem?.trailer_key) payload.trailer_key = trailerKey || null;

  const saveButton = document.getElementById('saveSeriesBtn');
  const saveLabel = document.getElementById('saveSeriesLabel');
  const formCloseButtons = Array.from(document.querySelectorAll('#formModal [data-action="close-modal"]'));
  isSaving = true;
  saveButton.disabled = true;
  saveButton.setAttribute('aria-busy', 'true');
  formCloseButtons.forEach(button => { button.disabled = true; });
  saveLabel.textContent = targetId ? 'Atualizando…' : 'Salvando…';

  try {
    if (targetId) {
      const updated = normalizeSeriesItem(await updateSeries(targetId, payload));
      const index = series.findIndex(item => String(item.id) === String(targetId));
      if (index !== -1 && updated) series[index] = updated;
      if (pendingTmdbAtSave) {
        tmdbCache[targetId] = pendingTmdbAtSave;
        saveTmdbCache();
      }
      showToast(`${translateContentType(contentType)} atualizado!`, 'success');
    } else {
      const created = normalizeSeriesItem(await insertSeries({ id: createId(), ...payload }));
      if (!created) throw new Error('O registro retornado é inválido.');
      series.unshift(created);
      if (pendingTmdbAtSave && created && created.id) {
        tmdbCache[created.id] = pendingTmdbAtSave;
        saveTmdbCache();
      }
      showToast(`${translateContentType(contentType)} adicionado!`, 'success');
    }

    pendingTmdb = null;
    isSaving = false;
    closeModal('formModal');
    if (supabaseClient) saveRemoteSnapshot(series);
    render();
  } catch (error) {
    console.error(error);
    const errorText = String(error && (error.message || error.details || ''));
    const missingContentType = errorText.includes('content_type');
    const missingYear = errorText.includes('year');
    const missingTrailer = errorText.includes('trailer_key');
    showToast(
      missingContentType
        ? 'Crie a coluna content_type no Supabase antes de salvar.'
        : missingTrailer
          ? t('trailerMissingColumn')
          : missingYear
          ? 'Crie a coluna year no Supabase antes de salvar o ano.'
          : 'Erro ao salvar no Supabase.',
      'error'
    );
  } finally {
    isSaving = false;
    saveButton.disabled = false;
    saveButton.removeAttribute('aria-busy');
    formCloseButtons.forEach(button => { button.disabled = false; });
    saveLabel.textContent = 'Salvar';
  }
}

// ── POSTER ──
async function handlePosterUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  if (!allowedTypes.has(file.type)) {
    showToast('Use uma imagem JPG, PNG ou WEBP.', 'error');
    e.target.value = '';
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('Imagem muito grande. Máx. 5MB.', 'error');
    e.target.value = '';
    return;
  }

  try {
    const bitmap = await createImageBitmap(file);
    const maxDimension = 1000;
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    const encoded = canvas.toDataURL('image/webp', 0.82);
    if (encoded.length > 1.5 * 1024 * 1024) {
      throw new Error('A imagem continua muito grande após a compactação.');
    }

    currentPosterData = encoded;
    showPosterPreview(encoded);
  } catch (error) {
    console.error(error);
    showToast('Não foi possível processar essa imagem.', 'error');
    e.target.value = '';
  }
}

function showPosterPreview(src) {
  const area = document.getElementById('posterUploadArea');
  const hint = document.getElementById('posterHint');
  const preview = document.getElementById('posterPreview');
  const removeBtn = document.getElementById('posterRemoveBtn');
  const safeSource = normalizeImageUrl(src);
  if (!safeSource) return;
  area.classList.add('has-image');
  hint.style.display = 'none';
  preview.src = safeSource;
  preview.style.display = 'block';
  removeBtn.style.display = 'flex';
}

function removePoster(e) {
  e.stopPropagation();
  currentPosterData = null;
  resetPosterUI();
  document.getElementById('posterInput').value = '';
}

function resetPosterUI() {
  const area = document.getElementById('posterUploadArea');
  const hint = document.getElementById('posterHint');
  const preview = document.getElementById('posterPreview');
  const removeBtn = document.getElementById('posterRemoveBtn');
  area.classList.remove('has-image');
  hint.style.display = '';
  preview.removeAttribute('src');
  preview.style.display = 'none';
  removeBtn.style.display = 'none';
}

// ── GENRE CHIPS (form) ──
function toggleGenreChip(el) {
  const selected = el.classList.toggle('selected');
  el.setAttribute('aria-pressed', String(selected));
}

function togglePlatformChip(el) {
  const selected = el.classList.toggle('selected');
  el.setAttribute('aria-pressed', String(selected));
}

// ── RANDOM SERIES DRAW ──
function clearRandomDrawTimers() {
  randomDrawTimers.forEach(timer => clearTimeout(timer));
  randomDrawTimers = [];
}

function chooseRandomSeries(candidates, avoidId = null) {
  const pool = candidates.length > 1 && avoidId
    ? candidates.filter(item => String(item.id) !== String(avoidId))
    : candidates;
  return pool[Math.floor(Math.random() * pool.length)];
}

function drawRandomSeries() {
  if (isLoading) {
    showToast('Aguarde a lista terminar de carregar.', 'info');
    return;
  }

  const candidates = getFiltered();
  if (!candidates.length) {
    const message = series.length
      ? 'Nenhum título corresponde à pesquisa ou aos filtros atuais.'
      : 'Adicione pelo menos um título antes de sortear.';
    showToast(message, 'error');
    return;
  }

  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  closeSidebar();
  clearRandomDrawTimers();

  document.getElementById('detailTitle').textContent = 'Sorteando...';
  document.getElementById('detailContent').innerHTML = `
    <div class="random-draw-body">
      <div class="random-draw-icon${prefersReducedMotion ? ' reduced-motion' : ''}">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="16" cy="8" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="8" cy="16" r="1" fill="currentColor"/><circle cx="16" cy="16" r="1" fill="currentColor"/></svg>
      </div>
      <div class="random-draw-label">Escolhendo o próximo título</div>
      <div class="random-draw-countdown" id="randomDrawCountdown" aria-live="assertive" aria-atomic="true">3</div>
      <div class="random-draw-name" id="randomDrawName" aria-live="polite">Preparando o sorteio...</div>
      <div class="random-draw-note">O sorteio considera a pesquisa e os filtros selecionados.</div>
    </div>`;
  document.getElementById('detailFooter').innerHTML = `
    <button class="btn btn-ghost" style="flex:1;justify-content:center" data-action="close-modal" data-modal-id="detailModal">Cancelar</button>`;
  document.querySelector('#detailModal .modal').scrollTop = 0;
  openModal('detailModal');

  const totalSteps = Math.min(20, Math.max(12, candidates.length * 2));
  const modal = document.getElementById('detailModal');

  function finishDraw() {
    const selected = chooseRandomSeries(candidates, lastRandomSeriesId);
    lastRandomSeriesId = selected.id;
    revealDrawResult(selected.id);
    showToast(`${translateContentType(getContentType(selected))} sorteado: ${selected.name}`, 'success');
  }

  function runStep(step) {
    const nameEl = document.getElementById('randomDrawName');
    if (!modal.classList.contains('open') || !nameEl) return;

    const preview = candidates[Math.floor(Math.random() * candidates.length)];
    nameEl.textContent = preview.name;

    if (step >= totalSteps) {
      const selected = chooseRandomSeries(candidates, lastRandomSeriesId);
      lastRandomSeriesId = selected.id;
      randomDrawTimers.push(setTimeout(() => {
        revealDrawResult(selected.id);
        showToast(`${translateContentType(getContentType(selected))} sorteado: ${selected.name}`, 'success');
      }, 260));
      return;
    }

    const delay = 55 + Math.round(step * 10);
    randomDrawTimers.push(setTimeout(() => runStep(step + 1), delay));
  }

  function runCountdown(secondsLeft) {
    const countdown = document.getElementById('randomDrawCountdown');
    if (!modal.classList.contains('open') || !countdown) return;
    countdown.textContent = String(secondsLeft);
    if (!prefersReducedMotion) {
      countdown.animate([
        { transform: 'scale(0.6)', opacity: 0, filter: 'blur(4px)' },
        { transform: 'scale(1)', opacity: 1, filter: 'blur(0)' },
      ], { duration: 320, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    }
    if (secondsLeft <= 0) {
      randomDrawTimers.push(setTimeout(() => {
        if (prefersReducedMotion) finishDraw();
        else runStep(0);
      }, 260));
      return;
    }
    randomDrawTimers.push(setTimeout(() => runCountdown(secondsLeft - 1), 650));
  }

  runCountdown(3);
}

// Revelação do sorteio: crossfade entre a contagem e o resultado, em vez de troca seca.
function revealDrawResult(id) {
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || reduceMotion) { openDetail(id, true); return; }
  const root = document.documentElement;
  root.classList.add('vt-modal', 'vt-reveal');
  document.startViewTransition(() => openDetail(id, true))
    .finished.finally(() => root.classList.remove('vt-modal', 'vt-reveal'));
}

// ── DETAIL MODAL ──
function openDetail(id, fromRandomDraw = false) {
  const s = series.find(x => String(x.id) === String(id));
  if (!s) return;
  const safeId = escHtml(String(s.id));
  const genres = Array.isArray(s.genres) ? s.genres : (s.genre ? [s.genre] : []);
  const platforms = getSeriesPlatforms(s);
  const detailYear = getSeriesYear(s);

  clearRandomDrawTimers();
  document.getElementById('detailTitle').textContent = fromRandomDraw ? `${translateContentType(getContentType(s))} sorteado!` : s.name;

  const detailContentType = getContentType(s);
  const detailContentTypeLabel = translateContentType(getContentType(s));
  const detailTypeOverlay = `<span class="detail-content-type-overlay" data-content-type="${escHtml(detailContentType)}">${escHtml(detailContentTypeLabel)}</span>`;
  const posterUrl = normalizeImageUrl(s.poster);
  const posterHtml = posterUrl
    ? `<div class="detail-poster-wrap">
        <img class="detail-poster" src="${escHtml(posterUrl)}" alt="${escHtml(s.name)}" decoding="async" data-poster-fallback="detail" />
        ${detailTypeOverlay}
        <div class="detail-poster-gradient"></div>
       </div>`
    : `<div class="detail-poster-wrap">
        ${createDetailPosterPlaceholder(s.name)}
        ${detailTypeOverlay}
        <div class="detail-poster-gradient"></div>
       </div>`;

  const genreBadges = genres.length
    ? genres.map(g => `<span class="detail-badge detail-badge-genre">${escHtml(translateValue(g))}</span>`).join('')
    : `<span class="detail-empty-value">${t('noGenre')}</span>`;

  const platformBadges = platforms.length
    ? platforms.map(platform => `<span class="detail-badge detail-badge-platform">${escHtml(translateValue(platform))}</span>`).join('')
    : `<span class="detail-empty-value">${t('noPlatform')}</span>`;

  const synopsisHtml = s.synopsis
    ? `<p class="detail-synopsis">${escHtml(s.synopsis).replace(/\n/g, '<br>')}</p>`
    : `<p class="detail-no-synopsis">${t('noSynopsis')}</p>`;

  const infoItems = [
    {
      label: t('type'),
      value: detailContentTypeLabel
    },
    detailYear ? {
      label: t('year'),
      value: detailYear
    } : null,
    s.type ? {
      label: t('origin'),
      value: translateValue(s.type)
    } : null,
  ].filter(Boolean);

  // O player só é criado no clique (play-trailer): abrir os detalhes não carrega o YouTube.
  const trailerKey = parseYouTubeKey(s.trailer_key);
  const trailerHtml = trailerKey ? `
      <section class="detail-section">
        <div class="detail-section-heading">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>
          ${t('trailer')}
        </div>
        <div class="detail-trailer">
          <button type="button" class="detail-trailer-thumb" data-action="play-trailer" data-trailer-key="${escHtml(trailerKey)}" data-trailer-title="${escHtml(t('trailerTitle', { name: s.name }))}" aria-label="${escHtml(t('playTrailer', { name: s.name }))}">
            <img src="https://i.ytimg.com/vi/${escHtml(trailerKey)}/hqdefault.jpg" alt="" loading="lazy" decoding="async" />
            <span class="detail-trailer-play" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>
            </span>
          </button>
        </div>
      </section>` : '';

  const infoGridHtml = infoItems.map(item => `
    <div class="detail-info-item">
      <span class="detail-info-label">${escHtml(item.label)}</span>
      <span class="detail-info-value">${escHtml(item.value)}</span>
    </div>
  `).join('');

  document.getElementById('detailContent').innerHTML = `
    ${posterHtml}
    <div class="detail-body">
      ${fromRandomDraw ? `<div class="random-result-badge">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l2.4 6.1L21 9l-5 4.3 1.5 6.5L12 16.4 6.5 19.8 8 13.3 3 9l6.6-.9L12 2z"/></svg>
        ${t('resultOfDraw')}
      </div>` : ''}

      <h3 class="detail-title">${escHtml(s.name)}</h3>

      <div class="detail-info-grid">
        ${infoGridHtml}
      </div>

      <div class="detail-section-pair">
        <section class="detail-section">
          <div class="detail-section-heading">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 15h4M7 11h10"/></svg>
            ${t('platforms')}
          </div>
          <div class="detail-chip-list">${platformBadges}</div>
        </section>

        <section class="detail-section">
          <div class="detail-section-heading">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41 11 3.83V3H4v7h.83l9.58 9.59a2 2 0 0 0 2.82 0l3.36-3.36a2 2 0 0 0 0-2.82Z"/><circle cx="7.5" cy="6.5" r=".5" fill="currentColor"/></svg>
            ${t('genres')}
          </div>
          <div class="detail-chip-list">${genreBadges}</div>
        </section>
      </div>

      <section class="detail-section">
        <div class="detail-section-heading">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16v16H4z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>
          ${t('synopsis')}
        </div>
        ${synopsisHtml}
      </section>
${trailerHtml}
    </div>`;

  const detailManagementFooter = canManage() ? `
      <button type="button" class="btn btn-ghost" style="flex:1;justify-content:center" data-action="edit-series" data-series-id="${safeId}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        Editar
      </button>
      <button type="button" class="btn btn-danger" style="flex:1;justify-content:center" data-action="delete-series" data-series-id="${safeId}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="m19 6-.867 12.142A2 2 0 0 1 16.138 20H7.862a2 2 0 0 1-1.995-1.858L5 6m5 0V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2"/></svg>
        Excluir
      </button>` : `
      <button type="button" class="btn btn-ghost" style="flex:1;justify-content:center" data-action="close-modal" data-modal-id="detailModal">Fechar</button>`;

  // O .modal é o contêiner que rola e é reaproveitado: cada título começa do topo.
  document.querySelector('#detailModal .modal').scrollTop = 0;

  document.getElementById('detailFooter').innerHTML = fromRandomDraw
    ? `
      <button class="btn btn-random" style="flex:1;justify-content:center" data-action="draw-random">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 7h-3a4 4 0 0 0-4 4v6"/><path d="m17 4 3 3-3 3"/><path d="M4 17h3a4 4 0 0 0 4-4V7"/><path d="m7 20-3-3 3-3"/></svg>
        Sortear novamente
      </button>
      <button class="btn btn-ghost" style="flex:1;justify-content:center" data-action="close-modal" data-modal-id="detailModal">Fechar</button>`
    : detailManagementFooter;

  openModal('detailModal');
}

// Troca a miniatura pelo player do youtube-nocookie (permitido em frame-src no CSP).
function playTrailer(button) {
  const key = parseYouTubeKey(button.dataset.trailerKey);
  if (!key) return;
  const iframe = document.createElement('iframe');
  iframe.className = 'detail-trailer-frame';
  iframe.src = `https://www.youtube-nocookie.com/embed/${key}?autoplay=1&rel=0`;
  iframe.title = button.dataset.trailerTitle || t('trailer');
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  const trailerBox = button.closest('.detail-trailer');
  button.replaceWith(iframe);

  // Botão próprio de tela cheia, além do controle do YouTube. No iPhone a Fullscreen API
  // não vale para iframes: lá o botão não aparece e fica o controle do próprio player.
  if (document.fullscreenEnabled && trailerBox) {
    const fullscreenButton = document.createElement('button');
    fullscreenButton.type = 'button';
    fullscreenButton.className = 'btn btn-ghost detail-trailer-fullscreen';
    fullscreenButton.dataset.action = 'trailer-fullscreen';
    fullscreenButton.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>${escHtml(t('trailerFullscreen'))}`;
    const heading = trailerBox.closest('.detail-section')?.querySelector('.detail-section-heading');
    if (heading) heading.append(fullscreenButton);
    else trailerBox.after(fullscreenButton);
  }
  iframe.focus();
}

function openTrailerFullscreen() {
  const frame = document.querySelector('#detailModal .detail-trailer-frame');
  frame?.requestFullscreen?.().catch(error => {
    console.warn('Não foi possível abrir o trailer em tela cheia:', error);
    showToast(t('trailerFullscreenError'), 'error');
  });
}

// Remove o player ao fechar os detalhes, para o som parar (e sai da tela cheia, se estiver nela).
function stopTrailer() {
  if (document.fullscreenElement?.classList.contains('detail-trailer-frame')) document.exitFullscreen?.().catch(() => {});
  document.querySelectorAll('#detailModal .detail-trailer-frame, #detailModal .detail-trailer-fullscreen')
    .forEach(element => element.remove());
}

// ── DELETE ──
function confirmDelete(id) {
  if (!requireManagementAccess()) return;
  const s = series.find(x => String(x.id) === String(id));
  if (!s) return;
  pendingDeleteId = id;
  document.getElementById('confirmTitle').textContent = `Excluir ${translateContentType(getContentType(s)).toLowerCase()}?`;
  document.getElementById('confirmText').textContent = `Tem certeza que deseja excluir "${s.name}"? Esta ação não pode ser desfeita.`;
  openModal('confirmModal');
}

async function deleteSeries(id) {
  if (isDeleting) return;
  if (!requireManagementAccess()) return;
  const item = series.find(entry => String(entry.id) === String(id));
  if (!item) {
    closeModal('confirmModal');
    return;
  }
  const deleteButton = document.getElementById('confirmDeleteBtn');
  isDeleting = true;
  deleteButton.disabled = true;
  deleteButton.setAttribute('aria-busy', 'true');
  deleteButton.textContent = 'Excluindo…';

  try {
    await removeSeriesFromDb(id);
    series = series.filter(entry => String(entry.id) !== String(id));
    if (tmdbCache[id]) { delete tmdbCache[id]; saveTmdbCache(); }
    closeModal('confirmModal');
    const deletedType = getContentType(item);
    showToast(
      deletedType === 'series' ? 'Série excluída.' : `${translateContentType(deletedType)} excluído.`,
      'info'
    );
    if (supabaseClient) saveRemoteSnapshot(series);
    render();
  } catch (error) {
    console.error(error);
    showToast('Erro ao excluir no Supabase.', 'error');
  } finally {
    isDeleting = false;
    deleteButton.disabled = false;
    deleteButton.removeAttribute('aria-busy');
    deleteButton.textContent = 'Excluir';
  }
}

// ── TOAST ──
function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const icons = {
    success: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>`,
    error: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>`,
    info: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#E50914" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>`
  };
  toast.innerHTML = `${icons[type] || icons.info}<span>${escHtml(msg)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.animation = 'toastOut 0.25s ease forwards';
    setTimeout(() => toast.remove(), 250);
  }, 3000);
}

// ── UI HELPERS ──
function posterFallbackIcon(size = 28) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>`;
}

function createCardPosterPlaceholder(name) {
  return `<div class="card-poster-placeholder">
    ${posterFallbackIcon(28)}
    <span class="poster-fallback-title">${escHtml(name || 'Sem pôster')}</span>
  </div>`;
}

function createDetailPosterPlaceholder(name) {
  return `<div class="detail-poster-placeholder">
    ${posterFallbackIcon(40)}
    <span class="poster-fallback-title">${escHtml(name || 'Sem pôster')}</span>
  </div>`;
}

function replaceBrokenCardPoster(img) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = createCardPosterPlaceholder(img.alt || 'Sem pôster');
  const placeholder = wrapper.firstElementChild;
  if (placeholder) img.replaceWith(placeholder);
}

function replaceBrokenDetailPoster(img) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = createDetailPosterPlaceholder(img.alt || 'Sem pôster');
  const placeholder = wrapper.firstElementChild;
  if (placeholder) img.replaceWith(placeholder);
}

// ── INTERACTIONS ──
document.addEventListener('click', event => {
  if (!(event.target instanceof Element)) return;

  const overlay = event.target.closest('.modal-overlay');
  if (overlay && event.target === overlay) {
    closeModal(overlay.id);
    return;
  }

  const languageOption = event.target.closest('[data-language-option]');
  if (languageOption) {
    const selector = document.getElementById('languageSelect');
    if (selector) {
      selector.value = languageOption.dataset.languageOption;
      selector.dispatchEvent(new Event('change', { bubbles: true }));
    }
    closeLanguageMenu();
    return;
  }

  if (event.target.closest('#languageTrigger')) {
    toggleLanguageMenu();
    return;
  }

  if (!event.target.closest('.language-picker')) closeLanguageMenu();

  const actionTarget = event.target.closest('[data-action]');
  if (actionTarget) {
    const { action } = actionTarget.dataset;
    if (action === 'clear-search') clearSearch();
    else if (action === 'toggle-theme') toggleTheme();
    else if (action === 'close-sidebar') closeSidebar();
    else if (action === 'clear-filters') clearFilters();
    else if (action === 'clear-all') clearAll();
    else if (action === 'toggle-sidebar' || action === 'toggle-filters') toggleFilters();
    else if (action === 'draw-random') drawRandomSeries();
    else if (action === 'toggle-auth') toggleAuth();
    else if (action === 'sign-in-google') signInWithGoogle();
    else if (action === 'open-content-chooser') openContentTypeChooser();
    else if (action === 'close-modal' && actionTarget.dataset.modalId === 'detailModal') closeDetailToCard(event);
    else if (action === 'close-modal') closeModal(actionTarget.dataset.modalId);
    else if (action === 'play-trailer') playTrailer(actionTarget);
    else if (action === 'trailer-fullscreen') openTrailerFullscreen();
    else if (action === 'load-poster-url') loadPosterFromUrl();
    else if (action === 'remove-poster') removePoster(event);
    else if (action === 'remove-mobile-filter') removeMobileFilter(actionTarget);
    else if (action === 'open-series') openDetailFromCard(actionTarget.dataset.seriesId, event);
    else if (action === 'edit-series') openEditModal(actionTarget.dataset.seriesId);
    else if (action === 'confirm-delete' && pendingDeleteId !== null) deleteSeries(pendingDeleteId);
    else if (action === 'delete-series') {
      const id = actionTarget.dataset.seriesId;
      if (actionTarget.closest('#detailModal')) closeModal('detailModal');
      confirmDelete(id);
    }
    return;
  }

  const addTypeTarget = event.target.closest('[data-add-content-type]');
  if (addTypeTarget) {
    startAddContent(addTypeTarget.dataset.addContentType);
    return;
  }

  const viewTarget = event.target.closest('[data-view]');
  if (viewTarget) {
    setView(viewTarget.dataset.view);
    return;
  }

  const filterChip = event.target.closest('.chip[data-filter]');
  if (filterChip) {
    toggleFilter(filterChip);
    return;
  }

  const genreChip = event.target.closest('.genre-chip');
  if (genreChip) {
    toggleGenreChip(genreChip);
    return;
  }

  const platformChip = event.target.closest('.platform-chip');
  if (platformChip) {
    togglePlatformChip(platformChip);
    return;
  }

  const fallbackSearchButton = event.target.closest('[data-fallback-search]');
  if (fallbackSearchButton) {
    searchFallbackFromButton(fallbackSearchButton);
    return;
  }

  const fallbackResult = event.target.closest('[data-fallback-index]');
  if (fallbackResult) {
    applyFallbackResult(fallbackResults[Number.parseInt(fallbackResult.dataset.fallbackIndex, 10)]);
    return;
  }

  const tmdbResult = event.target.closest('[data-tmdb-id]');
  if (tmdbResult) {
    selectTmdbResult(Number.parseInt(tmdbResult.dataset.tmdbId, 10), tmdbResult.dataset.contentType);
    return;
  }

});

document.getElementById('seriesForm').addEventListener('submit', event => {
  event.preventDefault();
  saveSeries();
});

document.getElementById('authForm').addEventListener('submit', event => {
  event.preventDefault();
  sendMagicLink();
});

document.getElementById('posterInput').addEventListener('change', handlePosterUpload);

document.addEventListener('load', event => {
  if (event.target instanceof HTMLImageElement && event.target.classList.contains('card-poster')) {
    event.target.classList.add('loaded');
  }
}, true);

document.addEventListener('error', event => {
  if (!(event.target instanceof HTMLImageElement)) return;
  if (event.target.dataset.posterFallback === 'card') replaceBrokenCardPoster(event.target);
  if (event.target.dataset.posterFallback === 'detail') replaceBrokenDetailPoster(event.target);
}, true);

// ── KEYBOARD ──
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (closeLanguageMenu()) return;
    const openOverlay = document.querySelector('.modal-overlay.open');
    if (openOverlay) closeModal(openOverlay.id);
    else closeSidebar();
    return;
  }

  const openDialog = getOpenModal();
  if (openDialog && e.key === 'Tab') {
    const focusable = Array.from(openDialog.querySelectorAll(FOCUSABLE_SELECTOR))
      .filter(element => element instanceof HTMLElement && element.offsetParent !== null);
    if (!focusable.length) {
      e.preventDefault();
      openDialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
    return;
  }

  // Ignorar atalhos quando algum campo de texto está focado
  const tag = (e.target && e.target.tagName) || '';
  const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
  if (isEditable) return;

  // Ignorar combos com modificadores
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  // Não atrapalhar se algum modal estiver aberto
  if (openDialog) return;

  if (e.key === '/') {
    e.preventDefault();
    const inp = document.getElementById('searchInput');
    inp.focus();
    inp.select();
  } else if (e.key === 'n' || e.key === 'N') {
    e.preventDefault();
    openContentTypeChooser();
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    drawRandomSeries();
  }
});

// ── CONTENT TYPE INPUT ──
document.getElementById('inputContentType').addEventListener('change', event => {
  document.getElementById('inputType').value = '';
  invalidateCatalogRequests();
  pendingTmdb = null;
  document.getElementById('tmdbSearchInput').value = '';
  const results = document.getElementById('tmdbResults');
  results.classList.remove('visible');
  results.setAttribute('aria-busy', 'false');
  document.getElementById('tmdbSearchSpinner').classList.remove('visible');
  updateContentTypeFormUI(event.target.value, Boolean(editingId));
});

// ── TMDB SEARCH INPUT ──
document.getElementById('tmdbSearchInput').addEventListener('input', e => {
  const val = e.target.value.trim();
  clearTimeout(tmdbSearchTimer);
  if (!val || val.length < 2) {
    invalidateCatalogRequests();
    const results = document.getElementById('tmdbResults');
    results.classList.remove('visible');
    results.setAttribute('aria-busy', 'false');
    document.getElementById('tmdbSearchSpinner').classList.remove('visible');
    return;
  }
  tmdbSearchTimer = setTimeout(() => searchExternalCatalog(val), 350);
});

// ── SEARCH INPUT ──
document.getElementById('searchInput').addEventListener('input', e => {
  searchQuery = e.target.value.trim();
  document.getElementById('searchClear').classList.toggle('visible', searchQuery.length > 0);
  clearTimeout(searchRenderTimer);
  searchRenderTimer = setTimeout(render, 120);
});

document.getElementById('languageSelect').addEventListener('change', event => {
  closeLanguageMenu();
  setLanguage(event.target.value);
  sortFilterOptions();
  applyLanguage();
  syncAuthUi();
  updateContentTypeFormUI(getFormContentType(), Boolean(editingId));
  updateFiltersClearBtn();
  render();
});

document.getElementById('yearMin').addEventListener('input', handleYearRangeInput);
document.getElementById('yearMax').addEventListener('input', handleYearRangeInput);

// ── THEME TOGGLE ──
function toggleTheme() {
  const html = document.documentElement;
  const isLight = html.getAttribute('data-theme') === 'light';
  if (isLight) {
    html.removeAttribute('data-theme');
    try { localStorage.setItem('justlist_theme', 'dark'); } catch (error) { console.warn(error); }
  } else {
    html.setAttribute('data-theme', 'light');
    try { localStorage.setItem('justlist_theme', 'light'); } catch (error) { console.warn(error); }
  }
  updateThemeIcon();
}

function updateThemeIcon() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  document.getElementById('themeIconDark').style.display = isLight ? 'none' : 'block';
  document.getElementById('themeIconLight').style.display = isLight ? 'block' : 'none';
  const toggle = document.getElementById('themeToggle');
  const nextThemeLabel = isLight ? 'Ativar tema escuro' : 'Ativar tema claro';
  toggle.setAttribute('aria-label', nextThemeLabel);
  toggle.title = nextThemeLabel;
  document.querySelector('meta[name="theme-color"]').content = isLight ? '#f6f4f1' : '#0a0a0b';
}

function closeLanguageMenu() {
  const trigger = document.getElementById('languageTrigger');
  const menu = document.getElementById('languageMenu');
  if (!trigger || !menu || menu.hidden) return false;
  menu.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  return true;
}

function toggleLanguageMenu() {
  const trigger = document.getElementById('languageTrigger');
  const menu = document.getElementById('languageMenu');
  if (!trigger || !menu) return;
  const isOpen = !menu.hidden;
  menu.hidden = isOpen;
  trigger.setAttribute('aria-expanded', String(!isOpen));
}

function loadSavedTheme() {
  let saved = null;
  try { saved = localStorage.getItem('justlist_theme'); } catch (error) { console.warn(error); }
  let theme = saved;
  if (!theme) {
    // Auto: segue preferência do sistema
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  updateThemeIcon();

  // Se o usuário ainda não escolheu, acompanha mudanças do sistema em tempo real
  if (!saved && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const handler = (e) => {
      try {
        if (localStorage.getItem('justlist_theme')) return;
      } catch (error) {
        console.warn(error);
      }
      if (e.matches) document.documentElement.setAttribute('data-theme', 'light');
      else document.documentElement.removeAttribute('data-theme');
      updateThemeIcon();
    };
    if (mq.addEventListener) mq.addEventListener('change', handler);
    else if (mq.addListener) mq.addListener(handler);
  }
}

// ── POSTER FROM URL ──
function loadPosterFromUrl() {
  const input = document.getElementById('inputPosterUrl');
  const url = input.value.trim();
  if (!url) { showToast('Cole o link da imagem primeiro.', 'error'); return; }
  const safeUrl = normalizeImageUrl(url);
  if (!safeUrl || !safeUrl.startsWith('https://')) {
    showToast('Cole um link HTTPS válido para a imagem.', 'error');
    input.focus();
    return;
  }
  currentPosterData = safeUrl;
  showPosterPreview(safeUrl);
  input.value = '';
  showToast('Imagem carregada!', 'success');
}

// ── INIT ──
sortFilterOptions();
applyLanguage();
updateAvailableYearRange([]);
loadSavedFiltersState();
loadSavedTheme();

// Recalcula overflow quando o grid muda de largura (resize de janela ou sidebar)
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => applyBadgeOverflow());
  const gridEl = document.getElementById('seriesGrid');
  if (gridEl) ro.observe(gridEl);
}
(async function init() {
  render(); // show skeletons immediately
  try {
    await initializeAuth();
  } catch (error) {
    console.error(error);
  }
  await refreshDataForCurrentUser();
})();
