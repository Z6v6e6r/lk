// Any persistence or transport failure replies without provider detail.
return raBoostReply(msg, 503, { code: 'RA_BOOST_CHECKOUT_UNAVAILABLE' });
