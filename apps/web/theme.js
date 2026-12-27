// Before styles are loaded, apply only an allowlisted non-sensitive device preference.
try {
  const choice = localStorage.getItem("nimmee.preview.theme");
  if (["light", "dark", "system"].includes(choice)) document.documentElement.dataset.theme = choice;
} catch { /* Storage is optional. The system palette remains in effect. */ }
