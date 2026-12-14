// Preserve the preview selectors inside the widget, including modal portals.
// The tournament page inherits the body font in the preview. In an embed
// its variables live on the route itself, so resolve the font there too.
export function scopeBookingSkin(css: string) {
  // The preview replaces the entire payment stack. Keep the host wrapper
  // for errors and dev tools without adding its flex gap or safe-area padding.
  const layout = `
[data-matrix-route="TOURNAMENT"] { font-family: var(--ui-font); }
[data-matrix-route="CREATE"] .game-payment-stack:has(> .matrix-payment) { display: contents; }`;
  return (css + layout)
    // Keep the specificity of the preview root for headings. Otherwise the
    // narrower .matrix-payment h2 rule changes the computed letter spacing.
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] #root (?=:is\(h1,)/g,
      ':is(#root [data-matrix-route], #lk-overlay [data-matrix-route], [data-matrix-route]) ')
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] body/g, ':is(#root, #lk-overlay):has(> [data-matrix-route])')
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] #root :is\(\.game-container,\s*\.group-schedule-page,\s*\.matrix-comparison\)/g,
      '[data-matrix-route]:is(.game-container, .group-schedule-page, .matrix-comparison)')
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\](?: (?:body|#root))?/g,
      ':is([data-matrix-route], .modal-overlay:has(.matrix-purchase-modal))');
}
