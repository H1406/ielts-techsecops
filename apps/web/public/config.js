// Run-time backend config. Empty in the repo: local dev and static hosting use the VITE_SUPABASE_* build env.
// The container image (deploy/web) replaces this file at start with the environment's URL and anon key.
window.__APP_CONFIG__ = {};
