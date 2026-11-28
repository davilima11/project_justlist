-- JustList: trailer de cada título (chave de vídeo do YouTube, 11 caracteres).
-- Coluna nula e aditiva: o site antigo continua funcionando e as políticas RLS não mudam.
-- O check impede que outra coisa além de uma chave do YouTube seja salva (o site monta a URL).

alter table public.series
  add column if not exists trailer_key text
  check (trailer_key ~ '^[A-Za-z0-9_-]{11}$');
