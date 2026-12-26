const fs = require('fs');
const esbuild = require('esbuild');
const read = f => fs.readFileSync(f, 'utf8');
const data = f => fs.readFileSync(f).toString('base64');

const app = esbuild.buildSync({
  entryPoints: ['game.js'],
  bundle: true,
  minify: true,
  write: false,
  legalComments: 'none',
}).outputFiles[0].text;

let html = read('ui.html')
  .replace('@anton', data('node_modules/@fontsource/anton/files/anton-latin-400-normal.woff2'))
  .replace('@barlow', data('node_modules/@fontsource/barlow/files/barlow-latin-700-normal.woff2'))
  .replace('@code', () => app.replace(/<\/script/gi, '<\\/script'));

if (html.includes('@city')) {
  html = html.replace('@city', data('city.png'));
}

html +=
  '\n<!--\n' +
  ['three', '@fontsource/anton', '@fontsource/barlow']
    .map(k => read('node_modules/' + k + '/LICENSE'))
    .join('\n')
    .replaceAll('--', '—') +
  '\n-->';

fs.writeFileSync('index.html', html);
