-- HOMEBOUND student chat: accurate chronology for reservation status cards.
-- Apply after the existing November 27 reservation workflow and Dec 8
-- accepted-alternative-date migrations. Preserves every existing record.
BEGIN;

-- Existing reservations did not store a decision timestamp. Their known
-- created_at is retained as the baseline; new status changes are exact.
ALTER TABLE public.advance_reservations
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
UPDATE public.advance_reservations
SET status_changed_at = created_at
WHERE status_changed_at IS NULL;
ALTER TABLE public.advance_reservations
  ALTER COLUMN status_changed_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION public.homebound_stamp_advance_status_change()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status_changed_at := COALESCE(NEW.status_changed_at, clock_timestamp());
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_changed_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS homebound_advance_status_time_trigger ON public.advance_reservations;
CREATE TRIGGER homebound_advance_status_time_trigger
BEFORE INSERT OR UPDATE OF status ON public.advance_reservations
FOR EACH ROW EXECUTE FUNCTION public.homebound_stamp_advance_status_change();

-- The existing status RPC is token-scoped; expose only the needed timestamp.
-- Preserve accepted-offer status and the existing response fields.
CREATE OR REPLACE FUNCTION public.homebound_advance_status(p_id uuid,p_token uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object(
   'id', a.id,
   'status', a.status,
   'created_at', a.created_at,
   'status_changed_at', a.status_changed_at,
   'move_in_date', a.move_in_date,
   'move_out_date', a.move_out_date,
   'offered_start', a.offered_start,
   'offered_end', a.offered_end,
   'offer_message', a.offer_message,
   'conversation_id', a.conversation_id,
   'student_accepted_offer_at', a.student_accepted_offer_at,
   'activated', a.activated_tenancy_id IS NOT NULL
 )
 FROM public.advance_reservations a
 WHERE a.id = p_id AND a.student_token = p_token;
$$;
REVOKE ALL ON FUNCTION public.homebound_advance_status(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_advance_status(uuid,uuid) TO anon, authenticated;

COMMIT;