import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/**
 * Cliente único do app. O schema padrão é `financeiro`, onde ficam as tabelas, views e funções
 * conc_* do Conciliador. Tabelas do HUB, em `public`, seriam lidas com `supabase.schema("public")`,
 * que reaproveita a mesma sessão. Um segundo createClient criaria outro GoTrueClient,
 * que não enxergaria o setSession feito neste.
 */
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: localStorage,
    persistSession: true,
    autoRefreshToken: true,
  },
  db: { schema: "financeiro" },
});
