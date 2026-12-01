import { readFileSync } from 'node:fs';
import { residencyReplace } from './residencyBookingSources.mjs';

const readback = readFileSync(new URL('../nodered_residency_booking_nodes/training_payment_replay.js', import.meta.url), 'utf8');
const ingress = 'if (ctx.step === "lk1_ingress_operation_find") {';
const confirmed = '    ctx.confirmedBookingId = operation.bookingId;\n    // Split join/create only:';
const resumeTrainingPayment = `    ctx.confirmedBookingId = operation.bookingId;
    if (residencyTrainingCheckoutScope(operation, quote)) return residencyTrainingReplayStart(operation);
    // Split join/create only:`;
const operationConfirmed = `    if (operation.state === "CONFIRMED" && ctx.confirmedBookingId) {
      if (ctx.lk1BeforeCreate === true) ctx.exerciseId = operation.exerciseId;
      return lk1Checkout(ctx);
    }`;
const operationReplay = `    if (operation.state === "CONFIRMED" && ctx.confirmedBookingId) {
      if (ctx.lk1BeforeCreate === true) ctx.exerciseId = operation.exerciseId;
      if (ctx.lk1.checkout && residencyTrainingCheckoutScope(operation, ctx.lk1)) return residencyTrainingReplayStart(operation);
      return lk1Checkout(ctx);
    }`;

export function composeResidencyTrainingPaymentReplayRouter(source) {
  source = residencyReplace(source, ingress, readback + '\n' + ingress);
  source = residencyReplace(source, confirmed, resumeTrainingPayment);
  return residencyReplace(source, operationConfirmed, operationReplay);
}

export function composeResidencyTrainingPaymentReplayFinalizer(source) {
  source = residencyReplace(source,
    '    const action = split.action === "create" || split.action === "join" ? split.action',
    '    const settledTrainingReplay = ctx.step === "lk1_residency_training_replay_transaction" && payload.paid === true;\n'
      + '    const action = split.action === "create" || split.action === "join" ? split.action');
  source = residencyReplace(source,
    '      paymentUrl: settledJoinReplay ? null : (payload.paymentUrl || checkout?.paymentUrl || null),',
    '      paymentUrl: settledJoinReplay || settledTrainingReplay ? null : (payload.paymentUrl || checkout?.paymentUrl || null),');
  return residencyReplace(source,
    '      selectedPaymentMode: settledJoinReplay || toPayMinor > 0 ? "one_time" : "subscription",',
    '      selectedPaymentMode: settledJoinReplay || settledTrainingReplay || toPayMinor > 0 ? "one_time" : "subscription",');
}
