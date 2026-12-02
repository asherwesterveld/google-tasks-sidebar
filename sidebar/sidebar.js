// Navigate the sidebar panel directly to Google Tasks as a top-level document.
// This avoids iframe X-Frame-Options/CSP issues and preserves first-party Google login cookies.
const GTASKS_URL = "https://tasks.google.com/tasks/";

window.location.replace(GTASKS_URL);
