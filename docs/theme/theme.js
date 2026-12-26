// Before the first paint, so that the page does not flash.
document.documentElement.classList.add("js");
try {
  const theme = localStorage.getItem("suco-theme");
  if (theme === "light" || theme === "dark") {
    document.documentElement.dataset.theme = theme;
  }
} catch {
  // Some browsers refuse storage. The page then follows the system.
}
