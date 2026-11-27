import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createId,
  escapeHtml,
  getContentType,
  getContentTypeLabel,
  getSeriesPlatforms,
  normalizeImageUrl,
  normalizePlatformName,
  normalizeSeriesItem,
  normalizeSeriesName,
  serializePlatforms,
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

  const movie = normalizeSeriesItem({ id: 2, name: 'Duna', content_type: 'filme', type: 'Coreia', year: 2021 });
  assert.equal(movie.content_type, 'movie');
  assert.equal(movie.type, 'Outros');
  assert.equal(movie.year, 2021);

  const anime = normalizeSeriesItem({ id: 3, name: 'Naruto', content_type: 'anime', type: 'Japão', poster: 'javascript:alert(1)' });
  assert.equal(anime.type, 'Japão');
  assert.equal(anime.poster, '');
});
