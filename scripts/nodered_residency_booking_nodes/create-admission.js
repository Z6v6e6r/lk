// The split caller constructs both contexts on the server. In the advisory
// pass it leaves the action unset; the bound attempt explicitly books.
const residencyCreateProspective = (ctx, target) => ctx.managedAction === "CREATE_GAME"
  && ((ctx.caller === "split_create_readonly_preflight" && ctx.action === undefined)
    || (ctx.caller === "split" && ctx.action === "book" && ctx.lk1BeforeCreate === true))
  && ctx.exerciseId === `preflight:${ctx.operationId}`
  && target?.source === "SPLIT_SERVER_CREATE_CONTEXT"
  && resolveCategory(target) === "open_game"
  && residencyIdentity(ctx);
