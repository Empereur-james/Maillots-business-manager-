-- =====================================================================
-- MISE À JOUR SUPABASE : DISTINCTION ACHAT NORMAL (CA) VS ACHAT EN GROS (CLIENT)
-- Projet : Maillot Business Manager (CHEZ PAPIS - Tipadipa)
-- À exécuter dans : Supabase Dashboard -> SQL Editor -> New Query
-- =====================================================================

-- 1. Ajouter la colonne funding_source sur la table purchases
ALTER TABLE public.purchases
ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'CA_ENTREPRISE';

-- 2. Contrainte de validation stricte
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'purchases_funding_source_check'
  ) THEN
    ALTER TABLE public.purchases
    ADD CONSTRAINT purchases_funding_source_check
    CHECK (funding_source IN ('CA_ENTREPRISE', 'CLIENT_GROS'));
  END IF;
END $$;

-- 3. Commentaire explicatif pour l'équipe / audit
COMMENT ON COLUMN public.purchases.funding_source IS
  'CA_ENTREPRISE = achat normal payé sur le CA encaissé / compte. CLIENT_GROS = achat en gros (>=15 u.) préfinancé par le client (0 sortie de caisse, seul le bénéfice est conservé).';

-- 4. Mettre à jour les achats existants si la colonne vient d'être créée
UPDATE public.purchases
SET funding_source = 'CA_ENTREPRISE'
WHERE funding_source IS NULL;

-- 5. Vue utilitaire pour suivre la trésorerie réelle (CA disponible) vs Bénéfice
CREATE OR REPLACE VIEW public.v_treasury_summary AS
SELECT
  COALESCE((SELECT SUM(total_amount) FROM public.sales WHERE COALESCE(status, 'ACTIVE') <> 'CANCELLED'), 0) AS ca_total_encaisse,
  COALESCE((SELECT SUM(total_cost) FROM public.purchases WHERE funding_source = 'CA_ENTREPRISE'), 0) AS achats_finances_ca,
  COALESCE((SELECT SUM(total_cost) FROM public.purchases WHERE funding_source = 'CLIENT_GROS'), 0) AS achats_finances_client_gros,
  (
    COALESCE((SELECT SUM(total_amount) FROM public.sales WHERE COALESCE(status, 'ACTIVE') <> 'CANCELLED'), 0)
    -
    COALESCE((SELECT SUM(total_cost) FROM public.purchases WHERE funding_source = 'CA_ENTREPRISE'), 0)
  ) AS caisse_disponible_pour_achat,
  COALESCE((SELECT SUM(profit) FROM public.sales WHERE COALESCE(status, 'ACTIVE') <> 'CANCELLED'), 0) AS benefice_net_total;
