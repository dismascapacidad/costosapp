-- Notas adicionales en presupuestos.
-- Ejecutar UNA vez en Supabase (SQL Editor) ANTES de usar la versión nueva de la app.
alter table public.presupuestos
  add column if not exists notas text not null default '';
