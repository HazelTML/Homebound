-- HOMEBOUND: persistent owner-only tenancy archive (non-destructive).
-- Run ONCE after the existing Tenants & Rent and QR migrations.
-- Ended tenancies appear in Archive automatically through the persisted status='Ended';
-- manually archived ACTIVE tenants have archived_at set until owner restores them.
BEGIN;

ALTER TABLE public.tenancies
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE INDEX IF NOT EXISTS tenancies_owner_archived_idx
  ON public.tenancies(owner_id, archived_at);

CREATE OR REPLACE FUNCTION public.homebound_set_tenancy_archived(
    p_tenancy_id uuid, p_archived boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_t public.tenancies%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.landlords WHERE user_id = auth.uid()
    ) THEN
        RAISE EXCEPTION 'Approved landlord login required.';
    END IF;
    IF p_archived IS NULL THEN
        RAISE EXCEPTION 'Archive selection is required.';
    END IF;
    SELECT * INTO v_t FROM public.tenancies
     WHERE id = p_tenancy_id AND owner_id = auth.uid() FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Tenancy was not found or is not yours.';
    END IF;
    -- Ending a tenancy is permanent in the current HOMEBOUND workflow.
    -- An ended record must remain in Archive even if a caller asks to restore it.
    IF v_t.status = 'Ended' AND NOT p_archived THEN
        RAISE EXCEPTION 'Ended tenancy records stay in Archive.';
    END IF;
    UPDATE public.tenancies
       SET archived_at = CASE
           WHEN p_archived THEN COALESCE(archived_at, now())
           ELSE NULL END
     WHERE id = p_tenancy_id AND owner_id = auth.uid();
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.homebound_set_tenancy_archived(uuid, boolean)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_set_tenancy_archived(uuid, boolean)
    TO authenticated;

COMMIT;