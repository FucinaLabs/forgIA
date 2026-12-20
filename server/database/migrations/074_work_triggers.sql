CREATE TRIGGER index_recovery AFTER INSERT OR UPDATE OF id,state,updated_at OR DELETE
  ON forgia_implementation FOR EACH ROW EXECUTE FUNCTION public.forgia_index_work();
CREATE TRIGGER index_interview AFTER INSERT OR UPDATE OF id OR DELETE
  ON forgia_interview FOR EACH ROW EXECUTE FUNCTION public.forgia_index_work();
DO $$
DECLARE org uuid; rel text;
BEGIN
  SELECT id INTO STRICT org FROM public.forgia_organization WHERE schema_name=current_schema();
  INSERT INTO public.forgia_recovery_due
  SELECT org,id,state='pushing',updated_at+CASE WHEN state='pushing' THEN interval '15 minutes' ELSE interval '2 minutes' END
    FROM forgia_implementation WHERE state IN ('queued','pushing');
  INSERT INTO public.forgia_interview_locator SELECT org,id FROM forgia_interview;
  IF EXISTS(SELECT FROM forgia_instance) THEN
    INSERT INTO public.forgia_housekeeping(organization_id) VALUES(org) ON CONFLICT DO NOTHING;
  END IF;
  FOREACH rel IN ARRAY ARRAY['forgia_implementation','forgia_implementation_cleanup','forgia_interview',
      'forgia_interview_session_cleanup','forgia_invitation','forgia_ai_login','forgia_jira_oauth_login',
      'forgia_audit','forgia_project_knowledge','forgia_organization_knowledge','forgia_smtp_settings',
      'forgia_ticketing_credential','forgia_ai_connection','forgia_repository'] LOOP
    EXECUTE format('CREATE TRIGGER wake_cleanup AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION public.forgia_wake_cleanup()',rel);
  END LOOP;
END $$;
