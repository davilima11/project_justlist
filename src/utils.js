const CONTENT_TYPE_ALIASES = new Map([
  ['series', 'series'],
  ['série', 'series'],
  ['serie', 'series'],
  ['movie', 'movie'],
  ['filme', 'movie'],
  ['anime', 'anime'],
]);

const CONTENT_TYPE_LABELS = {
  series: 'Série',
  movie: 'Filme',
  anime: 'Anime',
};
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i;

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getContentType(itemOrType) {
  const raw = typeof itemOrType === 'string'
    ? itemOrType
    : itemOrType?.content_type || itemOrType?.contentType || 'series';
  return CONTENT_TYPE_ALIASES.get(String(raw).toLocaleLowerCase('pt-BR')) || 'series';
}

export function getContentTypeLabel(itemOrType) {
  return CONTENT_TYPE_LABELS[getContentType(itemOrType)] || CONTENT_TYPE_LABELS.series;
}

export function normalizeSeriesName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeImageUrl(value) {
  const candidate = String(value || '').trim();
  if (!candidate) return '';
  if (SAFE_IMAGE_DATA_URL.test(candidate)) return candidate;

  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function createId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const REMOVED_PLATFORM_NAMES = new Set(['nexustoons', 'mubi', 'pluto tv', 'claro tv+', 'amazon channel']);
const ALLOWED_ORIGINS = new Set(['China', 'Coreia', 'Espanha', 'EUA', 'Japão', 'Outros', 'Turquia']);

export function isRemovedPlatformName(name) {
  return REMOVED_PLATFORM_NAMES.has(name) || name.includes('amazon channel');
}

export function normalizePlatformName(value) {
  const original = String(value || '').trim();
  const name = original.toLocaleLowerCase('pt-BR');
  if (!name) return '';
  if (name.includes('universal+')) return 'Universal+';
  if (isRemovedPlatformName(name)) return '';
  return original;
}

// A coluna "platform" continua sendo texto no Supabase.
// Para aceitar várias plataformas sem alterar o banco, novas séries são salvas como JSON.
// Registros antigos com uma única plataforma também continuam compatíveis.
export function getSeriesPlatforms(item) {
  if (!item) return [];

  const normalizePlatforms = values => {
    const cleaned = values.map(normalizePlatformName).filter(Boolean);
    return [...new Set(cleaned)];
  };

  if (Array.isArray(item.platforms)) {
    return normalizePlatforms(item.platforms);
  }

  if (Array.isArray(item.platform)) {
    return normalizePlatforms(item.platform);
  }

  const raw = typeof item.platform === 'string' ? item.platform.trim() : '';
  if (!raw) return [];

  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return normalizePlatforms(parsed);
      }
    } catch (error) {
      console.warn('Não foi possível interpretar as plataformas salvas:', error);
    }
  }

  // Também reconhece listas antigas digitadas com vírgula, ponto e vírgula ou ||.
  return normalizePlatforms(raw.split(/\s*(?:\|\||,|;)\s*/));
}

export function serializePlatforms(platforms) {
  return JSON.stringify([...new Set(platforms.map(normalizePlatformName).filter(Boolean))]);
}

export function normalizeSeriesItem(item) {
  if (!item || typeof item !== 'object') return null;

  const name = String(item.name || '').trim().slice(0, 160);
  if (!name) return null;

  const contentType = getContentType(item);
  const genres = (Array.isArray(item.genres) ? item.genres : (item.genre ? [item.genre] : []))
    .map(value => String(value).trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 20);
  const platforms = getSeriesPlatforms(item)
    .map(value => String(value).trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 20);
  const year = Number.parseInt(item.year, 10);

  const normalized = {
    ...item,
    id: item.id ?? createId(),
    name,
    content_type: contentType,
    type: ALLOWED_ORIGINS.has(item.type) ? item.type : 'Outros',
    genres: [...new Set(genres)],
    platform: serializePlatforms(platforms),
    synopsis: String(item.synopsis || '').trim().slice(0, 4000),
    poster: normalizeImageUrl(item.poster),
    year: Number.isFinite(year) && year >= 1870 && year <= 2200 ? year : null,
  };

  delete normalized.contentType;
  delete normalized.genre;
  delete normalized.platforms;
  return normalized;
}

// Converte códigos ISO 3166-1 (TMDB, AniList, TVmaze) para as origens do JustList.
export function mapOriginCountry(originCountries) {
  const codes = (Array.isArray(originCountries) ? originCountries : []).filter(Boolean);
  if (codes.length === 0) return '';
  if (codes.includes('KR')) return 'Coreia';
  if (codes.includes('CN') || codes.includes('TW') || codes.includes('HK')) return 'China';
  if (codes.includes('TR')) return 'Turquia';
  if (codes.includes('JP')) return 'Japão';
  if (codes.includes('US')) return 'EUA';
  if (codes.includes('ES')) return 'Espanha';
  return 'Outros';
}

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#039': "'", nbsp: ' ' };

// Sinopses do TVmaze vêm com <p>/<b> e as do AniList podem trazer <br>/<i>.
// O resultado vai para textarea.value, nunca para innerHTML.
export function stripHtml(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#0?39|nbsp);/g, (_, name) => HTML_ENTITIES[name])
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Gêneros fixos do AniList -> gêneros do JustList (Ecchi fica de fora; Hentai é filtrado na query).
const ANILIST_GENRE_MAP = {
  Action: 'Ação',
  Adventure: 'Ação',
  Comedy: 'Comédia',
  Drama: 'Drama',
  Fantasy: 'Fantasia',
  Supernatural: 'Fantasia',
  'Mahou Shoujo': 'Fantasia',
  'Sci-Fi': 'Ficção científica',
  Mecha: 'Ficção científica',
  Horror: 'Terror',
  Mystery: 'Detetive',
  Psychological: 'Suspense',
  Thriller: 'Suspense',
  Romance: 'Romance',
  'Slice of Life': 'Vida',
  Sports: 'Esportes',
  Music: 'Outros',
};

// Gêneros do TVmaze -> gêneros do JustList (Anime e Adult ficam de fora).
const TVMAZE_GENRE_MAP = {
  Action: 'Ação',
  Adventure: 'Ação',
  Comedy: 'Comédia',
  Crime: 'Crime',
  Drama: 'Drama',
  Children: 'Família',
  Family: 'Família',
  Fantasy: 'Fantasia',
  Supernatural: 'Fantasia',
  'Science-Fiction': 'Ficção científica',
  History: 'Histórico',
  Horror: 'Terror',
  Legal: 'Direito',
  Medical: 'Médico',
  Mystery: 'Detetive',
  Thriller: 'Suspense',
  Espionage: 'Suspense',
  Romance: 'Romance',
  Sports: 'Esportes',
  War: 'Militar',
  Music: 'Outros',
  Western: 'Outros',
  DIY: 'Outros',
  Food: 'Outros',
  Nature: 'Outros',
  Travel: 'Outros',
};

function mapGenreNames(names, map) {
  if (!Array.isArray(names)) return [];
  return [...new Set(names.map(name => map[name]).filter(Boolean))];
}

const parseYear = value => {
  const year = Number.parseInt(String(value ?? '').slice(0, 4), 10);
  return Number.isInteger(year) ? year : null;
};

// Resultado normalizado de uma busca de reserva. `trailer` fica pronto para a futura coluna trailer_key.
export function mapAniListMedia(media) {
  if (!media || typeof media !== 'object') return null;
  const title = media.title || {};
  const name = String(title.english || title.romaji || title.native || '').trim();
  if (!name) return null;
  const original = [title.romaji, title.native].find(value => value && value !== name) || '';
  const cover = media.coverImage || {};
  const trailer = media.trailer && media.trailer.id
    ? { id: String(media.trailer.id), site: String(media.trailer.site || '') }
    : null;
  return {
    source: 'anilist',
    id: media.id,
    name,
    originalName: original,
    year: parseYear(media.startDate?.year) ?? parseYear(media.seasonYear),
    synopsis: stripHtml(media.description),
    genres: mapGenreNames(media.genres, ANILIST_GENRE_MAP),
    origin: mapOriginCountry([media.countryOfOrigin]),
    poster: normalizeImageUrl(cover.extraLarge || cover.large),
    thumb: normalizeImageUrl(cover.medium || cover.large),
    trailer,
  };
}

export function mapTvmazeShow(show) {
  if (!show || typeof show !== 'object') return null;
  const name = String(show.name || '').trim();
  if (!name) return null;
  const image = show.image || {};
  return {
    source: 'tvmaze',
    id: show.id,
    name,
    originalName: '',
    year: parseYear(show.premiered),
    synopsis: stripHtml(show.summary),
    genres: mapGenreNames(show.genres, TVMAZE_GENRE_MAP),
    origin: mapOriginCountry([show.network?.country?.code || show.webChannel?.country?.code]),
    poster: normalizeImageUrl(image.original || image.medium),
    thumb: normalizeImageUrl(image.medium || image.original),
    trailer: null,
  };
}

const YOUTUBE_KEY = /^[A-Za-z0-9_-]{11}$/;

// Aceita a chave sozinha ou um link do YouTube (watch, youtu.be, embed, shorts, live, music)
// e devolve só a chave de 11 caracteres; qualquer outra coisa vira ''.
export function parseYouTubeKey(value) {
  const candidate = String(value || '').trim();
  if (!candidate) return '';
  if (YOUTUBE_KEY.test(candidate)) return candidate;

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
  } catch {
    return '';
  }
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|music)\./, '');
  let key = '';
  if (host === 'youtu.be') {
    key = url.pathname.split('/')[1];
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    key = url.pathname === '/watch'
      ? url.searchParams.get('v')
      : url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/)?.[1];
  }
  return YOUTUBE_KEY.test(key || '') ? key : '';
}

// Escolhe o trailer em `videos.results` do TMDB: só YouTube, Trailer antes de Teaser,
// oficial antes de não oficial e português antes de inglês e dos demais.
export function pickTmdbTrailer(videos) {
  if (!Array.isArray(videos)) return '';
  const typeRank = { Trailer: 0, Teaser: 1 };
  const languageRank = language => (language === 'pt' ? 0 : language === 'en' ? 1 : 2);
  const best = videos
    .filter(video => video && video.site === 'YouTube' && video.type in typeRank && YOUTUBE_KEY.test(video.key || ''))
    .sort((a, b) =>
      typeRank[a.type] - typeRank[b.type]
      || Number(Boolean(b.official)) - Number(Boolean(a.official))
      || languageRank(a.iso_639_1) - languageRank(b.iso_639_1))[0];
  return best ? best.key : '';
}
