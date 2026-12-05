  // Only an exact FutureVisibility row enters this additional compare-and-swap.
  if (Object.hasOwn(row, "futureVisibilityWrite")) {
    const marker = row.futureVisibilityWrite;
    const booking = row.booking;
    const settings = row.settings;
    const metadata = row.metadata;
    const organizer = row.organizer;
    const exerciseId = booking?.exerciseId;
    const expectedDedupe = "viva:" + exerciseId;
    const expectedId = typeof row.tenantKey === "string"
      ? "lk_game_v1:" + row.tenantKey.length + ":" + row.tenantKey + ":dedupe:" + expectedDedupe.length + ":" + expectedDedupe
      : null;
    const rule = settings?.levelRestriction;
    const bound = value => typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 7
      && Number(value.toFixed(5)) === value;
    const validRule = rule === null || (rule?.schemaVersion === 1 && bound(rule.minLevel) && bound(rule.maxLevel)
      && rule.minLevel <= rule.maxLevel && Object.keys(rule).sort().join(",") === "maxLevel,minLevel,schemaVersion");
    if (marker?.version !== 1 || !["createReceipt", "paymentRef", "bookingId"].includes(marker.operationKind)
      || !validPart(marker.operationId) || !validPart(marker.attemptId) || !/^[a-f0-9]{64}$/.test(marker.intentHash || "")
      || row.createdByFlow !== true || row._id !== expectedId || row.dedupeKey !== expectedDedupe
      || !validPart(exerciseId) || booking.vivaExerciseId !== exerciseId || metadata?.vivaExerciseId !== exerciseId
      || metadata.exerciseId !== exerciseId || !Number.isFinite(booking.startTs) || !(booking.endTs > booking.startTs)
      || !row.resultRosterSnapshot || typeof row.resultRosterSnapshot !== "object"
      || !organizer || typeof organizer !== "object" || Array.isArray(organizer)
      || !settings || !validRule || !["PAYMENT_PENDING", "PAID"].includes(row.status)) {
      return reply(409, "LK_CONFIRM_TARGET_UNVERIFIED");
    }

    // The existing receipt ID and intent stay tied to the same paymentRef.
    // An already-paid row can only reconcile the existing receipt.
    if (row.status === "PAID") context.recoveryOnly = true;
    const hasRosterOwner = Object.hasOwn(metadata, "levelRosterOwner");
    Object.assign(context.business[0], {
      futureVisibilityWrite: marker, dedupeKey: row.dedupeKey, organizer, booking, settings,
      resultRosterSnapshot: row.resultRosterSnapshot,
      "metadata.exerciseId": exerciseId, "metadata.vivaExerciseId": exerciseId,
      "metadata.levelRosterOwner": hasRosterOwner ? metadata.levelRosterOwner : { $exists: false },
    });
    const write = context.business[1].$set;
    delete write.settings;
    delete write.booking;
    delete write.organizer;
    delete write.dedupeKey;
    delete write.resultRosterSnapshot;
    write.metadata = { ...write.metadata, exerciseId, vivaExerciseId: exerciseId };
    if (hasRosterOwner) write.metadata.levelRosterOwner = metadata.levelRosterOwner;
    else delete write.metadata.levelRosterOwner;
    if (write.metadata.splitPayment) {
      write.metadata.splitPayment = { ...write.metadata.splitPayment, exerciseId, vivaExerciseId: exerciseId };
    }
    const { phone: _phone, phoneNorm: _phoneNorm, ...publicOrganizer } = organizer;
    Object.assign(context.response.payload, {
      booking, settings, organizer: publicOrganizer, dedupeKey: row.dedupeKey, metadata: write.metadata,
    });
  }
