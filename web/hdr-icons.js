// Keeps the tooltip of the icon buttons (.ic-tour / .ic-guide) equal to their label, in whichever language the page shows.
// A button that already has its own, longer title keeps it.
(function () {
  function sync(el) {
    var label = (el.textContent || '').trim();
    if (!label) return;
    if (!el.getAttribute('title') || el.dataset.icAuto) { el.setAttribute('title', label); el.dataset.icAuto = '1'; }
    if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', label);
  }
  function init() {
    document.querySelectorAll('.ic-tour, .ic-guide').forEach(function (el) {
      sync(el);
      new MutationObserver(function () { sync(el); }).observe(el, { childList: true, characterData: true, subtree: true });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
