// HTTP ingress is rebuilt from an allowlist. Phone and forged internal fields are ignored.
const auth = msg.req?.headers?.authorization;
const subscriptionId = msg.req?.query?.subId;
const batchIds = msg.req?.query?.subIds;
const batch = batchIds !== undefined;
delete msg._subscriptionBooking;
msg._subscriptionProduct = { caller: batch ? 'names' : 'name', step: 'start', tenantKey: 'iSkq6G',
  authHeader: typeof auth === 'string' ? auth : null,
  subscriptionId: typeof subscriptionId === 'string' ? subscriptionId : null,
  ...(batch ? { subscriptionIds: subscriptionId === undefined && typeof batchIds === 'string' ? batchIds : null } : {}),
  requestId: msg._msgid, startedAt: Date.now() };
return msg;
