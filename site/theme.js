// Before the first paint, so that the page does not flash.
try {
  if (localStorage.getItem("suco-theme") === "light") {
    document.documentElement.dataset.theme = "light";
  }
} catch {
  // Some browsers refuse storage. The page is dark then.
}
