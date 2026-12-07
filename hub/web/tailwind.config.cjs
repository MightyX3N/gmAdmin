//The panel's theme, scanning the hub's files too
const base = require('../../panel/tailwind.config.cjs');
module.exports = {
    ...base,
    content: [
        __dirname + '/src/**/*.{ts,tsx}',
        __dirname + '/../../panel/src/components/**/*.{ts,tsx}',
    ],
};
