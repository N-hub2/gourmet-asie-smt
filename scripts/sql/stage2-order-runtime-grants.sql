-- REVIEW ONLY. Do not execute until the owner separately approves migration/grants.
-- Run as the schema owner, only after 0001_stage2_order_core on the approved DB.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'gourmet_asie_dev' THEN
    RAISE EXCEPTION 'Base de développement attendue';
  END IF;
  IF current_user <> 'gourmet_asie_migrator' THEN
    RAISE EXCEPTION 'Rôle de migration attendu';
  END IF;
  IF to_regprocedure('public.guard_order_status()') IS NULL OR to_regprocedure('public.guard_order_items()') IS NULL THEN
    RAISE EXCEPTION 'Migration préalable requise';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gourmet_asie_app'
      AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
    OR pg_has_role('gourmet_asie_app','gourmet_asie_migrator','MEMBER')
    OR has_schema_privilege('gourmet_asie_app','public','CREATE')
    OR has_database_privilege('gourmet_asie_app',current_database(),'CREATE')
    OR has_database_privilege('gourmet_asie_app',current_database(),'TEMP') THEN
    RAISE EXCEPTION 'Privilèges runtime inattendus';
  END IF;
  IF has_table_privilege('gourmet_asie_app','public.orders','UPDATE')
     OR has_table_privilege('gourmet_asie_app','public.orders','DELETE')
     OR has_table_privilege('gourmet_asie_app','public.table_visits','UPDATE')
     OR has_table_privilege('gourmet_asie_app','public.table_visits','DELETE')
     OR has_any_column_privilege('gourmet_asie_app','public.order_items','UPDATE')
     OR has_table_privilege('gourmet_asie_app','public.order_items','DELETE')
     OR has_any_column_privilege('gourmet_asie_app','public.order_status_history','UPDATE')
     OR has_table_privilege('gourmet_asie_app','public.order_status_history','DELETE') THEN
    RAISE EXCEPTION 'Privilèges de modification historique inattendus';
  END IF;
END;
$$;
GRANT USAGE ON TYPE public.order_status TO gourmet_asie_app;
GRANT SELECT, INSERT ON public.table_visits, public.orders, public.order_items, public.order_status_history TO gourmet_asie_app;
GRANT UPDATE (closed_at, closed_by, updated_at) ON public.table_visits TO gourmet_asie_app;
GRANT UPDATE (status, version, submitted_at, updated_at) ON public.orders TO gourmet_asie_app;
-- Required by trigger execution; the function remains SECURITY INVOKER.
GRANT EXECUTE ON FUNCTION public.guard_order_items() TO gourmet_asie_app;
GRANT EXECUTE ON FUNCTION public.guard_order_status() TO gourmet_asie_app;
-- Preserve SELECT/INSERT-only item/history access; no runtime DDL or migration access.
COMMIT;
