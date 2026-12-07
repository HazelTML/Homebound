-- Homebound: preserve visibility of the entire student/owner message history.
-- Existing chat rows remain untouched; this only removes the previous 200-message
-- read limit from the token-scoped student RPC. Apply once in Supabase SQL Editor.
-- Owner messages are paginated by the accompanying updated supabase-service.js.
BEGIN;
CREATE OR REPLACE FUNCTION public.homebound_student_messages(p_id uuid,p_token uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',m.id,'sender',m.sender,'body',m.body,'created_at',m.created_at
    ) ORDER BY m.created_at,m.id),'[]'::jsonb)
    FROM public.chat_conversations c
    JOIN public.chat_messages m ON m.conversation_id=c.id
    WHERE c.id=p_id AND c.student_token=p_token;
$$;
REVOKE ALL ON FUNCTION public.homebound_student_messages(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.homebound_student_messages(uuid,uuid) TO anon,authenticated;
COMMIT;