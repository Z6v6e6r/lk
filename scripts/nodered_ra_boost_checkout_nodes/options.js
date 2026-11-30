// CORS preflight and the inert GET probe cannot start a purchase or reveal status.
msg.statusCode = 204;
msg.headers = { ...raBoostHeaders, 'Access-Control-Max-Age': '600' };
msg.payload = '';
return msg;
