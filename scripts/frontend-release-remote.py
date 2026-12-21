"""Static-file publication only. All commands hold flock; a durable lease spans upload/smoke.
A missing bootstrap, unknown active bytes or abandoned lease blocks this release.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys

BUNDLES = ['bundle', 'games', 'tournaments', 'tournament-signup', 'group-schedule',
           'padel-day-schedule', 'tournament-subscription', 'tournament-subscription-referral',
           'onboarding', 'levels-info', 'communities']
FONTS = ['rf-dewi-ultrabold', 'rf-dewi-expanded-ultrabold-italic', 'SourceCodePro-Medium', 'SourceCodePro-Regular']
FILES = [x + '.js' for x in BUNDLES] + ['release.json'] + ['fonts/' + x + '.woff2' for x in FONTS]
DEV_FILES = [x + '-dev.js' for x in BUNDLES] + ['release-dev.json']

def namespace(channel):
    if channel == 'prod':
        return FILES, 'release.json', 'lk-frontend'
    if channel == 'dev':
        return DEV_FILES, 'release-dev.json', 'lk-frontend-dev'
    raise ValueError('Only the fixed prod or DEV static namespace is supported')

def sync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def write_json(path, data):
    temp = path.with_suffix('.tmp')
    with open(temp, 'x', encoding='utf8') as handle:
        json.dump(data, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)
    sync_dir(path.parent)

def inventory(path, channel='prod'):
    files, manifest_name, _ = namespace(channel)
    if path.is_symlink() or not path.is_dir():
        raise ValueError('Release directory must be a real directory')
    actual = {str(file.relative_to(path)) for file in path.rglob('*') if file.is_file() or file.is_symlink()}
    directories = {str(file.relative_to(path)) for file in path.rglob('*') if file.is_dir()}
    if directories != ({'fonts'} if channel == 'prod' else set()):
        raise ValueError('Unexpected static artifact directory')
    if actual != set(files):
        raise ValueError('Static namespace contains opposite-channel, academy or unrelated files; owner must isolate it first')
    hashes = {}
    for name in files:
        file = path / name
        if file.is_symlink() or not file.is_file() or file.stat().st_nlink != 1:
            raise ValueError('Missing or aliased artifact: ' + name)
        if name.startswith('fonts/') and (path / 'fonts').is_symlink():
            raise ValueError('Aliased fonts directory')
        hashes[name] = hashlib.sha256(file.read_bytes()).hexdigest()
    manifest = json.loads((path / manifest_name).read_text())
    if not re.fullmatch('[a-f0-9]{40}', str(manifest.get('sourceCommit', ''))) or manifest.get('sourceDirty') is not False:
        raise ValueError('Installed source provenance unavailable')
    if not re.fullmatch('[A-Za-z0-9._-]{1,100}', str(manifest.get('version', ''))):
        raise ValueError('Invalid release version')
    return {'source': manifest['sourceCommit'], 'version': manifest['version'], 'hashes': hashes}

# The helper is sent as standalone Python. Do not trust a candidate to
# declare its own minimum or rely on metadata from pre-upgrade releases.
FEATURES = {
  "bundle.js": [
    "/support/dialogs/photo-events",
    "includePhotos",
    "cabinetResidency",
    "buyResidency",
    "Цена недоступна",
    "/lk/subscriptions/trk-leto/purchase",
    "CUP_CANONICAL",
    "lkLevelBuild",
    "lkLevelRead",
    "Знаю свой уровень",
    "/lk/onboarding/level",
    "Идёт пересчёт уровней"
  ],
  "games.js": [
    "Плачу за всех",
    "Варианты стоимости личной доли",
    "Каждый за себя",
    "GAME_JOIN",
    "CUP_CANONICAL",
    "lkLevelBuild",
    "lkLevelRead"
  ],
  "tournaments.js": [
    "fprFinalTableAudit",
    "roundsPlayed",
    "CUP_CANONICAL",
    "lkLevelBuild",
    "lkLevelRead"
  ],
  "tournament-signup.js": [
    "fpr-v5-",
    "fprV5QuoteDigest",
    "resume-payment",
    "Резидентство",
    "/residency-7291/quote",
    "expectedResidency7291AmountMinor",
    "/checkout`",
    "Idempotency-Key",
    "PLAYER_LEVEL_REQUIRED",
    "Выбрать подписку РА",
    "lk-booking-attempt",
    "После активации вернитесь к турниру и проверьте цену."
  ],
  "group-schedule.js": [
    "fpr-v5-",
    "fprV5QuoteDigest",
    "resume-payment",
    "data-training-id",
    "lk-booking-attempt",
    "707b5c25-86e3-4ce7-a509-03fee3d193f1",
    "Выбрать подписку РА"
  ],
  "onboarding.js": [
    "CUP_CANONICAL",
    "Знаю свой уровень",
    "/lk/onboarding/level",
    "Идёт пересчёт уровней"
  ],
  "communities.js": [
    "CUP_CANONICAL",
    "lkLevelBuild",
    "lkLevelRead"
  ]
}

def feature_floor(name):
    return FEATURES.get(name.replace('-dev.js', '.js'), [])

def verify_features(previous, candidate, state, channel):
    # Only a new publication is subject to this gate. Inspect and rollback must
    # keep working for the immutable pre-upgrade release.
    files, manifest, _ = namespace(channel)
    before = json.loads((previous / manifest).read_text()).get('assetSources', {})
    release = json.loads((candidate / manifest).read_text())
    after = release.get('assetSources')
    inherited_release = release.get('inheritedRelease')
    prior = json.loads((previous / manifest).read_text())
    if inherited_release is not None and (inherited_release != prior['version']
            or release.get('inheritedManifestSha256') != hashlib.sha256((previous / manifest).read_bytes()).hexdigest()):
        raise ValueError('Inherited preimage drift')
    assets = {name for name in files if name.endswith('.js')}
    if not isinstance(after, dict) or set(after) != assets or not isinstance(before, dict) or set(before) - assets:
        raise ValueError('Missing or unknown widget provenance')
    changed = release.get('changedAssets', [])
    if inherited_release is not None and (not isinstance(changed, list) or not set(changed) < assets or not changed):
        raise ValueError('Invalid changed widget list')
    for name in assets:
        entry = after[name]
        old = before.get(name, {})
        if not isinstance(entry, dict) or not isinstance(old, dict):
            raise ValueError('Invalid widget provenance')
        if name in before and (old.get('sha256') != hashlib.sha256((previous / name).read_bytes()).hexdigest()
                or not re.fullmatch('[a-f0-9]{40}', str(old.get('sourceCommit', '')))):
            raise ValueError('Previous widget provenance mismatch: ' + name)
        if (entry.get('sha256') != state['hashes'][name]
                or not re.fullmatch('[a-f0-9]{40}', str(entry.get('sourceCommit', '')))):
            raise ValueError('Widget source or digest mismatch: ' + name)
        if inherited_release is not None and name not in changed:
            if (entry['sourceCommit'] != old.get('sourceCommit', prior['sourceCommit'])
                    or entry['sha256'] != hashlib.sha256((previous / name).read_bytes()).hexdigest()):
                raise ValueError('Unverified inherited asset: ' + name)
        elif entry['sourceCommit'] != state['source']:
            raise ValueError('Wrong widget source: ' + name)
        required = entry.get('requiredMarkers')
        inherited = before.get(name, {}).get('requiredMarkers', [])
        if (not isinstance(required, list) or not isinstance(inherited, list)
                or not all(isinstance(item, str) and item for item in required + inherited)
                or not set(inherited + feature_floor(name)).issubset(required)):
            raise ValueError('Widget dropped a protected feature: ' + name)
        code = (candidate / name).read_text()
        if any(marker not in code for marker in required):
            raise ValueError('Missing compiled feature: ' + name)

def run(request, parent=Path('/var/www/html'), channel='prod'):
    # parent injection is for local synthetic tests; CLI never accepts a remote root.
    parent = parent.resolve(strict=True)
    files, _, prefix = namespace(channel)
    active = parent / (prefix + '-current')
    releases = parent / (prefix + '-releases')
    if releases.is_symlink() or not releases.is_dir() or not active.is_symlink():
        raise ValueError('Owner bootstrap required: ' + prefix + '-current symlink and releases')
    lock = releases / '.lock'
    with open(lock, 'a') as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = active.resolve(strict=True)
        if current.parent != releases.resolve() or not re.fullmatch('[a-f0-9]{40}-[a-f0-9]{16}', current.name):
            raise ValueError('Active release is outside the approved static directory')
        state = inventory(current, channel)
        lease_path = releases / '.lease.json'
        op = request['op']
        if op == 'inspect':
            if lease_path.exists():
                raise ValueError('Existing release lease requires owner recovery')
            return state
        token = request.get('token', '')
        if not re.fullmatch('[a-f0-9]{32}', token):
            raise ValueError('Invalid lease token')
        if op == 'acquire':
            if lease_path.exists() or request['previous'] != state:
                raise ValueError('Release lease exists or installed preimage drifted')
            candidate = request['candidate']
            if not re.fullmatch('[a-f0-9]{40}-[a-f0-9]{16}', candidate):
                raise ValueError('Invalid candidate identity')
            destination = releases / candidate
            if destination.exists():
                raise ValueError('Candidate directory already exists')
            lease = {'token': token, 'previousPath': current.name, 'previous': state, 'candidate': candidate, 'phase': 'uploading'}
            write_json(lease_path, lease)
            destination.mkdir()
            sync_dir(releases)
            return {'destination': str(destination)}
        lease = json.loads(lease_path.read_text())
        if lease['token'] != token:
            raise ValueError('Lease ownership mismatch')
        previous = releases / lease['previousPath']
        candidate = releases / lease['candidate']
        if inventory(previous, channel) != lease['previous']:
            raise ValueError('Retained previous release drifted')
        if op == 'publish':
            if current != previous or state != lease['previous'] or lease['phase'] != 'uploading':
                raise ValueError('Installed preimage drifted before publication')
            candidate_state = inventory(candidate, channel)
            if candidate_state != request['expected'] or candidate_state['source'] != candidate.name[:40]:
                raise ValueError('Uploaded artifact mismatch')
            verify_features(previous, candidate, candidate_state, channel)
            # Freeze the exact candidate BEFORE the switch; interrupted publication is recoverable.
            lease.update({'expected': candidate_state, 'phase': 'publishing'})
            write_json(lease_path, lease)
            for name in files:
                with open(candidate / name, 'rb') as handle:
                    os.fsync(handle.fileno())
            if channel == 'prod':
                sync_dir(candidate / 'fonts')
            sync_dir(candidate)
            target = candidate
        elif op == 'rollback':
            if current == previous and state == lease['previous']:
                return {'restored': True, 'state': state}
            if current != candidate or state != lease.get('expected'):
                raise ValueError('Unknown live state: retain lease, do not overwrite')
            target = previous
        elif op == 'finish':
            expected = lease['previous'] if request.get('rolledBack') else lease.get('expected')
            target = previous if request.get('rolledBack') else candidate
            if current != target or state != expected:
                raise ValueError('Readback drift: retain lease')
            # Receipt before lease removal; unknown/interrupted states stay blocked.
            write_json(releases / (lease['candidate'] + '.receipt.json'), {'source': state['source'], 'state': state, 'rolledBack': request.get('rolledBack', False)})
            lease_path.unlink()
            sync_dir(releases)
            return {'finished': True}
        else:
            raise ValueError('Unknown operation')
        temporary = parent / ('.' + prefix + '-switch-' + token)
        os.symlink(target, temporary)
        os.replace(temporary, active)
        sync_dir(parent)
        return inventory(active.resolve(strict=True), channel)

if __name__ == '__main__':
    try:
        if sys.argv[1:] not in ([], ['--dev-only']):
            raise ValueError('Only --dev-only is accepted; remote root is fixed')
        print(json.dumps(run(json.load(sys.stdin), channel='dev' if sys.argv[1:] else 'prod')))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
