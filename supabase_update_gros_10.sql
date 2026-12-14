-- ============================================================================
-- MISE A JOUR COMMANDE DE GROS : -10% AUTOMATIQUE A PARTIR DE 15 MAILLOTS
-- Script non destructif (conserve 100% des comptes, stocks et ventes existants)
-- ============================================================================

ALTER TABLE public.sales
    ADD COLUMN IF NOT EXISTS base_unit_price numeric(12,2),
    ADD COLUMN IF NOT EXISTS discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
    ADD COLUMN IF NOT EXISTS discount_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0);

UPDATE public.sales
SET base_unit_price = unit_selling_price
WHERE base_unit_price IS NULL;

CREATE OR REPLACE FUNCTION public.record_sale_fifo(
    p_category_code text,
    p_quantity integer,
    p_model_name text DEFAULT NULL,
    p_client_tx_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_existing public.sales%ROWTYPE;
    v_base_price numeric(12,2);
    v_discount_percent numeric(5,2) := 0;
    v_applied_unit_price numeric(12,2);
    v_gross_amount numeric(12,2);
    v_discount_amount numeric(12,2) := 0;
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
    v_audit_reason text;
BEGIN
    IF NOT public.is_active_user() THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Compte inactif ou non authentifie.';
    END IF;

    IF p_client_tx_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.sales WHERE client_tx_id = p_client_tx_id;
        IF FOUND THEN
            RETURN jsonb_build_object('status', 'DUPLICATE_IGNORED', 'sale', to_jsonb(v_existing));
        END IF;
    END IF;

    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_QTY: La quantite vendue doit etre superieure a 0.';
    END IF;

    v_filter_model := NULLIF(TRIM(p_model_name), '');
    IF UPPER(COALESCE(v_filter_model, '')) IN ('TOUS', 'ALL') THEN
        v_filter_model := NULL;
    END IF;

    SELECT selling_price INTO v_base_price
    FROM public.categories
    WHERE code = p_category_code
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_CATEGORY: Categorie inconnue.';
    END IF;

    SELECT COALESCE(SUM(remaining_qty), 0) INTO v_available
    FROM public.purchase_lots
    WHERE category_code = p_category_code
      AND is_cancelled = false
      AND remaining_qty > 0
      AND (v_filter_model IS NULL OR LOWER(model_name) = LOWER(v_filter_model));

    IF v_available < p_quantity THEN
        RAISE EXCEPTION 'STOCK_INSUFFICIENT: Stock disponible (%) insuffisant pour vendre % maillot(s) (%).',
            v_available, p_quantity, COALESCE(v_filter_model, p_category_code);
    END IF;

    -- Regle commande de gros : reduction automatique de 10% a partir de 15 maillots
    IF p_quantity >= 15 THEN
        v_discount_percent := 10.00;
    ELSE
        v_discount_percent := 0.00;
    END IF;

    v_applied_unit_price := ROUND(v_base_price * (1 - (v_discount_percent / 100.0)), 2);
    v_gross_amount := ROUND(p_quantity * v_base_price, 2);
    v_total_amount := ROUND(p_quantity * v_applied_unit_price, 2);
    v_discount_amount := ROUND(v_gross_amount - v_total_amount, 2);

    INSERT INTO public.sales (
        client_tx_id, category_code, model_name, quantity,
        base_unit_price, discount_percent, discount_amount,
        unit_selling_price, total_amount, total_cogs, realized_profit, sold_by
    ) VALUES (
        p_client_tx_id, p_category_code, v_filter_model, p_quantity,
        v_base_price, v_discount_percent, v_discount_amount,
        v_applied_unit_price, v_total_amount, 0, 0, auth.uid()
    ) RETURNING id INTO v_sale_id;

    v_remaining_to_allocate := p_quantity;

    FOR v_lot IN
        SELECT id, remaining_qty, real_unit_cost
        FROM public.purchase_lots
        WHERE category_code = p_category_code
          AND is_cancelled = false
          AND remaining_qty > 0
          AND (v_filter_model IS NULL OR LOWER(model_name) = LOWER(v_filter_model))
        ORDER BY purchase_date ASC, created_at ASC, id ASC
        FOR UPDATE
    LOOP
        EXIT WHEN v_remaining_to_allocate <= 0;
        v_take := LEAST(v_lot.remaining_qty, v_remaining_to_allocate);

        UPDATE public.purchase_lots
        SET remaining_qty = remaining_qty - v_take
        WHERE id = v_lot.id;

        INSERT INTO public.sale_lot_allocations (sale_id, purchase_lot_id, quantity, unit_cost, subtotal_cost)
        VALUES (v_sale_id, v_lot.id, v_take, v_lot.real_unit_cost, ROUND(v_take * v_lot.real_unit_cost, 2));

        v_total_cogs := v_total_cogs + (v_take * v_lot.real_unit_cost);
        v_remaining_to_allocate := v_remaining_to_allocate - v_take;
    END LOOP;

    IF v_remaining_to_allocate > 0 THEN
        RAISE EXCEPTION 'CONCURRENCY_ERROR: Echec allocation FIFO.';
    END IF;

    v_final_cogs := ROUND(v_total_cogs, 2);
    v_realized_profit := ROUND(v_total_amount - v_final_cogs, 2);

    UPDATE public.sales
    SET total_cogs = v_final_cogs, realized_profit = v_realized_profit
    WHERE id = v_sale_id
    RETURNING * INTO v_sale;

    SELECT
        COALESCE(SUM(remaining_qty), 0),
        COALESCE(ROUND(SUM(remaining_qty * (v_base_price - real_unit_cost)), 2), 0)
    INTO v_new_cat_stock, v_new_cat_pot_profit
    FROM public.purchase_lots
    WHERE category_code = p_category_code AND is_cancelled = false;

    v_audit_reason := CASE
        WHEN v_discount_percent > 0 THEN 'Vente gros (-10%, >= 15 maillots) enregistree (FIFO)'
        ELSE 'Vente magasin enregistree (FIFO)'
    END;

    INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, new_data, reason)
    VALUES (auth.uid(), 'SALE_CREATED', 'sales', v_sale.id, to_jsonb(v_sale), v_audit_reason);

    RETURN jsonb_build_object(
        'status', 'OK',
        'sale', to_jsonb(v_sale),
        'new_category_stock', v_new_cat_stock,
        'new_category_potential_profit', v_new_cat_pot_profit
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_sale_fifo(text, integer, text, uuid) TO authenticated;
