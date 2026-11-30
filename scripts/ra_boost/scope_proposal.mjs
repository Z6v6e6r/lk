#!/usr/bin/env node
/**
 * Build the РАбуста scope proposal from confirmed Viva data only.
 *
 * The proposal is deterministic and deliberately conservative:
 *  - master services are derived from the supplied Viva export and must match the
 *    product's confirmed direction/type limitation lists;
 *  - group-training and tournament scopes are NEVER derived automatically: they are
 *    included only from an explicit approved list;
 *  - an unapproved station, a station without coverage or an event direction that is
 *    absent from the export fails the proposal instead of being filtered out.
 *
 * The output is a proposal for the owner's approval, not an approved scope file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { RA_BOOST_DIRECTION_IDS, RA_BOOST_TYPE_IDS } from './build_terms.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const rows = (value, key) => (Array.isArray(value) ? value : Array.isArray(value?.[key]) ? value[key] : null);

function exactServices(value) {
  const list = rows(value, 'services');
  if (!list || !list.length) throw new Error('EXPORT_EMPTY');
  return list.map((row) => {
    if (!row || typeof row !== 'object') throw new Error('EXPORT_ROW_INVALID');
    if (!UUID.test(row.id || '') || !UUID.test(row.stationId || '')) throw new Error('EXPORT_ROW_INVALID');
    if (!Number.isSafeInteger(row.directionId) || !Number.isSafeInteger(row.typeId)) throw new Error('EXPORT_ROW_INVALID');
    return { id: row.id, stationId: row.stationId, directionId: row.directionId, typeId: row.typeId };
  });
}

function exactStations(value) {
  const list = rows(value, 'stations');
  if (!list || !list.length) throw new Error('STATIONS_REQUIRED');
  const seen = new Set();
  return list.map((station) => {
    const stationId = typeof station === 'string' ? station : station?.stationId;
    const name = typeof station === 'string' ? '' : station?.name;
    if (!UUID.test(stationId || '')) throw new Error('STATION_ID_INVALID');
    if (seen.has(stationId)) throw new Error('STATION_DUPLICATE');
    seen.add(stationId);
    if (typeof name !== 'string' || !name.trim()) throw new Error('STATION_NAME_REQUIRED');
    return { stationId, name: name.trim() };
  });
}

/**
 * Derive the proposal. `eventDirections` is the explicit approved list; anything not
 * listed is absent from the proposal.
 */
export function buildScopeProposal({ exportFile, stationsFile, eventDirections = [], now = Date.now() }) {
  const exportBytes = Buffer.isBuffer(exportFile) ? exportFile : fs.readFileSync(exportFile);
  const stationBytes = Buffer.isBuffer(stationsFile) ? stationsFile : fs.readFileSync(stationsFile);
  const services = exactServices(JSON.parse(exportBytes.toString('utf8')));
  const stations = exactStations(JSON.parse(stationBytes.toString('utf8')));
  const approved = new Set(stations.map((station) => station.stationId));
  for (const service of services) {
    if (!approved.has(service.stationId)) throw new Error('UNAPPROVED_STATION:' + service.stationId);
  }
  const directions = new Set(RA_BOOST_DIRECTION_IDS);
  const types = new Set(RA_BOOST_TYPE_IDS);
  const covered = new Map();
  const scopes = [];
  const seen = new Set();
  const push = (targetKind, stationId, scopeId) => {
    const key = targetKind + ':' + stationId + ':' + scopeId;
    if (seen.has(key)) throw new Error('SCOPE_DUPLICATE:' + key);
    seen.add(key);
    scopes.push({ targetKind, stationId, scopeId });
  };
  for (const station of stations) {
    const own = services.filter((service) => service.stationId === station.stationId
      && directions.has(service.directionId) && types.has(service.typeId));
    if (!own.length) throw new Error('STATION_WITHOUT_COVERAGE:' + station.name);
    covered.set(station.stationId, own.length);
    for (const service of own) push('NEW_GAME', station.stationId, service.id);
  }
  // Events never expand automatically: only an explicitly approved direction is added,
  // and only when the export proves that direction exists at that station.
  for (const entry of eventDirections) {
    const stationId = entry?.stationId;
    const kind = entry?.kind;
    const directionId = entry?.directionId;
    if (!approved.has(stationId)) throw new Error('EVENT_STATION_NOT_APPROVED:' + stationId);
    if (!['GROUP_TRAINING', 'TOURNAMENT'].includes(kind)) throw new Error('EVENT_KIND_INVALID');
    if (!Number.isSafeInteger(directionId) || !directions.has(directionId)) {
      throw new Error('EVENT_DIRECTION_NOT_CONFIRMED:' + directionId);
    }
    if (!services.some((service) => service.stationId === stationId && service.directionId === directionId)) {
      throw new Error('EVENT_DIRECTION_NOT_IN_EXPORT:' + directionId);
    }
    push(kind, stationId, directionId);
  }
  if (!scopes.length) throw new Error('SCOPE_PROPOSAL_EMPTY');
  return {
    schemaVersion: 1,
    state: 'PROPOSED',
    generatedAt: new Date(now).toISOString(),
    productId: 'aa5f492e-17d1-4f02-be28-16dad1660f84',
    provenance: {
      exportSha256: sha256(exportBytes),
      stationsSha256: sha256(stationBytes),
      confirmedDirections: [...RA_BOOST_DIRECTION_IDS],
      confirmedTypes: [...RA_BOOST_TYPE_IDS],
      eventDirectionsApproved: eventDirections.length,
    },
    stations: stations.map((station) => ({
      stationId: station.stationId, name: station.name, services: covered.get(station.stationId),
    })),
    scopes,
    counts: {
      newGame: scopes.filter((scope) => scope.targetKind === 'NEW_GAME').length,
      groupTraining: scopes.filter((scope) => scope.targetKind === 'GROUP_TRAINING').length,
      tournament: scopes.filter((scope) => scope.targetKind === 'TOURNAMENT').length,
    },
  };
}

/**
 * Inventory of the stations present in a Viva export. It only reports what the export
 * contains; it never turns a discovered station into an approved one.
 */
export function inventoryStations(exportFile) {
  const exportBytes = Buffer.isBuffer(exportFile) ? exportFile : fs.readFileSync(exportFile);
  const services = exactServices(JSON.parse(exportBytes.toString('utf8')));
  const directions = new Set(RA_BOOST_DIRECTION_IDS);
  const types = new Set(RA_BOOST_TYPE_IDS);
  const stations = new Map();
  for (const service of services) {
    const entry = stations.get(service.stationId) ?? {
      stationId: service.stationId, services: 0, confirmedServices: 0, directions: new Set(),
    };
    entry.services += 1;
    if (directions.has(service.directionId) && types.has(service.typeId)) {
      entry.confirmedServices += 1;
      entry.directions.add(service.directionId);
    }
    stations.set(service.stationId, entry);
  }
  return {
    exportSha256: sha256(exportBytes),
    stations: [...stations.values()]
      .map((entry) => ({ ...entry, directions: [...entry.directions].sort((a, b) => a - b) }))
      .sort((a, b) => a.stationId.localeCompare(b.stationId)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, first, second, third, fourth] = process.argv.slice(2);
  const run = () => {
    if (command === 'stations') {
      if (!first || second) throw new Error('Usage: stations EXPORT.json');
      return inventoryStations(first);
    }
    if (command === 'build') {
      if (!first || !second || !third) throw new Error('Usage: build EXPORT.json STATIONS.json OUTPUT.json [EVENTS.json]');
      const result = buildScopeProposal({
        exportFile: first,
        stationsFile: second,
        eventDirections: fourth ? JSON.parse(fs.readFileSync(fourth, 'utf8')) : [],
      });
      fs.writeFileSync(third, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
      return { ok: true, output: third, counts: result.counts };
    }
    throw new Error('Usage: build EXPORT.json STATIONS.json OUTPUT.json [EVENTS.json] | stations EXPORT.json');
  };
  try {
    console.log(JSON.stringify(run(), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.message.startsWith('Usage:') ? 2 : 1;
  }
}
