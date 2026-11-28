import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createId,
  escapeHtml,
  getContentType,
  getContentTypeLabel,
  getSeriesPlatforms,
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
  stripHtml,
} from '../src/utils.js';

test('escapeHtml preserva valores numéricos e escapa marcação', () => {
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml('<img src="x">'), '&lt;img src=&quot;x&quot;&gt;');
});

test('normaliza aliases e rótulos de conteúdo', () => {
  assert.equal(getContentType('filme'), 'movie');
  assert.equal(getContentType({ content_type: 'desconhecido' }), 'series');
  assert.equal(getContentTypeLabel('anime'), 'Anime');
});

test('normaliza nomes para comparação de duplicidade', () => {
  assert.equal(normalizeSeriesName('  Ação & Emoção!  '), 'acao emocao');
  assert.equal(normalizeSeriesName('DAN   DA DAN'), 'dan da dan');
});

test('preserva alfabetos não latinos na busca e na deduplicação', () => {
  assert.equal(normalizeSeriesName('사랑의 불시착'), '사랑의 불시착');
  assert.equal(normalizeSeriesName('庆余年 第二季'), '庆余年 第二季');
});

test('aceita apenas URLs HTTPS e data URLs de imagem', () => {
  assert.equal(normalizeImageUrl('javascript:alert(1)'), '');
  assert.equal(normalizeImageUrl('http://example.com/poster.jpg'), '');
  assert.equal(normalizeImageUrl('data:text/html;base64,PHNjcmlwdD4='), '');
  assert.equal(normalizeImageUrl('data:image/png;base64,AA=='), 'data:image/png;base64,AA==');
  assert.equal(normalizeImageUrl('https://example.com/poster.jpg'), 'https://example.com/poster.jpg');
  assert.equal(normalizeImageUrl('https://example.com/x" onerror="alert(1)'), 'https://example.com/x%22%20onerror=%22alert(1)');
});

test('gera identificadores não vazios', () => {
  assert.match(createId(), /^[a-z0-9-]+$/i);
});

test('lê plataformas em JSON, em listas antigas e ignora JSON inválido', () => {
  assert.deepEqual(getSeriesPlatforms({ platform: '["Netflix","Viki","Netflix"]' }), ['Netflix', 'Viki']);
  assert.deepEqual(getSeriesPlatforms({ platform: 'Netflix, Viki; Max || Globoplay' }), ['Netflix', 'Viki', 'Max', 'Globoplay']);
  assert.deepEqual(getSeriesPlatforms({ platform: '[quebrado' }), ['[quebrado']);
  assert.deepEqual(getSeriesPlatforms({ platforms: ['Netflix', 'MUBI'] }), ['Netflix']);
  assert.deepEqual(getSeriesPlatforms({ platform: '' }), []);
  assert.deepEqual(getSeriesPlatforms(null), []);
});

test('normaliza nomes de plataforma e serializa sem duplicatas', () => {
  assert.equal(normalizePlatformName('Universal+ Amazon Channel'), 'Universal+');
  assert.equal(normalizePlatformName('Pluto TV'), '');
  assert.equal(normalizePlatformName('Paramount Amazon Channel'), '');
  assert.equal(normalizePlatformName('  Netflix  '), 'Netflix');
  assert.equal(serializePlatforms(['Netflix', 'Netflix', 'mubi', '']), '["Netflix"]');
});

test('normalizeSeriesItem valida nome, origem e ano', () => {
  assert.equal(normalizeSeriesItem({ name: '   ' }), null);
  assert.equal(normalizeSeriesItem('texto'), null);

  const series = normalizeSeriesItem({ id: 1, name: ' Goblin ', type: 'Marte', year: '1500', genre: 'Drama' });
  assert.equal(series.name, 'Goblin');
  assert.equal(series.type, 'Outros');
  assert.equal(series.year, null);
  assert.deepEqual(series.genres, ['Drama']);
  assert.equal('genre' in series, false);

  const movie = normalizeSeriesItem({ id: 2, name: 'Parasita', content_type: 'filme', type: 'Coreia', year: 2021 });
  assert.equal(movie.content_type, 'movie');
  assert.equal(movie.type, 'Coreia');
  assert.equal(movie.year, 2021);

  const anime = normalizeSeriesItem({ id: 3, name: 'Naruto', content_type: 'anime', type: 'Japão', poster: 'javascript:alert(1)' });
  assert.equal(anime.type, 'Japão');
  assert.equal(anime.poster, '');
});

test('stripHtml remove tags, decodifica entidades e preserva quebras de parágrafo', () => {
  assert.equal(stripHtml('<p><b>Goblin</b> &amp; a noiva</p><p>Parte 2</p>'), 'Goblin & a noiva\n\nParte 2');
  assert.equal(stripHtml('Linha 1<br>Linha 2<br />\n<i>Fonte</i> &quot;x&quot; &#039;y&#39;'), 'Linha 1\nLinha 2\n\nFonte "x" \'y\'');
  assert.equal(stripHtml('&lt;script&gt;'), '<script>');
  assert.equal(stripHtml(null), '');
});

test('mapOriginCountry converte códigos ISO para as origens do JustList', () => {
  assert.equal(mapOriginCountry(['JP']), 'Japão');
  assert.equal(mapOriginCountry(['KR']), 'Coreia');
  assert.equal(mapOriginCountry(['TW']), 'China');
  assert.equal(mapOriginCountry(['US']), 'EUA');
  assert.equal(mapOriginCountry(['GB']), 'Outros');
  assert.equal(mapOriginCountry([undefined]), '');
  assert.equal(mapOriginCountry(null), '');
});

test('mapAniListMedia normaliza título, ano, gêneros, pôster e trailer', () => {
  const anime = mapAniListMedia({
    id: 21,
    title: { romaji: 'Sousou no Frieren', english: 'Frieren: Beyond Journey’s End', native: '葬送のフリーレン' },
    description: 'Uma elfa maga.<br><br>(Fonte: <i>Crunchyroll</i>)',
    genres: ['Adventure', 'Action', 'Fantasy', 'Ecchi', 'Slice of Life'],
    countryOfOrigin: 'JP',
    startDate: { year: 2023 },
    coverImage: { extraLarge: 'https://s4.anilist.co/xl.jpg', medium: 'http://s4.anilist.co/m.jpg' },
    trailer: { id: 'abc123', site: 'youtube' },
  });
  assert.equal(anime.source, 'anilist');
  assert.equal(anime.name, 'Frieren: Beyond Journey’s End');
  assert.equal(anime.originalName, 'Sousou no Frieren');
  assert.equal(anime.year, 2023);
  assert.equal(anime.synopsis, 'Uma elfa maga.\n\n(Fonte: Crunchyroll)');
  assert.deepEqual(anime.genres, ['Ação', 'Fantasia', 'Vida']);
  assert.equal(anime.origin, 'Japão');
  assert.equal(anime.poster, 'https://s4.anilist.co/xl.jpg');
  assert.equal(anime.thumb, '');
  assert.deepEqual(anime.trailer, { id: 'abc123', site: 'youtube' });

  const romajiOnly = mapAniListMedia({ title: { romaji: 'Mushishi' }, seasonYear: 2005, trailer: null });
  assert.equal(romajiOnly.name, 'Mushishi');
  assert.equal(romajiOnly.originalName, '');
  assert.equal(romajiOnly.year, 2005);
  assert.equal(romajiOnly.trailer, null);
  assert.equal(mapAniListMedia({ title: {} }), null);
});

test('mapTvmazeShow lê país da emissora ou do streaming e limpa a sinopse', () => {
  const show = mapTvmazeShow({
    id: 1,
    name: 'Under the Dome',
    premiered: '2013-06-24',
    summary: '<p><b>Under the Dome</b> é sobre uma cidade presa.</p>',
    genres: ['Drama', 'Science-Fiction', 'Thriller', 'Anime'],
    network: { country: { code: 'US' } },
    image: { medium: 'https://static.tvmaze.com/m.jpg', original: 'https://static.tvmaze.com/o.jpg' },
  });
  assert.equal(show.source, 'tvmaze');
  assert.equal(show.year, 2013);
  assert.equal(show.synopsis, 'Under the Dome é sobre uma cidade presa.');
  assert.deepEqual(show.genres, ['Drama', 'Ficção científica', 'Suspense']);
  assert.equal(show.origin, 'EUA');
  assert.equal(show.poster, 'https://static.tvmaze.com/o.jpg');
  assert.equal(show.thumb, 'https://static.tvmaze.com/m.jpg');
  assert.equal(show.trailer, null);

  const web = mapTvmazeShow({ name: 'Kingdom', network: null, webChannel: { country: { code: 'KR' } }, image: null, premiered: null });
  assert.equal(web.origin, 'Coreia');
  assert.equal(web.poster, '');
  assert.equal(web.year, null);

  const global = mapTvmazeShow({ name: 'Global', webChannel: { name: 'Netflix', country: null } });
  assert.equal(global.origin, '');
});

test('parseYouTubeKey aceita a chave e os formatos de link do YouTube', () => {
  const key = 'dQw4w9WgXcQ';
  for (const value of [
    key,
    `  ${key}  `,
    `https://www.youtube.com/watch?v=${key}&t=42s`,
    `youtube.com/watch?v=${key}`,
    `https://m.youtube.com/watch?feature=share&v=${key}`,
    `https://music.youtube.com/watch?v=${key}`,
    `https://youtu.be/${key}?si=abc`,
    `https://www.youtube.com/embed/${key}?autoplay=1`,
    `https://www.youtube-nocookie.com/embed/${key}`,
    `https://youtube.com/shorts/${key}`,
  ]) {
    assert.equal(parseYouTubeKey(value), key, value);
  }
});

test('parseYouTubeKey rejeita links que não são do YouTube e chaves inválidas', () => {
  for (const value of [
    '',
    null,
    'curto',
    'dQw4w9WgXcQ"><script>',
    'https://vimeo.com/watch?v=dQw4w9WgXcQ',
    'https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=curto',
    'javascript:alert(1)',
  ]) {
    assert.equal(parseYouTubeKey(value), '', String(value));
  }
});

test('pickTmdbTrailer prefere trailer oficial em português e ignora o que não é YouTube', () => {
  const video = (key, extra) => ({ key: key.padEnd(11, 'x'), site: 'YouTube', type: 'Trailer', official: true, iso_639_1: 'en', ...extra });
  assert.equal(pickTmdbTrailer([
    video('teaserpt', { type: 'Teaser', iso_639_1: 'pt' }),
    video('trailerEn'),
    video('trailerPt', { iso_639_1: 'pt' }),
    video('fanmadePt', { official: false, iso_639_1: 'pt' }),
    video('vimeoPt', { site: 'Vimeo', iso_639_1: 'pt' }),
  ]), 'trailerPtxx');
  assert.equal(pickTmdbTrailer([video('clipe', { type: 'Clip' }), video('teaser', { type: 'Teaser' })]), 'teaserxxxxx');
  assert.equal(pickTmdbTrailer([video('fanmade', { official: false }), video('oficialJa', { iso_639_1: 'ja' })]), 'oficialJaxx');
  assert.equal(pickTmdbTrailer([video('clipe', { type: 'Clip' })]), '');
  assert.equal(pickTmdbTrailer([{ key: 'bad', site: 'YouTube', type: 'Trailer' }]), '');
  assert.equal(pickTmdbTrailer(undefined), '');
});
