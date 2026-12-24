-- Migration 0010: Shareable invite links & optional guest join settings (Issue #200)
-- Adds persistent guest access toggles on public.rooms.

alter table public.rooms
  add column if not exists allow_guests boolean not null default false,
  add column if not exists guest_requires_approval boolean not null default true;
