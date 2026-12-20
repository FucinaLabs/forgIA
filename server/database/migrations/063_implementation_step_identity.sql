-- Installation-wide, never cycle or recycle an identity after rollback.
CREATE SEQUENCE public.forgia_implementation_step_identity AS integer
  MINVALUE 2000 START WITH 2000 MAXVALUE 2147483647 NO CYCLE;
