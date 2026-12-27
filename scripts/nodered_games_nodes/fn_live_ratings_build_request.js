// Closed legacy branch. Never fetch a client profile for player levels.
msg.payload = { clientId: msg.payload?.clientId || null, rating: null, ratingNumeric: null, source: "UNAVAILABLE" };
return [null, msg, null];
