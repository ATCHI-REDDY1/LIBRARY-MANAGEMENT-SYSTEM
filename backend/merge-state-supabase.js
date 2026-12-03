const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { supabase } = require("./database");

const SNAPSHOT_PATH = path.join(
  __dirname,
  "..",
  "exports",
  "supabase-migration-state-20261201_083945.json",
);
const BACKUP_TABLE = "app_state_backup_20261203";

function isRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function readSnapshot(file) {
  const state = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!isRecord(state) || !Array.isArray(state.books) || !Array.isArray(state.users)) {
    throw new Error("The snapshot must contain books and users arrays.");
  }
  return state;
}

function identity(value, label, field, normalizeCase) {
  if (!isRecord(value)) throw new Error(`A ${label} record is invalid.`);
  const raw = value[field];
  if (raw == null || String(raw).trim() === "") {
    throw new Error(`A ${label} record is missing its ${field}.`);
  }
  const result = String(raw).trim();
  return normalizeCase ? result.toLowerCase() : result;
}

function mergeRecords(current, incoming, label, field, normalizeCase) {
  if (!Array.isArray(current) || !Array.isArray(incoming)) {
    throw new Error(`Current and snapshot ${label} must both be arrays.`);
  }

  const result = [...current];
  const seen = new Set(current.map((record) => identity(record, label, field, normalizeCase)));
  let added = 0;
  let matched = 0;

  for (const record of incoming) {
    const key = identity(record, label, field, normalizeCase);
    if (seen.has(key)) {
      matched += 1;
      continue;
    }
    seen.add(key);
    result.push(record);
    added += 1;
  }

  return { records: result, added, matched };
}

function storageList(storage, key) {
  if (!isRecord(storage)) throw new Error("Current and snapshot storage must be objects.");
  if (storage[key] == null) return [];
  if (!Array.isArray(storage[key])) throw new Error(`storage.${key} must be an array.`);
  return storage[key];
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const fileArg = args.find((arg) => arg !== "--apply");
  const snapshot = readSnapshot(fileArg ? path.resolve(fileArg) : SNAPSHOT_PATH);

  const { data: backup, error: backupError } = await supabase
    .from(BACKUP_TABLE)
    .select("id")
    .eq("id", 1)
    .maybeSingle();
  if (backupError) throw new Error(`Could not verify the current-state backup: ${backupError.message}`);
  if (!backup) throw new Error(`Backup row id=1 was not found in public.${BACKUP_TABLE}.`);

  const { data: currentRow, error: readError } = await supabase
    .from("app_state")
    .select("state_json, updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (readError) throw readError;
  if (!currentRow) throw new Error("Supabase app_state row id=1 is missing.");

  const current = currentRow.state_json;
  if (!isRecord(current)) throw new Error("Current app_state is not a JSON object.");

  const merges = {
    books: mergeRecords(current.books, snapshot.books, "book", "id", false),
    users: mergeRecords(current.users, snapshot.users, "user", "roll", true),
    fines: mergeRecords(current.fines, snapshot.fines, "fine", "id", false),
    bookings: mergeRecords(current.bookings, snapshot.bookings, "booking", "id", false),
    issues: mergeRecords(current.issues, snapshot.issues, "issue", "id", false),
    history: mergeRecords(current.history, snapshot.history, "history", "id", false),
    aobEntries: mergeRecords(
      storageList(current.storage, "aobEntries"),
      storageList(snapshot.storage, "aobEntries"),
      "AOB entry",
      "id",
      false,
    ),
  };
  const mergedState = {
    ...current,
    books: merges.books.records,
    users: merges.users.records,
    fines: merges.fines.records,
    bookings: merges.bookings.records,
    issues: merges.issues.records,
    history: merges.history.records,
    storage: { ...current.storage, aobEntries: merges.aobEntries.records },
    version: (Number(current.version) || 0) + 1,
  };

  console.log(`Backup verified: public.${BACKUP_TABLE}`);
  for (const [key, merge] of Object.entries(merges)) {
    const label = key === "aobEntries" ? "AOB entries" : key;
    const currentCount = key === "aobEntries" ? storageList(current.storage, "aobEntries").length : current[key].length;
    console.log(`${label}: ${currentCount} current; ${merge.added} added; ${merge.matched} already present.`);
  }

  if (!apply) {
    console.log("Dry run only. No Supabase data was changed. Add --apply to perform this merge.");
    return;
  }

  const { data: updated, error: writeError } = await supabase
    .from("app_state")
    .update({ state_json: mergedState, updated_at: new Date().toISOString() })
    .eq("id", 1)
    .eq("updated_at", currentRow.updated_at)
    .select("id");
  if (writeError) throw writeError;
  if (!updated || updated.length === 0) {
    throw new Error("app_state changed during the merge. No update was applied; rerun the dry run.");
  }

  console.log("Merged snapshot dashboard records into Supabase. Existing records were preserved on ID matches.");
}

main().catch((error) => {
  console.error("Supabase books/users merge failed:");
  console.error(error && error.stack ? error.stack : String(error));
  process.exitCode = 1;
});
