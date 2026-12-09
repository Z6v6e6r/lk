import { residencyReplace } from './residencyBookingSources.mjs';

// Keep the classification local to a response from the exact CUP request. A
// declined purchase, an invalid proof and a foreign redirect are never retried.
function classifyResidencyJoinProof(msg, expectedUrl) {
  const unavailable = { reason: 'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE', retryable: false };
  if (!expectedUrl || msg.method !== 'POST' || msg.url !== expectedUrl) return unavailable;
  const status = Number.isInteger(msg.statusCode) ? msg.statusCode : null;
  // Node-RED routes transport exceptions to Catch. Only HTTP responses reach
  // the normal router and are eligible for this retry.
  if (msg.error || msg.responseUrl !== expectedUrl) return unavailable;
  if (status === 200) return null;
  const code = typeof msg.payload?.code === 'string' ? msg.payload.code : null;
  if (status === 409 && code === 'RESIDENCY_EXACT_PAYMENT_AMOUNT_MISMATCH') {
    return { reason: 'RESIDENCY_BOOKING_PAYMENT_PROOF_CONFLICT', retryable: false, status, cupCode: code };
  }
  const transientCodes = ['RESIDENCY_SYNC_BINDING_CHANGED', 'RESIDENCY_SYNC_DEADLINE',
    'RESIDENCY_SYNC_PROVIDER_UNAVAILABLE', 'RESIDENCY_SYNC_REFRESH_CONFLICT'];
  const knownTransient = transientCodes.includes(code);
  if ([502, 503, 504].includes(status) && (code === null || knownTransient)) {
    return { reason: 'RESIDENCY_BOOKING_CONTEXT_TEMPORARY', retryable: true, status,
      ...(knownTransient ? { cupCode: code } : {}) };
  }
  return { ...unavailable, status };
}

function logResidencyJoinProof(node, phase, failure, retried) {
  try {
    node?.warn?.({
      event: 'residency_join_proof_failed',
      phase,
      reason: failure.reason,
      status: failure.status ?? null,
      cupCode: failure.cupCode ?? null,
      retried,
    });
  } catch { /* Logging must not alter payment admission. */ }
}

const helpers = [classifyResidencyJoinProof, logResidencyJoinProof].map(fn => fn.toString()).join('\n');

export function withResidencyJoinPreviewRecovery(source) {
  const request = `const requestResidencyJoinPreviewProof = (pending, config, timeout) => {
  delete msg.error;delete msg.responseUrl;delete msg.statusCode;
  msg.method='POST';msg.url=config.url;msg.payload={clientSubscriptionId:pending.id};
  msg.headers={Authorization:ctx.auth,'X-Subscriptions-Integration-Token':config.token,'Content-Type':'application/json',Accept:'application/json'};
  msg.requestTimeout=timeout;msg.followRedirects=false;msg.maxRedirects=0;
  return out(0);
};`;
  const before = "if (ctx.step==='residency_context') {";
  source = residencyReplace(source, before, helpers + '\n' + request + '\n' + before);
  source = residencyReplace(source,
    `    if (!config || msg.error || msg.statusCode!==200 || msg.method!=='POST'
      || msg.url!==config.url || msg.responseUrl!==config.url) failure='RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE';
    else {`,
    `    if (pending.action==='JOIN_GAME') {
      const refused=classifyResidencyJoinProof(msg,config?.url);
      if (refused) {
        const remaining=ctx.startedAt+28000-Date.now();
        const retry=refused.retryable && pending.retried!==true && remaining>=2000;
        logResidencyJoinProof(node,'preview',refused,retry);
        if (retry) {
          pending.retried=true;
          return requestResidencyJoinPreviewProof(pending,config,Math.min(9000,remaining));
        }
        failure=refused.reason;
      }
    } else if (!config || msg.error || msg.statusCode!==200 || msg.method!=='POST'
      || msg.url!==config.url || msg.responseUrl!==config.url) failure='RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE';
    if (!failure) {`);
  source = residencyReplace(source,
    `    ctx.residencyPending={id,target,action};ctx.step='residency_context';
    delete msg.error;delete msg.responseUrl;delete msg.statusCode;
    msg.method='POST';msg.url=config.url;msg.payload={clientSubscriptionId:id};
    msg.headers={Authorization:ctx.auth,'X-Subscriptions-Integration-Token':config.token,'Content-Type':'application/json',Accept:'application/json'};
    msg.requestTimeout=10000;msg.followRedirects=false;msg.maxRedirects=0;
    return out(0);`,
    `    ctx.residencyPending={id,target,action};ctx.step='residency_context';
    return requestResidencyJoinPreviewProof(ctx.residencyPending,config,10000);`);
  return residencyReplace(source, "  delete ctx.residencyPending;", "  msg.requestTimeout=10000;\n  delete ctx.residencyPending;");
}

export function withResidencyJoinBookingRecovery(source) {
  const before = 'const residencyEnsure = (ctx,exercise,phase) => {';
  source = residencyReplace(source, before, helpers + '\n' + before);
  source = residencyReplace(source,
    '  ctx.residencyRequestUrl=config.url;',
    `  ctx.residencyRequestUrl=config.url;
  if (ctx.managedAction==='JOIN_GAME') ctx.residencyJoinProofDeadline=Date.now()+18000;`);
  return residencyReplace(source,
    `  if (!residencyIdentity(ctx) || !['exercise','exercise_recheck'].includes(phase)
    || msg.error || msg.statusCode!==200 || msg.responseUrl!==ctx.residencyRequestUrl
    || msg.url!==ctx.residencyRequestUrl || msg.method!=='POST') return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE');`,
    `  if (!residencyIdentity(ctx) || !['exercise','exercise_recheck'].includes(phase)) {
    return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE');
  }
  if (ctx.managedAction==='JOIN_GAME') {
    const config=residencyConfig(ctx);
    const expectedUrl=config?.url===ctx.residencyRequestUrl ? config?.url : null;
    const failure=classifyResidencyJoinProof(msg,expectedUrl);
    if (failure) {
      const remaining=ctx.residencyJoinProofDeadline-Date.now();
      const retry=failure.retryable && ctx.residencyJoinProofRetried!==true && remaining>=2000;
      logResidencyJoinProof(node,phase,failure,retry);
      if (retry) {
        ctx.residencyJoinProofRetried=true;
        delete msg.responseUrl;
        const output=prepareManagedHttp(ctx,'residency_context','POST',config.url,{clientSubscriptionId:ctx.clientSubscriptionId},
          {Authorization:ctx.authHeader,'X-Subscriptions-Integration-Token':config.token,'Content-Type':'application/json',Accept:'application/json'});
        msg.requestTimeout=Math.min(9000,remaining);
        return output;
      }
      // Another request with the same operation can be in flight. Preserve the
      // gateway's pending response and the browser's payment ambiguity guard.
      return lk1Stop(ctx,failure.reason);
    }
    delete ctx.residencyJoinProofDeadline;
    msg.requestTimeout=10000;
  } else if (msg.error || msg.statusCode!==200 || msg.responseUrl!==ctx.residencyRequestUrl
    || msg.url!==ctx.residencyRequestUrl || msg.method!=='POST') return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE');`);
}
