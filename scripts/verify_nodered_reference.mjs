#!/usr/bin/env node
// Compare tracked Git sources with a private workspace. Never run functions from a flow.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertFlowArray, verifyWorkspace } from './verify_nodered_source_origin.mjs';

const root = new URL('./nodered_reference_nodes/', import.meta.url);
class SourceMismatch extends Error {}

export function readSources() {
  const sources = JSON.parse(readFileSync(new URL('sources.json', root), 'utf8'));
  const files = new Set();
  for (const entry of sources) {
    if (!/^[a-z0-9_]+\/[a-z0-9_]+\.js$/.test(entry.file) || files.has(entry.file)) {
      throw Error('Invalid source path');
    }
    files.add(entry.file);
    entry.body = readFileSync(new URL(entry.file, root), 'utf8');
    if (createHash('sha256').update(entry.body).digest('hex') !== entry.sha256) {
      throw new SourceMismatch('Source changed: ' + entry.file);
    }
  }
  if (files.size !== 24) throw Error('Incomplete reference set');
  return sources;
}

export function compareSources(flow, sources) {
  assertFlowArray(flow);
  const tabs = new Set(flow.filter(n => n.type === 'tab' && !n.disabled).map(n => n.id));
  const counts = new Map();
  for (const n of flow) {
    if (n.type !== 'function' || n.d || n.disabled || n.g || !tabs.has(n.z)) continue;
    counts.set(n.func, (counts.get(n.func) ?? 0) + 1);
  }
  let nodes = 0;
  for (const { file, body } of sources) {
    const exact = counts.get(body) ?? 0;
    // Accept an omitted final LF only for this one Git source. Preserve all other whitespace.
    const short = file === 'residency_fpr_v5/gateway.js' && body.endsWith('\n')
      ? counts.get(body.slice(0, -1)) ?? 0 : 0;
    if (!exact && !short) throw new SourceMismatch('No matching function: ' + file);
    nodes += exact + short;
  }
  return { files: sources.length, nodes };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== '--workspace') {
      throw Error('Expected --workspace /private/external/path');
    }
    const { source } = verifyWorkspace(process.argv[3], { quiet: true });
    console.log(JSON.stringify(compareSources(source, readSources())));
  } catch (error) {
    // Workspace errors can contain private paths, malformed input or foreign node IDs.
    console.error(error instanceof SourceMismatch ? error.message : 'Invalid private workspace, graph or source inventory');
    process.exitCode = 1;
  }
}
