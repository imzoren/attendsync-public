import fs from 'fs';
const s=fs.readFileSync('src/legacy.js','utf8');
const i=s.indexOf("case 'serve_qr.php'");
console.log(s.slice(i+3600,i+5600));
