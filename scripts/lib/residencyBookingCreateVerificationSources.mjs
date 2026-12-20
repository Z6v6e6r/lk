import { residencyPreviewContextFailure } from './residencyBookingContext.mjs';
import { residencyReplace } from './residencyBookingSources.mjs';

function residencyCreateProofUnavailable(msg, expectedUrl) {
  return Boolean(expectedUrl && !msg.error && msg.statusCode === 503
    && msg.method === 'POST' && msg.url === expectedUrl && msg.responseUrl === expectedUrl);
}

export function composeResidencyCreateVerificationPreview(source) {
  const branch = "if (ctx.step==='residency_context') {";
  source = residencyReplace(source, branch, residencyCreateProofUnavailable.toString() + '\n' + branch);
  source = residencyReplace(source, "if (action==='JOIN_GAME') throw outsideJoinTerm;",
    "if (action==='JOIN_GAME' || action==='CREATE_GAME') throw outsideJoinTerm;");
  return residencyReplace(source,
    `    } else if (!config || msg.error || msg.statusCode!==200 || msg.method!=='POST'
      || msg.url!==config.url || msg.responseUrl!==config.url) failure='RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE';`,
    `    } else if (pending.action==='CREATE_GAME' && residencyCreateProofUnavailable(msg,config?.url)) {
      failure='RESIDENCY_BOOKING_CONTEXT_TEMPORARY';
    } else if (!config || msg.error || msg.statusCode!==200 || msg.method!=='POST'
      || msg.url!==config.url || msg.responseUrl!==config.url) failure='RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE';`);
}

export function composeResidencyCreateVerificationBooking(source) {
  const validator = 'function validateResidencyBookingContext(value, clientSubscriptionId, now, target = null, action = null) {';
  source = residencyReplace(source, validator, validator + '\n  const outsideCreateTerm = Symbol();');
  source = residencyReplace(source,
    `        || !rule.durationMinutes.includes(target.durationMinutes) || !Number.isFinite(starts) || starts<=now
        || starts<instant(i.activeFrom) || ends>instant(i.activeTo)) fail();`,
    `        || !rule.durationMinutes.includes(target.durationMinutes) || !Number.isFinite(starts) || starts<=now) fail();
      if (starts<instant(i.activeFrom) || ends>instant(i.activeTo)) {
        if (action==='CREATE_GAME') throw outsideCreateTerm;
        fail();
      }`);
  source = residencyReplace(source, '  } catch { fail(); }\n}', `  } catch (error) {
    if (error === outsideCreateTerm) throw new Error('SUBSCRIPTION_DATE_NOT_COVERED');
    fail();
  }
}`);
  const ensure = 'const residencyEnsure = (ctx,exercise,phase) => {';
  const helpers = [residencyCreateProofUnavailable, residencyPreviewContextFailure].map(fn => fn.toString()).join('\n');
  source = residencyReplace(source, ensure, helpers + '\n' + ensure);
  for (const indent of ['    ', '  ']) {
    source = residencyReplace(source, indent + "catch {return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_INVALID');}",
      indent + "catch (error) {return lk1Stop(ctx,ctx.managedAction==='CREATE_GAME'\n"
      + indent + "  ? residencyPreviewContextFailure(error) : 'RESIDENCY_BOOKING_CONTEXT_INVALID');}");
  }
  return residencyReplace(source,
    `  } else if (msg.error || msg.statusCode!==200 || msg.responseUrl!==ctx.residencyRequestUrl
    || msg.url!==ctx.residencyRequestUrl || msg.method!=='POST') return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE');`,
    `  } else if (ctx.managedAction==='CREATE_GAME' && residencyConfig(ctx)?.url===ctx.residencyRequestUrl
    && residencyCreateProofUnavailable(msg,ctx.residencyRequestUrl)) {
    return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_TEMPORARY');
  } else if (msg.error || msg.statusCode!==200 || msg.responseUrl!==ctx.residencyRequestUrl
    || msg.url!==ctx.residencyRequestUrl || msg.method!=='POST') return lk1Stop(ctx,'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE');`);
}
