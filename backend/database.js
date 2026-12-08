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

async function loadStateSnapshot() {
  const { data, error } = await supabase
    .from("app_state")
    .select("state_json,updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Supabase app_state row is missing.");
  return { state: data.state_json, updatedAt: data.updated_at };
}

async function loadState() {
  return (await loadStateSnapshot()).state;
}

async function saveState(state, expectedUpdatedAt) {
  const expectedTime = expectedUpdatedAt == null ? 0 : Date.parse(expectedUpdatedAt);
  const updatedAt = new Date(
    Math.max(Date.now(), Number.isFinite(expectedTime) ? expectedTime + 1 : Date.now()),
  ).toISOString();
  let query = supabase
    .from("app_state")
    .update({ state_json: state, updated_at: updatedAt })
    .eq("id", 1);
  query =
    expectedUpdatedAt == null
      ? query.is("updated_at", null)
      : query.eq("updated_at", expectedUpdatedAt);
  const { data, error } = await query.select("updated_at");
  if (error) throw error;
  if (!data || data.length === 0) {
    const conflict = new Error("Library data changed during save.");
    conflict.code = "STATE_WRITE_CONFLICT";
    conflict.status = 409;
    throw conflict;
  }
  return data[0].updated_at;
}

module.exports = { initializeDatabase, loadState, loadStateSnapshot, saveState, supabase };
