      // The exact owner CAS and seat readback have finished. This says nothing
      // about a visit credit. Never ask the client to infer either from text.
      if (released === true && payload.bookingIds?.length === 1
        && payload.bookingIds[0] === ctx.releaseBookingId && payload.exerciseId === ctx.exerciseId) {
        payload.gameSeatReceipt = {
          state: 'RELEASED', bookingId: ctx.releaseBookingId, visitReturnVerified: false,
        };
      }
