import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readRepositoryProvenance } from './lib/release-provenance.mjs';

// The independent /sub_hab deployment is not part of the 11-widget manifest.
// Do not silently downgrade the published checkout or enable early cancellation.
export const storefrontFlags = Object.freeze({
  VITE_SUB_HAB_CHECKOUT_RECOVERY: 'true',
  VITE_SUB_HAB_CHECKOUT_CLOSURE: 'true',
  VITE_SUB_HAB_RA_BOOST_SALE: 'true',
  VITE_ORBIT_SALE: 'true',
  VITE_SUB_HAB_HOLD_MONTHLY_FRIENDSHIP: 'false',
  VITE_VIVA_SUBSCRIPTION_LINK_CANCEL: 'false',
});
export const storefrontFeatures = [
  'verifyMissing', 'no-open-invoice', 'ra-boost,ra,friendship-two-hours', 'previewOnly',
  'padlhub:checkout-closed', 'friendship-two-hours', 'Проверить оплату ещё раз',
  '/lk/subscriptions/ra-boost/purchase', '/api/subscriptions/checkout-invoice',
  '/api/subscriptions/checkout-status', 'Можно продолжить оплату по прежнему счёту.',
];

export function verifyStorefrontProfile(source) {
  // Check Vite's emitted environment, not the shell that runs the manifest writer.
  for (const [key, value] of Object.entries(storefrontFlags)) {
    const matches = [...source.matchAll(new RegExp('\\b' + key + ':"([^"]*)"', 'g'))];
    if (!matches.length || matches.some(match => match[1] !== value)) {
      throw new Error('Storefront build flag missing or changed: ' + key);
    }
  }
  for (const marker of storefrontFeatures) {
    if (!source.includes(marker)) throw new Error('Storefront feature missing: ' + marker);
  }
}

export async function writeStorefrontRelease(outDir, channel, { cwd = process.cwd(), now = new Date(), version } = {}) {
  if (channel !== 'prod' && channel !== 'dev') throw new Error('Storefront channel must be prod or dev');
  const suffix = channel === 'dev' ? '-dev' : '';
  const fileName = `subscription-storefront${suffix}.js`;
  const targetDir = resolve(cwd, outDir);
  const bundle = await readFile(resolve(targetDir, fileName));
  // Reject stale or mismatched artifacts before claiming isolation in a manifest.
  const contract = bundle.toString('utf8').match(/window\.LKWidgetSubscriptionStorefront\s*=\s*\{([^}]+)/)?.[1] || '';
  if (!/\bcheckoutVersion\s*:\s*1\b/.test(contract) || !/\bcheckoutIsolationVersion\s*:\s*1\b/.test(contract)
      || !new RegExp(`\\bcheckoutChannel\\s*:\\s*["']${channel}["']`).test(contract)) {
    throw new Error('Bundle is missing the isolated checkout contract or has a different channel');
  }
  if (channel === 'prod') verifyStorefrontProfile(bundle.toString('utf8'));
  let provenance;
  try { provenance = readRepositoryProvenance(cwd); }
  catch (error) {
    console.warn(`Git provenance is unavailable: ${error.message}`);
    provenance = { sourceCommit: null, sourceBranch: null, sourceDirty: true };
  }
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const payload = {
    version: version?.trim() || (process.env.LK_RELEASE_VERSION || '').trim() || stamp,
    generatedAt: now.toISOString(),
    sourceCommit: provenance.sourceCommit, sourceBranch: provenance.sourceBranch, sourceDirty: provenance.sourceDirty,
    checkoutVersion: 1, checkoutIsolationVersion: 1, checkoutChannel: channel,
    ...(channel === 'prod' ? { checkoutFlags: storefrontFlags, requiredMarkers: storefrontFeatures } : {}),
    script: { fileName, integrity: `sha384-${createHash('sha384').update(bundle).digest('base64')}` },
  };
  const targetFile = resolve(targetDir, `release${suffix}.json`);
  await writeFile(targetFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { targetFile, payload };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2] || !process.argv[3]) throw new Error('Usage: node scripts/write-storefront-release.mjs <outDir> <prod|dev>');
  const { targetFile } = await writeStorefrontRelease(process.argv[2], process.argv[3]);
  console.log(`Storefront release manifest written to ${targetFile}`);
}
