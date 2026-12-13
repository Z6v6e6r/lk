import skin from '../../lk-pilot/lk2-skin.css?inline';
import rules from './matrix.css?inline';

// Preserve the preview selectors inside the widget, including modal portals.
const scoped = (rules + '\n' + skin)
  .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] body/g, ':is(#root, #lk-overlay):has(> [data-matrix-route])')
  .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\] #root :is\(\.game-container, \.group-schedule-page, \.matrix-comparison\)/g,
    '[data-matrix-route]:is(.game-container, .group-schedule-page, .matrix-comparison)')
  .replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\](?: (?:body|#root))?/g,
  ':is([data-matrix-route], .modal-overlay:has(.matrix-purchase-modal))');

export function BookingSkin() {
  return <style>{scoped}</style>;
}
