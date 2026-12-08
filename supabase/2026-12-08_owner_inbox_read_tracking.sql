-- HOMEBOUND: owner inbox student names + durable unread-message counts.
-- One-time migration. Apply AFTER schema.sql / 2026-11-27_reservation_workflow.sql.
-- Existing conversations have no historical owner-read field. At migration time,
-- their existing student messages are treated as the starting (seen) baseline.
-- Only NEW student messages after this migration are counted reliably.
BEGIN;

ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS owner_last_read_at timestamptz;

-- One-time baseline: do not inflate the new unread badge with old chat history.
UPDATE public.chat_conversations AS c
SET owner_last_read_at = COALESCE((
    SELECT MAX(m.created_at)
    FROM public.chat_messages AS m
    WHERE m.conversation_id = c.id AND m.sender = 'student'
), c.created_at)
WHERE c.owner_last_read_at IS NULL;

CREATE INDEX IF NOT EXISTS homebound_chat_student_unread_idx
  ON public.chat_messages(conversation_id,created_at DESC)
  WHERE sender = 'student';

CREATE OR REPLACE FUNCTION public.homebound_owner_chat_inbox()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_data jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.landlords AS ld WHERE ld.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Owner sign-in required.';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id',c.id,
      'listing_id',c.listing_id,
      'listing_title',l.title,
      'student_name',COALESCE(
        NULLIF(BTRIM(t.tenant_name),''),
        NULLIF(BTRIM(a.student_name),''),
        NULLIF(BTRIM(h.student_name),'')
      ),
      'created_at',c.created_at,
      'updated_at',c.updated_at,
      'unread_count',(
         SELECT COUNT(*)
         FROM public.chat_messages AS m
         WHERE m.conversation_id=c.id AND m.sender='student'
           AND (c.owner_last_read_at IS NULL OR m.created_at > c.owner_last_read_at)
      )
  ) ORDER BY c.updated_at DESC,c.id), '[]'::jsonb)
  INTO v_data
  FROM public.chat_conversations AS c
  JOIN public.listings AS l ON l.id=c.listing_id
  LEFT JOIN LATERAL (
      SELECT h0.student_name,h0.student_email
      FROM public.hold_requests AS h0
      WHERE h0.chat_conversation_id=c.id
      ORDER BY h0.created_at DESC,h0.id DESC LIMIT 1
  ) AS h ON true
  LEFT JOIN LATERAL (
      SELECT a0.student_name,a0.student_email
      FROM public.advance_reservations AS a0
      WHERE a0.conversation_id=c.id
      ORDER BY a0.created_at DESC,a0.id DESC LIMIT 1
  ) AS a ON true
  LEFT JOIN LATERAL (
      SELECT t0.tenant_name
      FROM public.tenancies AS t0
      WHERE t0.listing_id=c.listing_id
        AND LOWER(t0.tenant_email)=LOWER(COALESCE(a.student_email,h.student_email))
      ORDER BY CASE WHEN t0.status='Active' THEN 0 ELSE 1 END,
               t0.created_at DESC,t0.id DESC LIMIT 1
  ) AS t ON true
  WHERE c.owner_id=auth.uid();

  RETURN v_data;
END;
$$;

CREATE OR REPLACE FUNCTION public.homebound_owner_mark_chat_read(
  p_conversation_id uuid,
  p_last_visible_student_message_id uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_seen_at timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.landlords AS ld WHERE ld.user_id=auth.uid()
  ) THEN
    RAISE EXCEPTION 'Owner sign-in required.';
  END IF;
  -- The caller can mark only an owner-accessible conversation, and only up to a
  -- particular student message actually returned to the owner UI.
  SELECT m.created_at INTO v_seen_at
  FROM public.chat_messages AS m
  JOIN public.chat_conversations AS c ON c.id=m.conversation_id
  WHERE c.id=p_conversation_id AND c.owner_id=auth.uid()
    AND m.id=p_last_visible_student_message_id AND m.sender='student';
  IF v_seen_at IS NULL THEN RAISE EXCEPTION 'Message not found in your conversation.'; END IF;

  UPDATE public.chat_conversations AS c
     SET owner_last_read_at=GREATEST(
       COALESCE(c.owner_last_read_at,'-infinity'::timestamptz),v_seen_at)
   WHERE c.id=p_conversation_id AND c.owner_id=auth.uid();
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.homebound_owner_chat_inbox() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_owner_chat_inbox() TO authenticated;
REVOKE ALL ON FUNCTION public.homebound_owner_mark_chat_read(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.homebound_owner_mark_chat_read(uuid,uuid) TO authenticated;
COMMIT;