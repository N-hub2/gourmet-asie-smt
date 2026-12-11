ALTER TABLE "order_status_history" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "client_request_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "request_hash" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "table_visits" ADD COLUMN "closed_by" uuid;--> statement-breakpoint
ALTER TABLE "table_visits" ADD CONSTRAINT "table_visits_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_actor_request_unique" UNIQUE("created_by","client_request_id");--> statement-breakpoint
-- Enforce new writes without rejecting or rewriting legacy test rows.
ALTER TABLE "order_items" ADD CONSTRAINT "item_quantity_maximum" CHECK ("order_items"."quantity" <= 30) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_request_pair" CHECK (("orders"."client_request_id" is null and "orders"."request_hash" is null) or ("orders"."client_request_id" is not null and "orders"."request_hash" is not null and "orders"."request_hash" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_version_positive" CHECK ("orders"."version" > 0);
--> statement-breakpoint
-- SECURITY INVOKER, fixed schema references; no elevated execution context.
CREATE FUNCTION public.guard_order_items() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_id uuid;
  parent_status public.order_status;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'Modification de la commande interdite' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN parent_id := OLD.order_id; ELSE parent_id := NEW.order_id; END IF;
  SELECT status INTO parent_status FROM public.orders WHERE id = parent_id FOR UPDATE;
  IF NOT FOUND OR parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Les articles envoyés sont immuables' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND (SELECT count(*) FROM public.order_items WHERE order_id = parent_id) >= 30 THEN
    RAISE EXCEPTION 'Trente lignes au maximum' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER order_items_guard BEFORE INSERT OR UPDATE OR DELETE ON public.order_items
FOR EACH ROW EXECUTE FUNCTION public.guard_order_items();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_order_items() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_order_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.visit_id IS DISTINCT FROM OLD.visit_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id OR NEW.request_hash IS DISTINCT FROM OLD.request_hash THEN
    RAISE EXCEPTION 'Identité de commande immuable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'DRAFT' AND NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'Date d’envoi immuable' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'DRAFT' AND NEW.status = 'SUBMITTED')
      OR (OLD.status = 'SUBMITTED' AND NEW.status IN ('PREPARING','CANCELLED'))
      OR (OLD.status = 'PREPARING' AND NEW.status IN ('READY','CANCELLED'))
      OR (OLD.status = 'READY' AND NEW.status IN ('SERVED','CANCELLED'))) THEN
      RAISE EXCEPTION 'Transition interdite' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'DRAFT' THEN
      IF NEW.version IS DISTINCT FROM OLD.version THEN
        RAISE EXCEPTION 'Version initiale immuable' USING ERRCODE = '23514';
      END IF;
      IF NEW.submitted_at IS NULL OR (SELECT count(*) FROM public.order_items WHERE order_id = OLD.id) NOT BETWEEN 1 AND 30 THEN
        RAISE EXCEPTION 'Articles ou date d’envoi invalides' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
      RAISE EXCEPTION 'Version de commande invalide' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.version IS DISTINCT FROM OLD.version THEN
    RAISE EXCEPTION 'Version sans transition interdite' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER order_status_guard BEFORE UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.guard_order_status();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_order_status() FROM PUBLIC;
