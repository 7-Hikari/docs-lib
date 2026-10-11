const crypto = require('node:crypto');

const random = crypto.randomBytes(2).toString('hex');
console.log(random);
const date = Date.now().toString(36);
console.log(date)
