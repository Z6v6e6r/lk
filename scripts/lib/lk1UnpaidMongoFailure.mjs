const transientClasses = new Set([
  'MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError',
]);
const permanentClasses = new Set([
  'MongoParseError', 'MongoInvalidArgumentError', 'MongoCompatibilityError',
  'MongoMissingCredentialsError', 'MongoKerberosError', 'MongoAWSError',
  'MongoOIDCError', 'MongoAuthenticationError',
]);

export function mongoFailure(error) {
  const inspected = new Set();
  const pending = [error];
  let transient = false;
  while (pending.length) {
    const current = pending.pop();
    if (!current || inspected.has(current)) continue;
    inspected.add(current);
    const code = String(current.code ?? '');
    if (permanentClasses.has(current.name)
      || (current.name === 'MongoServerError' && ['13', '18', '334'].includes(code))
      || /^(ERR_(TLS|SSL)_|CERT_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$)/.test(code)) {
      return 'PERMANENT';
    }
    transient ||= transientClasses.has(current.name);
    pending.push(current.cause);
    for (const server of current.reason?.servers?.values?.() ?? []) pending.push(server.error);
  }
  return transient ? 'TRANSIENT' : null;
}
