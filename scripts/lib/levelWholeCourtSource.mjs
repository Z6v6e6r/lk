import fs from 'node:fs';

const read = name => fs.readFileSync(new URL('../nodered_level_game_nodes/' + name + '.js', import.meta.url), 'utf8');

function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('LEVEL whole-court source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
}

export function levelWholeCourtSource(name, source) {
  source = replace(source,
    "  'contractVersion,action,operationId,draftId,stationId,roomId,startsAt,endsAt,amountMinor,currency',",
    "  'contractVersion,action,operationId,draftId,stationId,roomId,startsAt,endsAt,amountMinor,currency'"
    + " + (p && Object.hasOwn(p, 'levelRestriction') ? ',levelRestriction' : ''),");
  source = replace(source, "  return {\n    contractVersion: 1,\n    action: 'CREATE_GAME',\n    operationId: p.operationId,",
    "  const hasLevelRule = Object.hasOwn(p, 'levelRestriction');\n"
    + "  const explicit = hasLevelRule ? levelGameExplicit(p.levelRestriction) : null;\n"
    + "  if (hasLevelRule && !explicit) return null;\n"
    + "  return {\n    contractVersion: 1,\n    action: 'CREATE_GAME',\n    operationId: p.operationId,");
  source = replace(source, "    currency: 'RUB',\n  };\n};\nconst wholeCourtTargetMatches",
    "    currency: 'RUB',\n    ...(explicit ? { levelRestriction: explicit.rule } : {}),\n  };\n};\nconst wholeCourtTargetMatches");
  if (name === 'verify') return read('rule') + '\n' + source;

  source = replace(source, "if (op.phase === 'start') return http('profile', 'GET', userPath + '/profile', false);",
    read('wholeCourt') + "\nif (op.phase === 'start') return http('profile', 'GET', userPath + '/profile', false);");
  source = replace(source, "  return find('admitted', admissionKey);",
    "  op.levelProfilePhone = wholeCourtLevelProfilePhone(msg.payload);\n"
    + "  return find('admitted', admissionKey);");
  source = replace(source, "  return cas(\n    'admissionWrite',", "  return wholeCourtLevelGate('admission');\n}\nfunction wholeCourtLevelWriteAdmission() {\n  return cas(\n    'admissionWrite',");
  source = replace(source, "  return cas(\n    'claimed',", "  return wholeCourtLevelGate('claim');\n}\nfunction wholeCourtLevelClaim() {\n  return cas(\n    'claimed',");
  source = replace(source, "  const returnUrl = wholeCourtOrigin",
    "  if (!wholeCourtLevelMayDispatch()) return pending();\n  const returnUrl = wholeCourtOrigin");
  return [read('rule'), read('d04'), source].join('\n');
}
