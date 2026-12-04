-- Where an imported recipe came from (a web page, TikTok, etc.), shown as a link in the recipe view.
alter table public.recipes
  add column if not exists source_url text
  check (source_url is null or (char_length(source_url) <= 2000 and source_url ~ '^https?://'));
