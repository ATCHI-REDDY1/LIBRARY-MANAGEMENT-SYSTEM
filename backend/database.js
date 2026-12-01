const { createClient } = require("@supabase/supabase-js");

const url = process.env.SUPABASE_URL;
const secretKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url) throw new Error("SUPABASE_URL is required.");
if (!secretKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required.");

const supabase = createClient(url, secretKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

async function initializeDatabase(emptyState) {
  const { error } = await supabase.from("app_state").upsert(
    { id: 1, state_json: emptyState },
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (error) throw error;
}

async function loadState() {
  const { data, error } = await supabase
    .from("app_state")
    .select("state_json")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Supabase app_state row is missing.");
  return data.state_json;
}

async function saveState(state) {
  const { data, error } = await supabase
    .from("app_state")
    .update({ state_json: state, updated_at: new Date().toISOString() })
    .eq("id", 1)
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("Supabase app_state row is missing.");
}

module.exports = { initializeDatabase, loadState, saveState, supabase };
