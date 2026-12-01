import { previewLocation } from './prepare_subscription_price_preview.mjs';
import { buildSubscriptionBookingNginxCandidate } from './patch_subscription_booking_proxy.mjs';

export function residencyStatusLocation(target) {
  return previewLocation(target)
    .replace('location = /lk/subscriptions/game-price-preview {', 'location = /lk/subscriptions/residency-status {')
    .replace('client_max_body_size 16k;', 'client_max_body_size 1k;');
}

export function buildResidencyStatusNginxCandidate(source, expectedSourceSha, target) {
  return buildSubscriptionBookingNginxCandidate(source, expectedSourceSha, residencyStatusLocation(target),
    /location\s*=\s*\/lk\/subscriptions\/residency-status\s*\{/g,
    target === 'reserve' ? '    location /lk/ {\n        try_files $uri =404;\n    }' : undefined);
}
