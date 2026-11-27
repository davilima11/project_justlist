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
    type: contentType === 'movie' ? 'Outros' : (ALLOWED_ORIGINS.has(item.type) ? item.type : 'Outros'),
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
