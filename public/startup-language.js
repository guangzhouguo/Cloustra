// Run before the static recovery page is painted, even if the module download stalls.
try {
  // Only the desktop preload can identify a trusted overlay before first paint.
  if (window.cloustraKeyringOverlay) document.documentElement.classList.add('keyring-overlay');
  const language = window.cloustraKeyringOverlay?.language ?? window.cloustraCommunity?.language ?? localStorage.getItem('cloustra:language');
  if (language === 'en') {
    document.documentElement.lang = 'en';
    for (const element of document.querySelectorAll('head [data-en]')) {
      if (element.tagName === 'TITLE') element.textContent = element.dataset.en;
      else if (element.tagName === 'LINK') element.href = element.href.replace('manifest.webmanifest', 'manifest-en.webmanifest');
      else { element.dataset.zh = element.content; element.content = element.dataset.en; }
    }
  }
} catch { /* Storage can be disabled. Keep the original recovery page. */ }
