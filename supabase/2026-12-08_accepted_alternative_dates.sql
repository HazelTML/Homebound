-- HOMEBOUND: Alternative-date acceptance acknowledgement and final owner decision.
-- Run AFTER 2026-11-27_reservation_workflow.sql and the existing calendar updates.
-- Do not rerun the initial schema.sql: this migration preserves all current records.
-- Back up first. Test with a fresh pending student reservation.
BEGIN;

ALTER TABLE public.advance_reservations
  ADD COLUMN IF NOT EXISTS student_accepted_offer_at timestamptz,
  ADD COLUMN IF NOT EXISTS student_accepted_offer_start date,
  ADD COLUMN IF NOT EXISTS student_accepted_offer_end date;

-- The existing owner-only RLS policy on advance_reservations is unchanged.
-- Student RPCs continue to require the original private reservation token.

-- 1. Record student acceptance before clearing the offered dates.
CREATE OR REPLACE FUNCTION public.homebound_respond_reservation_offer(p_id uuid,p_token uuid,p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.advance_reservations%ROWTYPE; v_check jsonb;
BEGIN
 SELECT * INTO a FROM public.advance_reservations WHERE id=p_id AND student_token=p_token FOR UPDATE;
 IF NOT FOUND OR a.status<>'Alternative Offered' THEN RAISE EXCEPTION 'Offer is no longer available.';END IF;
 IF p_accept THEN
   v_check:=public.homebound_calendar_check(a.listing_id,a.room_name,a.bed_slot,a.offered_start,a.offered_end);
   IF (v_check->>'available')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%',v_check->>'reason';END IF;
   UPDATE public.advance_reservations SET move_in_date=offered_start,move_out_date=offered_end,
      offered_start=NULL,offered_end=NULL,offer_message=NULL,status='Pending',
      student_accepted_offer_at=now(),student_accepted_offer_start=a.offered_start,
      student_accepted_offer_end=a.offered_end WHERE id=p_id;
 ELSE
   UPDATE public.advance_reservations SET status='Declined' WHERE id=p_id;
 END IF;
 IF a.conversation_id IS NOT NULL THEN
   INSERT INTO public.chat_messages(conversation_id,sender,body)
   VALUES(a.conversation_id,'student',CASE WHEN p_accept THEN
   'I accept the offered dates. Please review my updated reservation request.' ELSE
   'I decline the alternative dates. Thank you.' END);
 END IF;
 RETURN jsonb_build_object('status',CASE WHEN p_accept THEN 'Pending' ELSE 'Declined' END);
END;
$$;

-- 2. Restrict owner action after acceptance; keep the existing approval rent terms and calendar checks.
CREATE OR REPLACE FUNCTION public.homebound_review_reservation(
 p_id uuid,p_action text,p_monthly_rent numeric DEFAULT NULL,p_due_day integer DEFAULT NULL,
 p_offer_start date DEFAULT NULL,p_offer_end date DEFAULT NULL,p_message text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.advance_reservations%ROWTYPE; v_rooms jsonb; v_first date; v_check jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.landlords WHERE user_id=auth.uid())
 THEN RAISE EXCEPTION 'Approved landlord required.'; END IF;
 IF p_action NOT IN ('Approved','Declined','Alternative Offered','Cancelled')
 THEN RAISE EXCEPTION 'Invalid decision.'; END IF;
 SELECT * INTO a FROM public.advance_reservations WHERE id=p_id AND owner_id=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 -- The student's accepted counteroffer is final: it can only be approved or declined.
 IF a.status='Pending' AND a.student_accepted_offer_at IS NOT NULL
    AND p_action='Alternative Offered' THEN
   RAISE EXCEPTION 'Student accepted your offered dates. Approve or decline their request.';
 END IF;
 IF NOT ((a.status='Pending' AND p_action IN ('Approved','Declined','Alternative Offered'))
   OR (a.status='Declined' AND p_action='Alternative Offered')
   OR (a.status='Approved' AND p_action='Cancelled')) THEN RETURN false; END IF;
 SELECT rooms INTO v_rooms FROM public.listings WHERE id=a.listing_id FOR UPDATE;
 IF p_action='Approved' THEN
   IF a.period_needs_review THEN RAISE EXCEPTION 'Request dates need review. Ask student for a new date range.'; END IF;
   IF p_monthly_rent IS NULL OR p_monthly_rent <= 0 OR p_monthly_rent > 10000000
      OR p_due_day IS NULL OR p_due_day NOT BETWEEN 1 AND 31 THEN
     RAISE EXCEPTION 'Enter a valid monthly rent and due day before approving.';
   END IF;
   v_check:=public.homebound_calendar_check(a.listing_id,a.room_name,a.bed_slot,a.move_in_date,a.move_out_date);
   IF (v_check->>'available')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%',v_check->>'reason'; END IF;
   UPDATE public.advance_reservations SET status='Approved',monthly_rent=p_monthly_rent,
      due_day=p_due_day,offered_start=NULL,offered_end=NULL,offer_message=NULL WHERE id=p_id;
 ELSIF p_action='Alternative Offered' THEN
   IF p_offer_start IS NULL OR p_offer_end IS NULL OR p_offer_start<= (now() at time zone 'Asia/Manila')::date
      OR p_offer_end<=p_offer_start OR p_offer_end>p_offer_start+365 THEN
     RAISE EXCEPTION 'Offer a valid future start and checkout date.'; END IF;
   v_check:=public.homebound_calendar_check(a.listing_id,a.room_name,a.bed_slot,p_offer_start,p_offer_end);
   IF (v_check->>'available')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%',v_check->>'reason';END IF;
   UPDATE public.advance_reservations SET status='Alternative Offered',offered_start=p_offer_start,
     offered_end=p_offer_end,offer_message=left(coalesce(p_message,''),300),
     student_accepted_offer_at=NULL,student_accepted_offer_start=NULL,
     student_accepted_offer_end=NULL WHERE id=p_id;
 ELSE
   UPDATE public.advance_reservations SET status=p_action WHERE id=p_id;
 END IF;
 -- Do not destroy any other reservations on the same bed.
 SELECT min(move_in_date) INTO v_first FROM public.advance_reservations
 WHERE listing_id=a.listing_id AND room_name=a.room_name AND bed_slot=a.bed_slot AND status='Approved';
 UPDATE public.listings SET rooms=public.homebound_write_bed_reservation(v_rooms,a.room_name,a.bed_slot,v_first)
 WHERE id=a.listing_id;
 IF a.conversation_id IS NOT NULL THEN
   INSERT INTO public.chat_messages(conversation_id,sender,body)
   VALUES(a.conversation_id,'owner',left(CASE p_action
      WHEN 'Approved' THEN 'Reservation approved: '||a.move_in_date||' to '||a.move_out_date||' checkout. Rent terms recorded; rent starts after move-in activation.'
      WHEN 'Declined' THEN 'Reservation declined. You can message the owner about other dates.'
      WHEN 'Alternative Offered' THEN 'Alternative dates offered: '||p_offer_start||' to '||p_offer_end||' checkout. '||coalesce(p_message,'')||' Open this conversation to accept or decline.'
      ELSE 'The approved reservation was cancelled.' END,2000));
 END IF;
 RETURN true;
END;
$$;

-- 3. Return the acknowledgement on the token-scoped student status endpoint.
CREATE OR REPLACE FUNCTION public.homebound_advance_status(p_id uuid,p_token uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('id',a.id,'status',a.status,
 'move_in_date',a.move_in_date,'move_out_date',a.move_out_date,
 'offered_start',a.offered_start,'offered_end',a.offered_end,
 'offer_message',a.offer_message,'conversation_id',a.conversation_id,
 'student_accepted_offer_at',a.student_accepted_offer_at,
 'activated',a.activated_tenancy_id IS NOT NULL)
 FROM public.advance_reservations a WHERE a.id=p_id AND a.student_token=p_token;
$$;

-- Preserve the original grants and expose no new privileged table writes.
REVOKE ALL ON FUNCTION public.homebound_respond_reservation_offer(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_respond_reservation_offer(uuid,uuid,boolean) TO anon,authenticated;
REVOKE ALL ON FUNCTION public.homebound_review_reservation(uuid,text,numeric,integer,date,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_review_reservation(uuid,text,numeric,integer,date,date,text) TO authenticated;
REVOKE ALL ON FUNCTION public.homebound_advance_status(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_advance_status(uuid,uuid) TO anon,authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';
