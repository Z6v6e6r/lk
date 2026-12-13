// Preserve the preview selectors inside the widget, including modal portals.
// The tournament page inherits the body font in the preview. In an embed
// its variables live on the route itself, so resolve the font there too.
export function scopeBookingSkin(css: string) {
  return (css + '\n[data-matrix-route="TOURNAMENT"] { font-family: var(--ui-font); }')
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] body/g, ':is(#root, #lk-overlay):has(> [data-matrix-route])')
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] #root :is\(\.game-container,\s*\.group-schedule-page,\s*\.matrix-comparison\)/g,
      '[data-matrix-route]:is(.game-container, .group-schedule-page, .matrix-comparison)')
    .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\](?: (?:body|#root))?/g,
      ':is([data-matrix-route], .modal-overlay:has(.matrix-purchase-modal))');
}
