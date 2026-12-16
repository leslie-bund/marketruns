var timestamp = Date.now();
var prefix = typeof TEST_EMAIL_PREFIX !== "undefined" ? TEST_EMAIL_PREFIX : "maestro.runner";
output.TEST_EMAIL = prefix + "." + timestamp + "@example.com";
