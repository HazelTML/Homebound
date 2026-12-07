-- HOMEBOUND: landlord-owned date availability blocks.
-- Apply AFTER your existing 2026-11-27 occupancy-calendar and reservation workflow migrations.
-- Designed to preserve all existing listing, tenancy, bed, rent, and reservation records.
-- Start date is INCLUDED; end date is EXCLUDED (the day after the last blocked day).
BEGIN;

CREATE TABLE IF NOT EXISTS public.homebound_bed_date_blocks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id uuid NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
    owner_id uuid NOT NULL,
    room_name text NOT NULL,
    bed_slot text NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT hb_bed_date_blocks_range_valid CHECK (end_date > start_date)
);
CREATE INDEX IF NOT EXISTS hb_bed_date_blocks_lookup
    ON public.homebound_bed_date_blocks(listing_id,room_name,bed_slot,start_date,end_date);
ALTER TABLE public.homebound_bed_date_blocks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Homebound owner reads own date blocks" ON public.homebound_bed_date_blocks;
CREATE POLICY "Homebound owner reads own date blocks"
ON public.homebound_bed_date_blocks FOR SELECT TO authenticated
USING (owner_id=(SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.listings l WHERE l.id=listing_id AND l.owner_id=(SELECT auth.uid())
));
REVOKE ALL ON public.homebound_bed_date_blocks FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.homebound_bed_date_blocks TO authenticated;

-- Only authenticated, approved owners can create blocks. Locking the listing
-- serializes this with new reservation requests and their existing row locks.
CREATE OR REPLACE FUNCTION public.homebound_owner_block_dates(
    p_listing_id uuid,p_room_name text,p_bed_slot text,p_start date,p_end date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_listing public.listings%ROWTYPE; v_id uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS (
   SELECT 1 FROM public.landlords WHERE user_id=auth.uid()
 ) THEN RAISE EXCEPTION 'Approved landlord login required.'; END IF;
 IF p_start IS NULL OR p_end IS NULL OR p_start<(now() AT TIME ZONE 'Asia/Manila')::date
    OR p_end<=p_start OR p_end>(now() AT TIME ZONE 'Asia/Manila')::date+366
 THEN RAISE EXCEPTION 'Choose dates within the next 12 months.'; END IF;
 SELECT * INTO v_listing FROM public.listings
  WHERE id=p_listing_id AND owner_id=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Property not found for this owner.';END IF;
 IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_listing.rooms) r(room)
    CROSS JOIN LATERAL jsonb_array_elements(r.room->'beds') b(bed)
    WHERE r.room->>'name'=p_room_name AND b.bed->>'id'=p_bed_slot
 ) THEN RAISE EXCEPTION 'Selected room or bed no longer exists.';END IF;
 IF EXISTS (
    SELECT 1 FROM public.tenancies t
    WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot
    AND daterange(t.start_date,(CASE WHEN t.status='Ended'
      THEN coalesce(t.end_date,t.start_date)
      ELSE coalesce(t.planned_end_date,'infinity'::date) END)+1,'[)')
      && daterange(p_start,p_end,'[)')
 ) THEN RAISE EXCEPTION 'Cannot block dates already occupied by a tenant.';END IF;
 IF EXISTS (
    SELECT 1 FROM public.advance_reservations a
    WHERE a.listing_id=p_listing_id AND a.room_name=p_room_name AND a.bed_slot=p_bed_slot
    AND a.status='Approved' AND a.move_in_date<p_end AND a.move_out_date>p_start
 ) THEN RAISE EXCEPTION 'Cannot block dates with an approved reservation.';END IF;
 IF EXISTS (
    SELECT 1 FROM public.homebound_bed_date_blocks bl
    WHERE bl.listing_id=p_listing_id AND bl.room_name=p_room_name AND bl.bed_slot=p_bed_slot
    AND bl.start_date<p_end AND bl.end_date>p_start
 ) THEN RAISE EXCEPTION 'These dates overlap another landlord block.';END IF;
 INSERT INTO public.homebound_bed_date_blocks
     (listing_id,owner_id,room_name,bed_slot,start_date,end_date)
 VALUES (p_listing_id,auth.uid(),p_room_name,p_bed_slot,p_start,p_end)
 RETURNING id INTO v_id;
 RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.homebound_owner_block_dates(uuid,text,text,date,date)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_owner_block_dates(uuid,text,text,date,date)
 TO authenticated;

-- Unblocking deletes ONLY the owner's own date block. This never releases a
-- tenant, cancels a reservation, or toggles the bed's permanent status.
CREATE OR REPLACE FUNCTION public.homebound_owner_open_dates(p_block_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS (
   SELECT 1 FROM public.landlords WHERE user_id=auth.uid()
 ) THEN RAISE EXCEPTION 'Approved landlord login required.';END IF;
 DELETE FROM public.homebound_bed_date_blocks bl
 WHERE bl.id=p_block_id AND bl.owner_id=auth.uid()
   AND EXISTS (SELECT 1 FROM public.listings l
     WHERE l.id=bl.listing_id AND l.owner_id=auth.uid());
 RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.homebound_owner_open_dates(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_owner_open_dates(uuid) TO authenticated;

-- Preserve the original daily calendar logic, with a separate owner-blocked state.
CREATE OR REPLACE FUNCTION public.homebound_calendar_dates(
 p_listing_id uuid,p_room_name text,p_bed_slot text,p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_bed jsonb; v_start date; v_end date; v_result jsonb;
BEGIN
 IF p_month IS NULL OR p_month < date_trunc('month',(now() at time zone 'Asia/Manila')::date)::date - interval '1 month'
    OR p_month > (now() at time zone 'Asia/Manila')::date+interval '19 months' THEN RAISE EXCEPTION 'Invalid calendar month.'; END IF;
 SELECT b.bed INTO v_bed FROM public.listings l
 CROSS JOIN LATERAL jsonb_array_elements(l.rooms) r(room)
 CROSS JOIN LATERAL jsonb_array_elements(r.room->'beds') b(bed)
 WHERE l.id=p_listing_id AND r.room->>'name'=p_room_name AND b.bed->>'id'=p_bed_slot LIMIT 1;
 IF v_bed IS NULL THEN RAISE EXCEPTION 'Bed not found.'; END IF;
 v_start=date_trunc('month',p_month)::date;
 v_end=(v_start+interval '1 month')::date;
 SELECT coalesce(jsonb_agg(jsonb_build_object('date',day::date,'status',state,
     'label',CASE state WHEN 'occupied' THEN 'Occupied' WHEN 'reserved' THEN 'Reserved'
      WHEN 'owner-blocked' THEN 'Blocked by landlord' WHEN 'blocked' THEN 'Unavailable' WHEN 'expected' THEN 'Expected vacancy; owner confirmation required'
      ELSE 'Available' END) ORDER BY day),'[]'::jsonb)
 INTO v_result
 FROM (
  SELECT days.day, CASE
   WHEN EXISTS (SELECT 1 FROM public.tenancies t
      WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot
        AND t.start_date<=days.day
        AND (CASE WHEN t.status='Ended' THEN coalesce(t.end_date,t.start_date)
                  ELSE coalesce(t.planned_end_date,'infinity'::date) END)>=days.day)
       THEN 'occupied'
   WHEN EXISTS (SELECT 1 FROM public.advance_reservations a
      WHERE a.listing_id=p_listing_id AND a.room_name=p_room_name AND a.bed_slot=p_bed_slot
       AND a.status='Approved' AND days.day >= a.move_in_date AND days.day < a.move_out_date)
       THEN 'reserved'
   WHEN EXISTS (SELECT 1 FROM public.homebound_bed_date_blocks bl
       WHERE bl.listing_id=p_listing_id AND bl.room_name=p_room_name AND bl.bed_slot=p_bed_slot
         AND days.day>=bl.start_date AND days.day<bl.end_date) THEN 'owner-blocked'
   WHEN v_bed->>'status'='Unavailable' THEN 'blocked'
   WHEN v_bed->>'status'='Occupied' AND NOT EXISTS (SELECT 1 FROM public.tenancies t
      WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot AND t.status='Active') THEN 'blocked'
   WHEN v_bed->>'status'='Occupied' AND EXISTS (SELECT 1 FROM public.tenancies t
      WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot
       AND t.status='Active' AND t.planned_end_date IS NOT NULL AND days.day>t.planned_end_date) THEN 'expected'
   WHEN v_bed->>'status'='Occupied' AND EXISTS (SELECT 1 FROM public.tenancies t
      WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot
       AND t.status='Active' AND days.day<t.start_date) THEN 'available'
   WHEN v_bed->>'status'='Occupied' THEN 'occupied'
   ELSE 'available' END AS state
  FROM generate_series(v_start::timestamp,(v_end-1)::timestamp, interval '1 day') days(day)
 ) q;
 RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.homebound_calendar_dates(uuid,text,text,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_calendar_dates(uuid,text,text,date) TO anon,authenticated;

-- Ensure students cannot request blocked dates and owner approvals reject them.
CREATE OR REPLACE FUNCTION public.homebound_calendar_check(
 p_listing_id uuid,p_room_name text,p_bed_slot text,p_start date,p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_bed jsonb; v_conflict boolean; v_reason text;
BEGIN
 IF p_start IS NULL OR p_end IS NULL OR p_start <= (now() at time zone 'Asia/Manila')::date OR p_end<=p_start
    OR p_end>(now() at time zone 'Asia/Manila')::date+366 THEN RETURN jsonb_build_object('available',false,'reason','Choose future dates within one year.'); END IF;
 SELECT b.bed INTO v_bed FROM public.listings l
 CROSS JOIN LATERAL jsonb_array_elements(l.rooms) r(room)
 CROSS JOIN LATERAL jsonb_array_elements(r.room->'beds') b(bed)
 WHERE l.id=p_listing_id AND r.room->>'name'=p_room_name AND b.bed->>'id'=p_bed_slot LIMIT 1;
 IF v_bed IS NULL OR v_bed->>'status'='Unavailable' THEN
   RETURN jsonb_build_object('available',false,'reason','This bed is unavailable.'); END IF;
 SELECT EXISTS(SELECT 1 FROM public.tenancies t
  WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot
   AND daterange(t.start_date, (CASE WHEN t.status='Ended' THEN coalesce(t.end_date,t.start_date)
       ELSE coalesce(t.planned_end_date,'infinity'::date) END)+1,'[)') && daterange(p_start,p_end,'[)'))
 INTO v_conflict;
 IF v_conflict THEN RETURN jsonb_build_object('available',false,'reason','An existing tenant occupies part of that period.');END IF;
 SELECT EXISTS(SELECT 1 FROM public.advance_reservations a
  WHERE a.listing_id=p_listing_id AND a.room_name=p_room_name AND a.bed_slot=p_bed_slot
   AND a.status='Approved' AND daterange(a.move_in_date,a.move_out_date,'[)') && daterange(p_start,p_end,'[)'))
 INTO v_conflict;
 IF v_conflict THEN RETURN jsonb_build_object('available',false,'reason','Those dates overlap an approved reservation.');END IF;
 SELECT EXISTS(SELECT 1 FROM public.homebound_bed_date_blocks bl
  WHERE bl.listing_id=p_listing_id AND bl.room_name=p_room_name AND bl.bed_slot=p_bed_slot
    AND bl.start_date<p_end AND bl.end_date>p_start) INTO v_conflict;
 IF v_conflict THEN RETURN jsonb_build_object('available',false,'reason','The landlord has blocked one or more selected dates.');END IF;
 IF v_bed->>'status'='Occupied' AND NOT EXISTS (SELECT 1 FROM public.tenancies t WHERE t.listing_id=p_listing_id AND t.room_name=p_room_name AND t.bed_slot=p_bed_slot AND t.status='Active') THEN
   RETURN jsonb_build_object('available',false,'reason','Bed occupancy requires landlord review.');END IF;
 RETURN jsonb_build_object('available',true);
END;
$$;
REVOKE ALL ON FUNCTION public.homebound_calendar_check(uuid,text,text,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_calendar_check(uuid,text,text,date,date) TO anon,authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';