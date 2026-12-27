msg.payload = { clientId: msg._livePlayer?.clientId || null, rating: null, ratingNumeric: null, source: "UNAVAILABLE" };
return msg;
