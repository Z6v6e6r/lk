/**
 * The scope proposal is derived only from confirmed Viva data and never expands events
 * automatically. These tests pin the refusals, because a silently widened scope would
 * grant discounts at stations the owner never approved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildScopeProposal, inventoryStations } from '../ra_boost/scope_proposal.mjs';

const stationA = '44444444-4444-4444-8444-444444444444';
const stationB = '55555555-5555-4555-8555-555555555555';
const stationX = '99999999-9999-4999-8999-999999999999';
const service = (id, stationId, directionId, typeId) => ({ id, stationId, directionId, typeId });

const exportRows = [
  service('11111111-1111-4111-8111-111111111111', stationA, 4588, 1613),
  service('22222222-2222-4222-8222-222222222222', stationA, 9999, 1613), // direction not confirmed
  service('33333333-3333-4333-8333-333333333333', stationA, 5278, 9999), // type not confirmed
  service('66666666-6666-4666-8666-666666666666', stationB, 2680, 605),
];
const stations = [{ stationId: stationA, name: 'Селигерская' }, { stationId: stationB, name: 'Сколково' }];
const json = (value) => Buffer.from(JSON.stringify(value));

test('a proposal derives master services from the export and keeps unconfirmed rows out', () => {
  const proposal = buildScopeProposal({
    exportFile: json({ services: exportRows }), stationsFile: json({ stations }),
  });
  assert.equal(proposal.state, 'PROPOSED');
  assert.equal(proposal.productId, 'aa5f492e-17d1-4f02-be28-16dad1660f84');
  assert.deepEqual(proposal.counts, { newGame: 2, groupTraining: 0, tournament: 0 });
  assert.deepEqual(proposal.scopes.map((scope) => scope.scopeId).sort(), [
    '11111111-1111-4111-8111-111111111111', '66666666-6666-4666-8666-666666666666',
  ]);
  assert.equal(proposal.provenance.confirmedDirections.length, 22);
  assert.equal(proposal.provenance.confirmedTypes.length, 6);
  assert.match(proposal.provenance.exportSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(proposal.stations.map((station) => station.services), [1, 1]);
});

test('events are added only from the explicit approved list', () => {
  const proposal = buildScopeProposal({
    exportFile: json({ services: exportRows }), stationsFile: json({ stations }),
    eventDirections: [
      { stationId: stationA, kind: 'GROUP_TRAINING', directionId: 4588 },
      { stationId: stationA, kind: 'TOURNAMENT', directionId: 4588 },
    ],
  });
  assert.deepEqual(proposal.counts, { newGame: 2, groupTraining: 1, tournament: 1 });
  assert.equal(proposal.provenance.eventDirectionsApproved, 2);
  assert.ok(proposal.scopes.some((scope) => scope.targetKind === 'TOURNAMENT' && scope.scopeId === 4588));
});

test('an unapproved station, missing coverage or an unproven event direction is refused', () => {
  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: [...exportRows, service('77777777-7777-4777-8777-777777777777', stationX, 4588, 1613)] }),
    stationsFile: json({ stations }),
  }), /UNAPPROVED_STATION/);

  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: [exportRows[0]] }),
    stationsFile: json({ stations }),
  }), /STATION_WITHOUT_COVERAGE/);

  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: exportRows }), stationsFile: json({ stations }),
    eventDirections: [{ stationId: stationB, kind: 'GROUP_TRAINING', directionId: 4588 }],
  }), /EVENT_DIRECTION_NOT_IN_EXPORT/);

  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: exportRows }), stationsFile: json({ stations }),
    eventDirections: [{ stationId: stationA, kind: 'GROUP_TRAINING', directionId: 9999 }],
  }), /EVENT_DIRECTION_NOT_CONFIRMED/);
});

test('the station inventory reports the export without approving anything', () => {
  const inventory = inventoryStations(json({ services: exportRows }));
  assert.deepEqual(inventory.stations, [
    { stationId: stationA, services: 3, confirmedServices: 1, directions: [4588] },
    { stationId: stationB, services: 1, confirmedServices: 1, directions: [2680] },
  ]);
  assert.match(inventory.exportSha256, /^[a-f0-9]{64}$/);
});

test('the proposal never invents stations or accepts a malformed export', () => {
  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: [] }), stationsFile: json({ stations }),
  }), /EXPORT_EMPTY/);
  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: exportRows }), stationsFile: json({ stations: [stations[0], stations[0]] }),
  }), /STATION_DUPLICATE/);
  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: exportRows }), stationsFile: json({ stations: [{ stationId: stationA }] }),
  }), /STATION_NAME_REQUIRED/);
  assert.throws(() => buildScopeProposal({
    exportFile: json({ services: [{ id: 'bad', stationId: stationA, directionId: 1, typeId: 1 }] }),
    stationsFile: json({ stations }),
  }), /EXPORT_ROW_INVALID/);
});
