-- HOMEBOUND: one unique, persistent QR access token PER tenancy.
-- Run once in Supabase SQL Editor after backing up. Do not rerun schema.sql.
-- This migration DOES NOT change payment, tenancy, or reservation business logic.
BEGIN;

ALTER TABLE public.tenancies
  ADD COLUMN IF NOT EXISTS rental_qr_token uuid;
UPDATE public.tenancies
  SET rental_qr_token = gen_random_uuid()
  WHERE rental_qr_token IS NULL;
ALTER TABLE public.tenancies
  ALTER COLUMN rental_qr_token SET DEFAULT gen_random_uuid();
ALTER TABLE public.tenancies
  ALTER COLUMN rental_qr_token SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS homebound_tenancies_rental_qr_token_unique
  ON public.tenancies (rental_qr_token);

-- The URL contains a random bearer token, NOT tenant personal data.
-- The token-scoped read-only RPC returns only one tenancy and its payments.
-- Keep the raw table private; existing RLS policies remain unchanged.
CREATE OR REPLACE FUNCTION public.homebound_tenant_rental_info(p_token uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'tenant_name', t.tenant_name,
    'property', l.title,
    'room', t.room_name,
    'bed', t.bed_slot,
    'phone', t.tenant_phone,
    'status', t.status,
    'monthly_rent', t.monthly_rent,
    'due_day', t.due_day,
    'move_in_date', t.start_date,
    'planned_move_out_date', t.planned_end_date,
    'actual_move_out_date', t.end_date,
    'payments', COALESCE((
       SELECT jsonb_agg(jsonb_build_object(
         'due_date', p.due_date,
         'amount_due', p.amount_due,
         'paid_at', p.paid_at,
         'status', CASE WHEN p.paid_at IS NOT NULL THEN 'Paid'
                        WHEN p.due_date < (now() at time zone 'Asia/Manila')::date THEN 'Overdue'
                        ELSE 'Pending' END
       ) ORDER BY p.due_date DESC)
       FROM public.rent_payments p WHERE p.tenancy_id = t.id
    ), '[]'::jsonb)
  )
  FROM public.tenancies t
  JOIN public.listings l ON l.id = t.listing_id
  WHERE t.rental_qr_token = p_token
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.homebound_tenant_rental_info(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_tenant_rental_info(uuid)
  TO anon, authenticated;
COMMIT;
NOTIFY pgrst, 'reload schema';
