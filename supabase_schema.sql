-- ============================================================================
-- MAILLOT BUSINESS MANAGER - SCHEMA POSTGRESQL / SUPABASE PRODUCTION
-- Méthode de valorisation : FIFO strict (verrouillage atomique FOR UPDATE)
-- Permissions : ADMIN (gestion totale) / VENDEUR (ventes + lecture bénéfices)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username text UNIQUE NOT NULL,
    email text UNIQUE NOT NULL,
    full_name text NOT NULL,
    role text NOT NULL DEFAULT 'VENDEUR' CHECK (role IN ('ADMIN', 'VENDEUR')),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.categories (
    code text PRIMARY KEY CHECK (code IN ('SUPPORTEURS', 'PRO', 'PRO_MAX')),
    label text NOT NULL,
    selling_price numeric(12,2) NOT NULL CHECK (selling_price > 0),
    display_order smallint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid REFERENCES public.profiles(id)
);

INSERT INTO public.categories (code, label, selling_price, display_order) VALUES
    ('SUPPORTEURS', 'Supporteurs', 4000.00, 1),
    ('PRO', 'Pro', 6000.00, 2),
    ('PRO_MAX', 'Pro Max', 8000.00, 3)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.purchase_lots (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_tx_id uuid UNIQUE,
    purchase_date date NOT NULL DEFAULT CURRENT_DATE,
    category_code text NOT NULL REFERENCES public.categories(code),
    model_name text NOT NULL DEFAULT 'Standard',
    supplier text,
    initial_qty integer NOT NULL CHECK (initial_qty > 0),
    remaining_qty integer NOT NULL CHECK (remaining_qty >= 0 AND remaining_qty <= initial_qty),
    unit_purchase_price numeric(12,2) NOT NULL CHECK (unit_purchase_price >= 0),
    shipping_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (shipping_cost >= 0),
    other_procurement_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_procurement_cost >= 0),
    merchandise_total numeric(12,2) GENERATED ALWAYS AS (
        ROUND(initial_qty * unit_purchase_price, 2)
    ) STORED,
    total_procurement_cost numeric(12,2) GENERATED ALWAYS AS (
        ROUND((initial_qty * unit_purchase_price) + shipping_cost + other_procurement_cost, 2)
    ) STORED,
    real_unit_cost numeric(12,4) GENERATED ALWAYS AS (
        ROUND(((initial_qty * unit_purchase_price) + shipping_cost + other_procurement_cost) / NULLIF(initial_qty, 0), 4)
    ) STORED,
    created_by uuid NOT NULL REFERENCES public.profiles(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    is_cancelled boolean NOT NULL DEFAULT false,
    cancelled_at timestamptz,
    cancelled_by uuid REFERENCES public.profiles(id),
    cancellation_reason text
);

CREATE INDEX IF NOT EXISTS idx_purchase_lots_fifo
    ON public.purchase_lots (category_code, purchase_date ASC, created_at ASC, id ASC)
    WHERE is_cancelled = false AND remaining_qty > 0;

CREATE INDEX IF NOT EXISTS idx_purchase_lots_date
    ON public.purchase_lots (purchase_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.sales (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_tx_id uuid UNIQUE,
    sold_at timestamptz NOT NULL DEFAULT now(),
    category_code text NOT NULL REFERENCES public.categories(code),
    model_name text,
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_selling_price numeric(12,2) NOT NULL CHECK (unit_selling_price > 0),
    total_amount numeric(12,2) NOT NULL CHECK (total_amount >= 0),
    total_cogs numeric(12,2) NOT NULL CHECK (total_cogs >= 0),
    realized_profit numeric(12,2) NOT NULL,
    sold_by uuid NOT NULL REFERENCES public.profiles(id),
    is_cancelled boolean NOT NULL DEFAULT false,
    cancelled_at timestamptz,
    cancelled_by uuid REFERENCES public.profiles(id),
    cancellation_reason text
);

CREATE INDEX IF NOT EXISTS idx_sales_sold_at ON public.sales (sold_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_sold_by ON public.sales (sold_by);
CREATE INDEX IF NOT EXISTS idx_sales_category ON public.sales (category_code);

CREATE TABLE IF NOT EXISTS public.sale_lot_allocations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
    purchase_lot_id uuid NOT NULL REFERENCES public.purchase_lots(id) ON DELETE RESTRICT,
    quantity integer NOT NULL CHECK (quantity > 0),
    returned_qty integer NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= quantity),
    unit_cost numeric(12,4) NOT NULL CHECK (unit_cost >= 0),
    subtotal_cost numeric(12,2) NOT NULL CHECK (subtotal_cost >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alloc_sale ON public.sale_lot_allocations (sale_id);
CREATE INDEX IF NOT EXISTS idx_alloc_lot ON public.sale_lot_allocations (purchase_lot_id);

CREATE TABLE IF NOT EXISTS public.stock_returns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
    category_code text NOT NULL REFERENCES public.categories(code),
    quantity integer NOT NULL CHECK (quantity > 0),
    refund_amount numeric(12,2) NOT NULL CHECK (refund_amount >= 0),
    cost_restored numeric(12,2) NOT NULL CHECK (cost_restored >= 0),
    profit_impact numeric(12,2) NOT NULL,
    reason text NOT NULL,
    created_by uuid NOT NULL REFERENCES public.profiles(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_returns_sale ON public.stock_returns (sale_id);
CREATE INDEX IF NOT EXISTS idx_returns_date ON public.stock_returns (created_at DESC);

CREATE TABLE IF NOT EXISTS public.expenses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_tx_id uuid UNIQUE,
    expense_date date NOT NULL DEFAULT CURRENT_DATE,
    expense_category text NOT NULL CHECK (expense_category IN ('EXPEDITION', 'TRANSPORT', 'EMBALLAGE', 'AUTRE')),
    expense_scope text NOT NULL CHECK (expense_scope IN ('OPERATING', 'PROCUREMENT_ALLOCATED')),
    purchase_lot_id uuid REFERENCES public.purchase_lots(id),
    description text NOT NULL,
    amount numeric(12,2) NOT NULL CHECK (amount > 0),
    created_by uuid NOT NULL REFERENCES public.profiles(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    is_cancelled boolean NOT NULL DEFAULT false,
    cancelled_at timestamptz,
    cancelled_by uuid REFERENCES public.profiles(id),
    cancellation_reason text,
    CONSTRAINT chk_expense_lot_link CHECK (
        (expense_scope = 'PROCUREMENT_ALLOCATED' AND purchase_lot_id IS NOT NULL)
        OR (expense_scope = 'OPERATING' AND purchase_lot_id IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_expenses_date ON public.expenses (expense_date DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid REFERENCES public.profiles(id),
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid,
    old_data jsonb,
    new_data jsonb,
    reason text
);

CREATE INDEX IF NOT EXISTS idx_audit_created_at ON public.audit_logs (created_at DESC);

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true);
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true AND role = 'ADMIN');
$$;

CREATE OR REPLACE FUNCTION public.enforce_max_five_profiles()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count integer;
BEGIN
    SELECT COUNT(*) INTO v_count FROM public.profiles;
    IF v_count >= 5 THEN
        RAISE EXCEPTION 'MAX_ACCOUNTS_REACHED: Limite stricte de 5 comptes associés atteinte.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_max_five_profiles ON public.profiles;
CREATE TRIGGER trg_enforce_max_five_profiles
BEFORE INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.enforce_max_five_profiles();

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_existing integer;
    v_role text;
    v_username text;
    v_full_name text;
BEGIN
    SELECT COUNT(*) INTO v_existing FROM public.profiles;
    IF v_existing >= 5 THEN
        RAISE EXCEPTION 'MAX_ACCOUNTS_REACHED: Impossible de créer plus de 5 associés.';
    END IF;

    v_role := COALESCE(NULLIF(NEW.raw_user_meta_data->>'role', ''), CASE WHEN v_existing = 0 THEN 'ADMIN' ELSE 'VENDEUR' END);
    IF v_role NOT IN ('ADMIN', 'VENDEUR') THEN v_role := 'VENDEUR'; END IF;

    v_username := COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'username'), ''), split_part(NEW.email, '@', 1));
    v_full_name := COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''), v_username);

    INSERT INTO public.profiles (id, username, email, full_name, role, is_active)
    VALUES (NEW.id, v_username, NEW.email, v_full_name, v_role, true);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

CREATE OR REPLACE FUNCTION public.prevent_audit_tampering()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'AUDIT_IMMUTABLE: Le journal d''audit ne peut être ni modifié ni supprimé.';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_no_update ON public.audit_logs;
CREATE TRIGGER trg_audit_no_update
BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_tampering();

CREATE OR REPLACE FUNCTION public.record_purchase_lot(
    p_purchase_date date,
    p_category_code text,
    p_model_name text,
    p_quantity integer,
    p_unit_purchase_price numeric,
    p_supplier text DEFAULT NULL,
    p_shipping_cost numeric DEFAULT 0,
    p_other_procurement_cost numeric DEFAULT 0,
    p_client_tx_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_existing public.purchase_lots%ROWTYPE;
    v_lot public.purchase_lots%ROWTYPE;
    v_model text;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Seul un administrateur peut enregistrer un achat.';
    END IF;

    IF p_client_tx_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.purchase_lots WHERE client_tx_id = p_client_tx_id;
        IF FOUND THEN
            RETURN jsonb_build_object('status', 'DUPLICATE_IGNORED', 'lot', to_jsonb(v_existing));
        END IF;
    END IF;

    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_QTY: La quantité achetée doit être supérieure à 0.';
    END IF;
    IF p_unit_purchase_price IS NULL OR p_unit_purchase_price < 0 THEN
        RAISE EXCEPTION 'INVALID_PRICE: Le prix d''achat unitaire est invalide.';
    END IF;

    v_model := COALESCE(NULLIF(TRIM(p_model_name), ''), 'Standard');

    INSERT INTO public.purchase_lots (
        client_tx_id, purchase_date, category_code, model_name, supplier,
        initial_qty, remaining_qty, unit_purchase_price, shipping_cost, other_procurement_cost, created_by
    ) VALUES (
        p_client_tx_id, COALESCE(p_purchase_date, CURRENT_DATE), p_category_code, v_model, NULLIF(TRIM(p_supplier), ''),
        p_quantity, p_quantity, ROUND(p_unit_purchase_price, 2), ROUND(COALESCE(p_shipping_cost, 0), 2), ROUND(COALESCE(p_other_procurement_cost, 0), 2), auth.uid()
    ) RETURNING * INTO v_lot;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, new_data, reason)
    VALUES (auth.uid(), 'PURCHASE_CREATED', 'purchase_lots', v_lot.id, to_jsonb(v_lot), 'Enregistrement nouvel achat');

    RETURN jsonb_build_object('status', 'OK', 'lot', to_jsonb(v_lot));
END;
$$;

CREATE OR REPLACE FUNCTION public.record_sale_fifo(
    p_category_code text,
    p_quantity integer,
    p_model_name text DEFAULT NULL,
    p_client_tx_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_existing public.sales%ROWTYPE;
    v_selling_price numeric(12,2);
    v_available integer;
    v_remaining_to_allocate integer;
    v_take integer;
    v_total_cogs numeric(14,4) := 0;
    v_total_amount numeric(12,2);
    v_final_cogs numeric(12,2);
    v_realized_profit numeric(12,2);
    v_sale_id uuid;
    v_sale public.sales%ROWTYPE;
    v_lot RECORD;
    v_filter_model text;
    v_new_cat_stock integer;
    v_new_cat_pot_profit numeric(12,2);
BEGIN
    IF NOT public.is_active_user() THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Compte inactif ou non authentifié.';
    END IF;

    IF p_client_tx_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.sales WHERE client_tx_id = p_client_tx_id;
        IF FOUND THEN
            RETURN jsonb_build_object('status', 'DUPLICATE_IGNORED', 'sale', to_jsonb(v_existing));
        END IF;
    END IF;

    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_QTY: La quantité vendue doit être supérieure à 0.';
    END IF;

    v_filter_model := NULLIF(TRIM(p_model_name), '');
    IF UPPER(COALESCE(v_filter_model, '')) IN ('TOUS', 'ALL') THEN v_filter_model := NULL; END IF;

    SELECT selling_price INTO v_selling_price FROM public.categories WHERE code = p_category_code FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_CATEGORY: Catégorie inconnue.'; END IF;

    SELECT COALESCE(SUM(remaining_qty), 0) INTO v_available
    FROM public.purchase_lots
    WHERE category_code = p_category_code AND is_cancelled = false AND remaining_qty > 0
      AND (v_filter_model IS NULL OR LOWER(model_name) = LOWER(v_filter_model));

    IF v_available < p_quantity THEN
        RAISE EXCEPTION 'STOCK_INSUFFICIENT: Stock disponible (%) insuffisant pour vendre % maillot(s) (%).',
            v_available, p_quantity, COALESCE(v_filter_model, p_category_code);
    END IF;

    v_total_amount := ROUND(p_quantity * v_selling_price, 2);

    INSERT INTO public.sales (
        client_tx_id, category_code, model_name, quantity, unit_selling_price, total_amount, total_cogs, realized_profit, sold_by
    ) VALUES (
        p_client_tx_id, p_category_code, v_filter_model, p_quantity, v_selling_price, v_total_amount, 0, 0, auth.uid()
    ) RETURNING id INTO v_sale_id;

    v_remaining_to_allocate := p_quantity;

    FOR v_lot IN
        SELECT id, remaining_qty, real_unit_cost
        FROM public.purchase_lots
        WHERE category_code = p_category_code AND is_cancelled = false AND remaining_qty > 0
          AND (v_filter_model IS NULL OR LOWER(model_name) = LOWER(v_filter_model))
        ORDER BY purchase_date ASC, created_at ASC, id ASC
        FOR UPDATE
    LOOP
        EXIT WHEN v_remaining_to_allocate <= 0;
        v_take := LEAST(v_lot.remaining_qty, v_remaining_to_allocate);

        UPDATE public.purchase_lots SET remaining_qty = remaining_qty - v_take WHERE id = v_lot.id;

        INSERT INTO public.sale_lot_allocations (sale_id, purchase_lot_id, quantity, unit_cost, subtotal_cost)
        VALUES (v_sale_id, v_lot.id, v_take, v_lot.real_unit_cost, ROUND(v_take * v_lot.real_unit_cost, 2));

        v_total_cogs := v_total_cogs + (v_take * v_lot.real_unit_cost);
        v_remaining_to_allocate := v_remaining_to_allocate - v_take;
    END LOOP;

    IF v_remaining_to_allocate > 0 THEN
        RAISE EXCEPTION 'CONCURRENCY_ERROR: Échec de l''allocation FIFO.';
    END IF;

    v_final_cogs := ROUND(v_total_cogs, 2);
    v_realized_profit := ROUND(v_total_amount - v_final_cogs, 2);

    UPDATE public.sales SET total_cogs = v_final_cogs, realized_profit = v_realized_profit
    WHERE id = v_sale_id RETURNING * INTO v_sale;

    SELECT COALESCE(SUM(remaining_qty), 0), COALESCE(ROUND(SUM(remaining_qty * (v_selling_price - real_unit_cost)), 2), 0)
    INTO v_new_cat_stock, v_new_cat_pot_profit
    FROM public.purchase_lots WHERE category_code = p_category_code AND is_cancelled = false;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, new_data, reason)
    VALUES (auth.uid(), 'SALE_CREATED', 'sales', v_sale.id, to_jsonb(v_sale), 'Vente magasin enregistrée (FIFO)');

    RETURN jsonb_build_object(
        'status', 'OK',
        'sale', to_jsonb(v_sale),
        'new_category_stock', v_new_cat_stock,
        'new_category_potential_profit', v_new_cat_pot_profit
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_sale(p_sale_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_sale public.sales%ROWTYPE;
    v_alloc RECORD;
    v_has_returns boolean;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;
    IF TRIM(COALESCE(p_reason, '')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED: Un motif est obligatoire.'; END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: Vente introuvable.'; END IF;
    IF v_sale.is_cancelled THEN RAISE EXCEPTION 'ALREADY_CANCELLED: Vente déjà annulée.'; END IF;

    SELECT EXISTS (SELECT 1 FROM public.stock_returns WHERE sale_id = p_sale_id) INTO v_has_returns;
    IF v_has_returns THEN RAISE EXCEPTION 'HAS_RETURNS: Utilisez le module Retour pour les unités restantes.'; END IF;

    PERFORM 1 FROM public.categories WHERE code = v_sale.category_code FOR UPDATE;

    FOR v_alloc IN SELECT purchase_lot_id, quantity FROM public.sale_lot_allocations WHERE sale_id = p_sale_id LOOP
        UPDATE public.purchase_lots SET remaining_qty = remaining_qty + v_alloc.quantity WHERE id = v_alloc.purchase_lot_id;
    END LOOP;

    UPDATE public.sales SET is_cancelled = true, cancelled_at = now(), cancelled_by = auth.uid(), cancellation_reason = TRIM(p_reason) WHERE id = p_sale_id;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, old_data, new_data, reason)
    VALUES (auth.uid(), 'SALE_CANCELLED', 'sales', p_sale_id, to_jsonb(v_sale), jsonb_build_object('is_cancelled', true, 'reason', TRIM(p_reason)), TRIM(p_reason));

    RETURN jsonb_build_object('status', 'OK', 'sale_id', p_sale_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_stock_return(p_sale_id uuid, p_quantity integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_sale public.sales%ROWTYPE;
    v_already_returned integer;
    v_remaining_to_restore integer;
    v_alloc RECORD;
    v_restore integer;
    v_cost_restored numeric(14,4) := 0;
    v_refund numeric(12,2);
    v_profit_impact numeric(12,2);
    v_ret public.stock_returns%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;
    IF p_quantity IS NULL OR p_quantity <= 0 THEN RAISE EXCEPTION 'INVALID_QTY: Quantité invalide.'; END IF;
    IF TRIM(COALESCE(p_reason, '')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED: Un motif est obligatoire.'; END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND OR v_sale.is_cancelled THEN RAISE EXCEPTION 'INVALID_SALE: Vente introuvable ou annulée.'; END IF;

    PERFORM 1 FROM public.categories WHERE code = v_sale.category_code FOR UPDATE;

    SELECT COALESCE(SUM(quantity), 0) INTO v_already_returned FROM public.stock_returns WHERE sale_id = p_sale_id;
    IF v_already_returned + p_quantity > v_sale.quantity THEN
        RAISE EXCEPTION 'RETURN_EXCEEDS_SALE: Quantité maximale retournable : %.', (v_sale.quantity - v_already_returned);
    END IF;

    v_remaining_to_restore := p_quantity;
    FOR v_alloc IN
        SELECT id, purchase_lot_id, quantity, returned_qty, unit_cost
        FROM public.sale_lot_allocations
        WHERE sale_id = p_sale_id AND (quantity - returned_qty) > 0
        ORDER BY created_at DESC, id DESC FOR UPDATE
    LOOP
        EXIT WHEN v_remaining_to_restore <= 0;
        v_restore := LEAST(v_alloc.quantity - v_alloc.returned_qty, v_remaining_to_restore);

        UPDATE public.sale_lot_allocations SET returned_qty = returned_qty + v_restore WHERE id = v_alloc.id;
        UPDATE public.purchase_lots SET remaining_qty = remaining_qty + v_restore WHERE id = v_alloc.purchase_lot_id;

        v_cost_restored := v_cost_restored + (v_restore * v_alloc.unit_cost);
        v_remaining_to_restore := v_remaining_to_restore - v_restore;
    END LOOP;

    v_refund := ROUND(p_quantity * v_sale.unit_selling_price, 2);
    v_profit_impact := ROUND(v_refund - ROUND(v_cost_restored, 2), 2);

    INSERT INTO public.stock_returns (sale_id, category_code, quantity, refund_amount, cost_restored, profit_impact, reason, created_by)
    VALUES (p_sale_id, v_sale.category_code, p_quantity, v_refund, ROUND(v_cost_restored, 2), v_profit_impact, TRIM(p_reason), auth.uid())
    RETURNING * INTO v_ret;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, new_data, reason)
    VALUES (auth.uid(), 'STOCK_RETURN', 'stock_returns', v_ret.id, to_jsonb(v_ret), TRIM(p_reason));

    RETURN jsonb_build_object('status', 'OK', 'return', to_jsonb(v_ret));
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_purchase_lot(p_lot_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_lot public.purchase_lots%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;
    IF TRIM(COALESCE(p_reason, '')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED: Un motif est obligatoire.'; END IF;

    SELECT * INTO v_lot FROM public.purchase_lots WHERE id = p_lot_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: Lot introuvable.'; END IF;
    IF v_lot.is_cancelled THEN RAISE EXCEPTION 'ALREADY_CANCELLED: Lot déjà annulé.'; END IF;
    IF v_lot.remaining_qty <> v_lot.initial_qty THEN RAISE EXCEPTION 'LOT_ALREADY_USED: Lot déjà partiellement vendu.'; END IF;

    UPDATE public.purchase_lots SET is_cancelled = true, remaining_qty = 0, cancelled_at = now(), cancelled_by = auth.uid(), cancellation_reason = TRIM(p_reason) WHERE id = p_lot_id;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, old_data, new_data, reason)
    VALUES (auth.uid(), 'PURCHASE_CANCELLED', 'purchase_lots', p_lot_id, to_jsonb(v_lot), jsonb_build_object('is_cancelled', true), TRIM(p_reason));

    RETURN jsonb_build_object('status', 'OK', 'lot_id', p_lot_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_expense(
    p_expense_date date,
    p_expense_category text,
    p_expense_scope text,
    p_description text,
    p_amount numeric,
    p_purchase_lot_id uuid DEFAULT NULL,
    p_client_tx_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_existing public.expenses%ROWTYPE;
    v_lot public.purchase_lots%ROWTYPE;
    v_exp public.expenses%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;

    IF p_client_tx_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.expenses WHERE client_tx_id = p_client_tx_id;
        IF FOUND THEN RETURN jsonb_build_object('status', 'DUPLICATE_IGNORED', 'expense', to_jsonb(v_existing)); END IF;
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT: Montant positif requis.'; END IF;

    IF p_expense_scope = 'PROCUREMENT_ALLOCATED' THEN
        IF p_purchase_lot_id IS NULL THEN RAISE EXCEPTION 'LOT_REQUIRED: Lot cible requis.'; END IF;
        SELECT * INTO v_lot FROM public.purchase_lots WHERE id = p_purchase_lot_id FOR UPDATE;
        IF NOT FOUND OR v_lot.is_cancelled THEN RAISE EXCEPTION 'INVALID_LOT: Lot introuvable ou annulé.'; END IF;
        IF v_lot.remaining_qty <> v_lot.initial_qty THEN RAISE EXCEPTION 'LOT_PARTIALLY_SOLD: Enregistrez ce frais en charge d''exploitation.'; END IF;

        IF p_expense_category = 'EXPEDITION' THEN
            UPDATE public.purchase_lots SET shipping_cost = shipping_cost + ROUND(p_amount, 2) WHERE id = p_purchase_lot_id;
        ELSE
            UPDATE public.purchase_lots SET other_procurement_cost = other_procurement_cost + ROUND(p_amount, 2) WHERE id = p_purchase_lot_id;
        END IF;
    END IF;

    INSERT INTO public.expenses (client_tx_id, expense_date, expense_category, expense_scope, purchase_lot_id, description, amount, created_by)
    VALUES (p_client_tx_id, COALESCE(p_expense_date, CURRENT_DATE), p_expense_category, p_expense_scope, CASE WHEN p_expense_scope = 'PROCUREMENT_ALLOCATED' THEN p_purchase_lot_id ELSE NULL END, TRIM(p_description), ROUND(p_amount, 2), auth.uid())
    RETURNING * INTO v_exp;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, new_data, reason)
    VALUES (auth.uid(), 'EXPENSE_CREATED', 'expenses', v_exp.id, to_jsonb(v_exp), TRIM(p_description));

    RETURN jsonb_build_object('status', 'OK', 'expense', to_jsonb(v_exp));
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_expense(p_expense_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_exp public.expenses%ROWTYPE;
    v_lot public.purchase_lots%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;
    IF TRIM(COALESCE(p_reason, '')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED: Un motif est obligatoire.'; END IF;

    SELECT * INTO v_exp FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
    IF NOT FOUND OR v_exp.is_cancelled THEN RAISE EXCEPTION 'INVALID_EXPENSE: Dépense introuvable ou annulée.'; END IF;

    IF v_exp.expense_scope = 'PROCUREMENT_ALLOCATED' AND v_exp.purchase_lot_id IS NOT NULL THEN
        SELECT * INTO v_lot FROM public.purchase_lots WHERE id = v_exp.purchase_lot_id FOR UPDATE;
        IF v_lot.remaining_qty <> v_lot.initial_qty THEN RAISE EXCEPTION 'LOT_USED: Le lot lié a déjà été vendu.'; END IF;
        IF v_exp.expense_category = 'EXPEDITION' THEN
            UPDATE public.purchase_lots SET shipping_cost = GREATEST(0, shipping_cost - v_exp.amount) WHERE id = v_exp.purchase_lot_id;
        ELSE
            UPDATE public.purchase_lots SET other_procurement_cost = GREATEST(0, other_procurement_cost - v_exp.amount) WHERE id = v_exp.purchase_lot_id;
        END IF;
    END IF;

    UPDATE public.expenses SET is_cancelled = true, cancelled_at = now(), cancelled_by = auth.uid(), cancellation_reason = TRIM(p_reason) WHERE id = p_expense_id;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, old_data, new_data, reason)
    VALUES (auth.uid(), 'EXPENSE_CANCELLED', 'expenses', p_expense_id, to_jsonb(v_exp), jsonb_build_object('is_cancelled', true), TRIM(p_reason));

    RETURN jsonb_build_object('status', 'OK');
END;
$$;

CREATE OR REPLACE FUNCTION public.update_category_price(p_category_code text, p_new_price numeric, p_reason text DEFAULT 'Mise à jour tarifaire')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_old public.categories%ROWTYPE;
    v_new public.categories%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;
    IF p_new_price IS NULL OR p_new_price <= 0 THEN RAISE EXCEPTION 'INVALID_PRICE: Prix positif requis.'; END IF;

    SELECT * INTO v_old FROM public.categories WHERE code = p_category_code FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: Catégorie introuvable.'; END IF;

    UPDATE public.categories SET selling_price = ROUND(p_new_price, 2), updated_at = now(), updated_by = auth.uid()
    WHERE code = p_category_code RETURNING * INTO v_new;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, old_data, new_data, reason)
    VALUES (auth.uid(), 'PRICE_UPDATED', 'categories', NULL, to_jsonb(v_old), to_jsonb(v_new), COALESCE(NULLIF(TRIM(p_reason), ''), 'Mise à jour tarifaire'));

    RETURN jsonb_build_object('status', 'OK', 'category', to_jsonb(v_new));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_profile(p_profile_id uuid, p_full_name text, p_role text, p_is_active boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_old public.profiles%ROWTYPE;
    v_new public.profiles%ROWTYPE;
    v_admin_count integer;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'UNAUTHORIZED: Accès administrateur requis.'; END IF;
    IF p_role NOT IN ('ADMIN', 'VENDEUR') THEN RAISE EXCEPTION 'INVALID_ROLE: Rôle invalide.'; END IF;

    SELECT * INTO v_old FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: Associé introuvable.'; END IF;

    IF v_old.role = 'ADMIN' AND (p_role <> 'ADMIN' OR p_is_active = false) THEN
        SELECT COUNT(*) INTO v_admin_count FROM public.profiles WHERE role = 'ADMIN' AND is_active = true AND id <> p_profile_id;
        IF v_admin_count < 1 THEN RAISE EXCEPTION 'LAST_ADMIN: Impossible de retirer le dernier administrateur actif.'; END IF;
    END IF;

    UPDATE public.profiles SET full_name = TRIM(p_full_name), role = p_role, is_active = p_is_active, updated_at = now()
    WHERE id = p_profile_id RETURNING * INTO v_new;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, old_data, new_data, reason)
    VALUES (auth.uid(), 'PROFILE_UPDATED', 'profiles', p_profile_id, to_jsonb(v_old), to_jsonb(v_new), 'Modification compte associé');

    RETURN jsonb_build_object('status', 'OK', 'profile', to_jsonb(v_new));
END;
$$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_lot_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "profiles_select_active" ON public.profiles FOR SELECT USING (public.is_active_user());
CREATE POLICY "categories_select_active" ON public.categories FOR SELECT USING (public.is_active_user());
CREATE POLICY "purchase_lots_select_active" ON public.purchase_lots FOR SELECT USING (public.is_active_user());
CREATE POLICY "sales_select_active" ON public.sales FOR SELECT USING (public.is_active_user());
CREATE POLICY "allocations_select_active" ON public.sale_lot_allocations FOR SELECT USING (public.is_active_user());
CREATE POLICY "returns_select_active" ON public.stock_returns FOR SELECT USING (public.is_active_user());
CREATE POLICY "expenses_select_active" ON public.expenses FOR SELECT USING (public.is_active_user());
CREATE POLICY "audit_select_active" ON public.audit_logs FOR SELECT USING (public.is_active_user());

REVOKE INSERT, UPDATE, DELETE ON public.profiles, public.categories, public.purchase_lots,
    public.sales, public.sale_lot_allocations, public.stock_returns, public.expenses, public.audit_logs FROM anon, authenticated;

GRANT SELECT ON public.profiles, public.categories, public.purchase_lots,
    public.sales, public.sale_lot_allocations, public.stock_returns, public.expenses, public.audit_logs TO authenticated;

GRANT EXECUTE ON FUNCTION public.record_purchase_lot(date, text, text, integer, numeric, text, numeric, numeric, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_sale_fifo(text, integer, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_sale(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_stock_return(uuid, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_purchase_lot(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_expense(date, text, text, text, numeric, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_expense(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_category_price(text, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_profile(uuid, text, text, boolean) TO authenticated;

DO $$
DECLARE
    v_tbl text;
    v_tables text[] := ARRAY['profiles', 'categories', 'purchase_lots', 'sales', 'sale_lot_allocations', 'stock_returns', 'expenses', 'audit_logs'];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = v_tbl) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
        END IF;
    END LOOP;
END $$;
