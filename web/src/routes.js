// Hash routing helpers for the Verdict web app.
//
// The footer lives on the landing page only, so the router needs one
// pure rule for which hash is the landing page. Kept here, free of
// the DOM, so the rule is testable in node.

// The route name of a hash: "" for the landing page, "app" for #/app,
// "dispute" for #/dispute/0, and so on.
export function routeNameOf(hash) {
  const parts = (hash || "#/").split("/");
  return parts[1] || "";
}

// True only on the landing page: an empty hash, "#", or "#/".
// Every other route (app, dispute, open, juror, live) is the main
// app, and the footer stays off it.
export function isLandingRoute(hash) {
  return routeNameOf(hash) === "";
}
