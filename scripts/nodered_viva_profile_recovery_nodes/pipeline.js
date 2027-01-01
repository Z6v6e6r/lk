// Coarse suffix only. No full phone or CRM ID in Mongo command literals/slow-query logs.
// Each projected row stays inside this LK1 flow. Match the complete pair in response.js.
function recoveryPipeline(phone) {
  const pattern = phone.slice(-3).split('').join('[^0-9]*') + '[^0-9]*$';
  const possible = (field) => ({ $or: [
    { $not: [{ $in: [{ $type: field }, ['missing','null','string','double','long','int']] }] },
    { $regexMatch: {
      input: { $convert: { input: field, to: 'string', onNull: '', onError: '' } }, regex: pattern,
    } },
  ] });
  return [
    // Include archived and cancelled games. Neither status nor display eligibility establishes identity.
    { $project: { _id: 0, people: { $map: {
      input: { $filter: {
        input: { $concatArrays: [
          ['$organizer', { id: '$metadata.organizerId',
            phone: '$metadata.organizerPhone', phoneNorm: '$metadata.organizerPhoneNorm' }],
          { $cond: [{ $isArray: '$participants' }, '$participants', [null]] },
        ] },
        as: 'p', cond: { $or: [
          { $ne: [{ $type: '$$p' }, 'object'] }, possible('$$p.phone'), possible('$$p.phoneNorm'),
        ] },
      } },
      as: 'p', in: { id: '$$p.id', clientId: '$$p.clientId', playerId: '$$p.playerId', userId: '$$p.userId',
        phone: '$$p.phone', phoneNorm: '$$p.phoneNorm' },
    } } } },
    { $facet: {
      source: [{ $limit: 1 }, { $count: 'present' }],
      results: [{ $match: { 'people.0': { $exists: true } } }, { $limit: 1501 }],
    } },
  ];
}
