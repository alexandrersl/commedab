-- Dernier refus d'une suggestion, « j'en ai encore » (EF-2.6, specs techniques 4.4).

alter table public.product
  add column declined_at timestamptz;
