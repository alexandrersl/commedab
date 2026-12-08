try {
  const theme = localStorage.getItem('commedab.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Sans stockage, le thème suit le système.
}
