try {
  const choice = localStorage.getItem("nimmee.preview.theme");
  if (["light", "dark", "system"].includes(choice)) document.documentElement.dataset.theme = choice;
} catch {  }
