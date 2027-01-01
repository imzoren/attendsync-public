import fs from 'fs';
const s=fs.readFileSync('src/legacy.js','utf8');
const j=s.indexOf('function qrSvgResponse');
console.log(j, s.slice(j,j+1200));
const k=s.indexOf('function qrSvgResponseRaw');
console.log(k, s.slice(k,k+800));
