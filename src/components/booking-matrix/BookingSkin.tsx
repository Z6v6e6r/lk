import skin from '../../lk-pilot/lk2-skin.css?inline';
import rules from './matrix.css?inline';
import { scopeBookingSkin } from './scopeBookingSkin.ts';

const scoped = scopeBookingSkin(rules + '\n' + skin);

export function BookingSkin() {
  return <style>{scoped}</style>;
}
