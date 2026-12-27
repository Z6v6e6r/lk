// This legacy HTTP branch cannot supply a canonical level.
const participant = { ...msg.payload };
if (participant.client && typeof participant.client === "object") {
  participant.client = { ...participant.client };
  for (const key of ["phone", "phoneNorm", "mobile"]) delete participant.client[key];
}
for (const row of [participant, participant.client]) {
  if (row && typeof row === "object") {
    for (const key of ["customFields", "level", "levelLabel", "levelScore", "levelNumeric", "rating", "ratingSource", "ratingNumeric"]) delete row[key];
  }
}
msg.payload = { ...participant, rating: null, ratingNumeric: null, ratingSource: "unavailable" };
return [msg, null];
