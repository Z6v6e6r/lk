function levelPadelDayProviderVerified(expectedUrl) {
  return !msg.error && msg.statusCode === 200 && msg.method === 'GET'
    && msg.url === expectedUrl && msg.responseUrl === expectedUrl
    && Array.isArray(msg.redirectList) && msg.redirectList.length === 0;
}
