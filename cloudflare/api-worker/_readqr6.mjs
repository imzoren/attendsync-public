import fs from 'fs';
const s=fs.readFileSync('src/legacy.js','utf8');
const j=s.indexOf('function svgForQrModules');
console.log(s.slice(j,j+1400));
