#!/usr/bin/env python3
"""Assemble the exact offline #580 launcher and worker pair and its inverse."""

import argparse
import hashlib
import json
import os
from pathlib import Path


INCUMBENT = 'b0162bb7648d67dfc0d6be3b30edf3ced1b22cf2a98cb1c4fcbbe41cfea5558e'
CANDIDATE = '339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c'
GATEWAY = '3cc9084d248b071214701a4ee7011ffe34895f479d9ac04959a1c1e25dc51765'
WORKER = 'a8429d9d3adc039b9a7dab5912c6d7cd2dbb7522'
GUARD = 'lib/lk1LiveGatewayGuard.mjs'
PROFILE_PINS = {
    'select-profile.cjs': '957491f7e76bb57e43485b5ff4e3547b2d6a3dff6e3e21183ca312460af47fd7',
    'profiles.json': 'f06d4583004ee109c94791ea6f4b279ea56efce1debfb463a9c6554c2d6b2380',
    'worker-guard.mjs': 'e71965f1b17223104afdf6e1c8ca1ab56a423341d292d0b655dc77b8ad23d894',
    'worker-manifest.json': '1841be4e931b7928bde86b6c321ead5b166b2395c8036e73b37b8457ab1393ed',
}
BASE_LAUNCHER_PINS = {
    'start-node-red.sh': '40930a54c17125ca3de18c02006d6a72c2d400ce1ce279eb272fdf44489d5f88',
    'station-photo-settings.cjs': 'c5ac8f8df673c99ce295e2ff7a7e083950240c96e53799f34230cc5cb96bad40',
}
RECEIPT_PINS = {
    'start-node-red.sh': '30d967897df292f8a4b76a7e2cabf734935132cb782b6f639ff59932ceff90f3',
    'confirm-receipt-settings.cjs': 'd60c2e2150d2c5cf4aa73706aa06f3b2275b193f484ff9da9ee63e3377e3efc1',
}


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def pinned(path, expected):
    raw = path.read_bytes()
    if sha(raw) != expected:
        raise ValueError(f'Unexpected SHA-256 for {path.name}')
    return raw


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Selector/guard changed at {old!r}')
    return text.replace(old, new)


def verify_graph(path, digest):
    graph = json.loads(pinned(path, digest))
    gateway = [node for node in graph if node.get('id') == 'lk_subscription_booking_router_20260804']
    if len(gateway) != 1 or gateway[0]['type'] != 'function' or sha(gateway[0]['func'].encode()) != GATEWAY:
        raise ValueError('Worker gateway changed')


def compose_selector(selector):
    selector = replace_once(selector, 'const shaPattern =', f"""const confirmReceiptFlowSha256 = '{CANDIDATE}';
const stationPhotoSettingsSha256 = '{BASE_LAUNCHER_PINS['station-photo-settings.cjs']}';
const confirmReceiptSettingsSha256 = '{RECEIPT_PINS['confirm-receipt-settings.cjs']}';
const confirmReceiptControlPath = '/etc/phab-traffic/lk579-confirm/mode';
const shaPattern =""")
    selector = replace_once(selector, '  const hasFprCancel = profiles?.schema === 17;',
                            '  const hasConfirmReceipt = profiles?.schema === 18;\n'
                            '  const hasFprCancel = hasConfirmReceipt || profiles?.schema === 17;')
    selector = replace_once(selector, "  if (hasPilot) keys.push('pilotEnvSha256', 'pilotSha256');",
                            "  if (hasConfirmReceipt) keys.push('confirmReceiptFlowSha256');\n"
                            "  if (hasPilot) keys.push('pilotEnvSha256', 'pilotSha256');")
    selector = replace_once(selector, '  for (const [index, filename] of retainedEnvFiles.entries()) {', """  if (hasConfirmReceipt && (profiles.confirmReceiptFlowSha256 !== confirmReceiptFlowSha256
    || Object.entries(profiles).some(([key, value]) => key !== 'confirmReceiptFlowSha256'
      && value === confirmReceiptFlowSha256))) refuse('PROFILES_INVALID');
  for (const [index, filename] of retainedEnvFiles.entries()) {""")
    selector = replace_once(selector, "      || key.startsWith('TOURNAMENT_OWNER_')",
                            "      || key.startsWith('TOURNAMENT_OWNER_') || key.startsWith('LK_CONFIRM_RECEIPT_')")
    selector = replace_once(selector, '  if (hasStationPhoto && (digest === profiles.stationPhotoSha256', r"""  if (hasConfirmReceipt && digest === confirmReceiptFlowSha256) {
    verifyPilotEnv(profiles.pilotEnvSha256);
    verifyStationPhotoEnv(profiles.stationPhotoEnvSha256);
    const gate = readProtected(confirmReceiptControlPath, { privateFile: true, limit: 8 }).toString('utf8');
    if (!['run\n', 'drain\n', 'sealed\n'].includes(gate)) refuse('RECEIPT_GATE_INVALID');
    for (const [file, pin] of [
      ['station-photo-settings.cjs', stationPhotoSettingsSha256],
      ['confirm-receipt-settings.cjs', confirmReceiptSettingsSha256],
    ]) {
      const bytes = readProtected(path.join(directory, file), { privateFile: true, limit: 65536 });
      if (sha256(bytes) !== pin) refuse('RECEIPT_SETTINGS_DRIFT');
    }
    return 'station-photo-confirm-receipt';
  }
  if (hasStationPhoto && (digest === profiles.stationPhotoSha256""")
    return replace_once(selector, "profile === 'station-photo')) {",
                        "['station-photo', 'station-photo-confirm-receipt'].includes(profile))) {")


def json_bytes(data):
    return (json.dumps(data, indent=2) + '\n').encode()


def write_files(directory, files):
    for name, raw in files.items():
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as handle:
            handle.write(raw)
        if name == 'start-node-red.sh':
            path.chmod(0o700)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('graph_dir', 'incumbent_archive', 'receipt_archive', 'output'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    verify_graph(args.graph_dir / 'inverse/flows.json', INCUMBENT)
    verify_graph(args.graph_dir / 'forward/flows.json', CANDIDATE)
    before = {name: pinned(args.incumbent_archive / name, digest) for name, digest in PROFILE_PINS.items()}
    base_launcher = {name: pinned(args.receipt_archive / 'preimage' / name, digest)
                     for name, digest in BASE_LAUNCHER_PINS.items()}
    receipt = {name: pinned(args.receipt_archive / 'forward' / name, digest) for name, digest in RECEIPT_PINS.items()}
    profiles = json.loads(before['profiles.json'])
    if profiles['schema'] != 17 or profiles['fprCancelSha256'] != INCUMBENT:
        raise ValueError('Expected #580 profile schema and graph')
    profiles.update(schema=18, confirmReceiptFlowSha256=CANDIDATE)

    manifest = json.loads(before['worker-manifest.json'])
    if manifest['sourceCommit'] != WORKER or len(manifest['files']) != 14:
        raise ValueError('Expected incumbent worker source and file count')
    old_worker = {name: pinned(args.receipt_archive / 'worker-incumbent' / name, digest)
                  for name, digest in manifest['files'].items() if name != GUARD}
    old_worker[GUARD] = before['worker-guard.mjs']
    if sha(old_worker[GUARD]) != manifest['files'][GUARD]:
        raise ValueError('Incumbent worker guard does not match manifest')
    new_guard = replace_once(old_worker[GUARD].decode(), f"LK1_UNPAID_FLOW_SHA256 = '{INCUMBENT}';",
                             f"LK1_UNPAID_FLOW_SHA256 = '{CANDIDATE}';").encode()
    old_worker['manifest.json'] = before['worker-manifest.json']
    manifest['files'][GUARD] = sha(new_guard)
    new_worker = dict(old_worker, **{GUARD: new_guard, 'manifest.json': json_bytes(manifest)})

    os.umask(0o077)
    args.output.mkdir()
    write_files(args.output / 'inverse/launcher', {
        **base_launcher, 'profiles.json': before['profiles.json'], 'select-profile.cjs': before['select-profile.cjs'],
    })
    write_files(args.output / 'forward/launcher', {
        'station-photo-settings.cjs': base_launcher['station-photo-settings.cjs'], **receipt,
        'profiles.json': json_bytes(profiles), 'select-profile.cjs': compose_selector(before['select-profile.cjs'].decode()).encode(),
        'control-mode.sealed': b'sealed\n',
    })
    write_files(args.output / 'inverse/worker', old_worker)
    write_files(args.output / 'forward/worker', new_worker)


if __name__ == '__main__':
    main()
