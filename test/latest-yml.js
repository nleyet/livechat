'use strict';

// Décrit une version publiée, au format qu'attendent l'appli et les versions 1.x.
// Usage : node test/latest-yml.js installeur sortie.yml
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const [installer, output] = process.argv.slice(2);
const version = /^version = "(.*)"/m.exec(fs.readFileSync(path.join(__dirname, '..', 'Cargo.toml'), 'utf8'))[1];
const data = fs.readFileSync(installer);
const name = path.basename(installer);
const sha512 = crypto.createHash('sha512').update(data).digest('base64');
fs.writeFileSync(output, `version: ${version}
files:
  - url: ${name}
    sha512: ${sha512}
    size: ${data.length}
path: ${name}
sha512: ${sha512}
releaseDate: '${new Date().toISOString()}'
`);
