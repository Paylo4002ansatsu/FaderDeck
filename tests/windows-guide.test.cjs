'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const docsGuidePath = path.join(root, 'docs', 'guia-midi-windows.html');
const clientGuidePath = path.join(root, 'client', 'guia-midi-windows.html');
const docsGuideCssPath = path.join(root, 'docs', 'guia-midi-windows.css');
const clientGuideCssPath = path.join(root, 'client', 'guia-midi-windows.css');
const reaperImages = ['reaper-inicio.png', ...[1, 2, 3, 4, 5, 6, 7].map((n) => `reaper${n}.png`)];
const requiredImages = [
  'guia-windows-loopmidi-porta.jpeg',
  'guia-windows-bandeja.jpeg',
  'guia-windows-autostart.jpeg',
  'churchdaw.jpeg',
  'kontakt_passo1.png',
  'kontakt_passo2.jpeg',
  ...reaperImages,
];

test('GitHub root README links to the Windows guide and local logo', () => {
  const readmePath = path.join(root, 'README.md');
  const readme = fs.readFileSync(readmePath, 'utf8');
  assert.match(readme, /^# FaderDeck$/m);
  assert.match(readme, /## Instalação e MIDI/);
  assert.match(readme, /loopMIDI/);
  assert.match(readme, /https:\/\/faderdeck\.com\.br\/guia-midi-windows\.html/);
  assert.equal(fs.existsSync(path.join(root, 'README-ponte.md')), false);

  const imagePaths = [...readme.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(imagePaths.length > 0);
  for (const imagePath of imagePaths) {
    assert.equal(
      fs.existsSync(path.join(root, imagePath)),
      true,
      `Imagem do README ausente: ${imagePath}`,
    );
  }
});

test('published and installed guides link home and include their Windows guide assets', () => {
  const docsGuide = fs.readFileSync(docsGuidePath, 'utf8');
  const clientGuide = fs.readFileSync(clientGuidePath, 'utf8');
  const docsGuideCss = fs.readFileSync(docsGuideCssPath, 'utf8');
  const clientGuideCss = fs.readFileSync(clientGuideCssPath, 'utf8');
  assert.equal(clientGuideCss, docsGuideCss);
  assert.match(docsGuide, /<a href="index\.html">Início<\/a>/);
  assert.match(clientGuide, /<a href="index\.html">Início<\/a>/);
  assert.match(docsGuide, /href="\/guia\/"/);
  assert.match(clientGuide, /href="https:\/\/faderdeck\.com\.br\/guia\/" target="_blank"/);
  for (const guide of [docsGuide, clientGuide]) {
    assert.match(guide, /<link rel="stylesheet" href="guia-midi-windows\.css"/);
    assert.doesNotMatch(guide, /<style[\s>]/);
  }
  assert.match(docsGuide, /class="brand-mark"[^>]*><img src="faderdeck-icon\.png"/);
  assert.match(docsGuideCss, /\.topbar nav a\s*\{[^}]*text-decoration:\s*none/s);
  assert.match(docsGuideCss, /\.topbar nav a:hover\s*\{[^}]*color:\s*var\(--teal\)/s);
  assert.match(docsGuideCss, /letter-spacing: 0\.005em/);
  assert.match(docsGuideCss, /\.step p\s*\{[^}]*line-height: 1\.75/s);
  assert.match(docsGuideCss, /figcaption\s*\{[^}]*font-size: 14px/s);
  assert.match(docsGuideCss, /\.contents a\s*\{[^}]*min-height: 44px/s);
  assert.match(docsGuideCss, /\.chip\s*\{[^}]*font-size: 14px/s);
  assert.match(docsGuideCss, /\.callout\s*\{[^}]*font-size: 14px/s);
  assert.match(docsGuideCss, /\.admin-label\s*\{[^}]*font-size: 14px/s);
  assert.match(docsGuideCss, /\.footer\s*\{[^}]*font-size: 14px/s);
  assert.deepEqual(
    fs.readFileSync(path.join(root, 'client', 'faderdeck-icon.png')),
    fs.readFileSync(path.join(root, 'docs', 'public', 'faderdeck-icon.png')),
  );

  const imageSources = [...docsGuide.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    imageSources.sort(),
    [
      'faderdeck-icon.png',
      'images/guia-windows-autostart.jpeg',
      'images/guia-windows-bandeja.jpeg',
      'images/guia-windows-loopmidi-porta.jpeg',
      'images/churchdaw.jpeg',
      'images/kontakt_passo1.png',
      'images/kontakt_passo2.jpeg',
      ...reaperImages.map((name) => `images/${name}`),
    ].sort(),
  );
  for (const guide of [docsGuide, clientGuide]) {
    const screenshots = [...guide.matchAll(/<img\b[^>]*src="[^"]*guia-windows-[^"]+"[^>]*>/g)].map(
      (match) => match[0],
    );
    assert.equal(screenshots.length, 3);
    for (const image of screenshots) {
      assert.match(image, /\balt="[^"]+"/);
      assert.match(image, /\bloading="lazy"/);
    }
    for (const imageName of [
      'churchdaw.jpeg',
      'kontakt_passo1.png',
      'kontakt_passo2.jpeg',
      ...reaperImages,
    ]) {
      const image = [...guide.matchAll(/<img\b[^>]*>/g)]
        .map((match) => match[0])
        .find((tag) => tag.includes(imageName));
      assert.ok(image, `Captura ausente: ${imageName}`);
      assert.match(image, /\balt="[^"]+"/);
      assert.match(image, /\bloading="lazy"/);
      assert.doesNotMatch(image.match(/\bsrc="([^"]+)"/)[1], /\s/);
    }
  }

  for (const imageName of requiredImages) {
    const docsImage = path.join(root, 'docs', 'images', imageName);
    const clientImage = path.join(root, 'client', 'guia-assets', imageName);
    assert.equal(fs.existsSync(docsImage), true, `Imagem Pages ausente: ${imageName}`);
    assert.equal(fs.existsSync(clientImage), true, `Imagem do app ausente: ${imageName}`);
    assert.deepEqual(fs.readFileSync(clientImage), fs.readFileSync(docsImage));
  }
});

test('guide documents verified Windows setup and all requested DAWs without inventing UI', () => {
  const guide = fs.readFileSync(docsGuidePath, 'utf8');
  const clientGuide = fs.readFileSync(clientGuidePath, 'utf8');
  for (const requiredText of [
    'New port-name',
    'FaderDeck',
    'Start minimized',
    'Autostart loopMIDI',
    'Conectar celular',
    'mesmo Wi-Fi',
    'REAPER',
    'ChurchDAW',
    'Kontakt',
    'FaderDeck Barramento',
    'Mapear MIDI',
    'loopMIDI',
    'MIDI Learn',
  ]) {
    assert.ok(guide.includes(requiredText), `Conteúdo obrigatório ausente: ${requiredText}`);
  }
  assert.equal(guide.includes('Auto detect'), false);
  assert.doesNotMatch(guide, /Ableton Live|FL Studio/i);
  assert.doesNotMatch(clientGuide, /Ableton Live|FL Studio/i);
  assert.equal(clientGuide.includes('Node.js no app desktop'), true);
});

test('both guides provide the same seven illustrated REAPER steps', () => {
  const sections = [docsGuidePath, clientGuidePath].map((guidePath) => {
    const guide = fs.readFileSync(guidePath, 'utf8');
    assert.match(guide, /href="#reaper"/);
    const section = guide.match(/<section class="daw-section" id="reaper"[\s\S]*?<\/section>/)?.[0];
    assert.ok(section);
    assert.match(section, /FaderDeck no computador antes de abrir o REAPER/);
    assert.match(section, /loopMIDI aberto com a porta <code>FaderDeck<\/code> ativa/);
    assert.equal([...section.matchAll(/<li>/g)].length, 7);
    const sources = [...section.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map((match) =>
      path.basename(match[1]),
    );
    assert.deepEqual(sources, reaperImages);
    for (const text of [
      'Options',
      'Settings...',
      'Preferences...',
      'Cmd+,',
      'Ctrl+P',
      'Enable input from this device',
      "Include input from this device in 'All MIDI Inputs'",
      'Enable input for control messages',
      'Show action list...',
      'Set volume for track',
      'MIDI CC/OSC only',
      'track 02',
      'track 03',
      'Mute, Solo e Pan',
      'Keyboard/MIDI/OSC Input',
      'Add...',
      'celular ou tablet',
      'Mantenha o REAPER respondendo em segundo plano',
      'Close audio device when stopped and application is inactive',
      'desmarque a primeira caixa',
      'Apply / OK',
      'em primeiro plano',
    ]) {
      assert.ok(section.includes(text), `Instrução REAPER ausente: ${text}`);
    }
    assert.match(section, /Audio\s*→\s*MIDI\s+Inputs/);
    return section.replaceAll('guia-assets/', 'images/');
  });
  assert.equal(sections[0], sections[1]);
});

test('compatibility messaging names the three supported products throughout the portal and app', () => {
  const site = fs.readFileSync(path.join(root, 'docs', 'index.html'), 'utf8');
  for (const region of ['inicio', 'compatibilidade', 'faq']) {
    const section = site.match(new RegExp(`<section[^>]*id="${region}"[\\s\\S]*?</section>`))?.[0];
    assert.ok(section);
    for (const product of ['ChurchDAW', 'Kontakt', 'REAPER']) assert.ok(section.includes(product));
  }
  const footer = site.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)?.[0];
  const appFiles = [
    footer,
    fs.readFileSync(path.join(root, 'client', 'index.html'), 'utf8'),
    fs.readFileSync(path.join(root, 'client', 'admin', 'index.html'), 'utf8'),
  ];
  for (const content of appFiles) {
    assert.ok(content);
    for (const product of ['ChurchDAW', 'Kontakt', 'REAPER']) assert.ok(content.includes(product));
  }
});

test('both guides show the DAW screenshots and Kontakt prerequisite in order', () => {
  for (const guidePath of [docsGuidePath, clientGuidePath]) {
    const guide = fs.readFileSync(guidePath, 'utf8');
    const kontakt = guide.match(
      /<section class="daw-section" id="kontakt"[\s\S]*?<\/section>/,
    )?.[0];
    const church = guide.match(
      /<section class="daw-section" id="churchdaw"[\s\S]*?<\/section>/,
    )?.[0];
    assert.ok(kontakt);
    assert.ok(church);
    assert.match(kontakt, /FaderDeck rodando[\s\S]*ANTES[\s\S]*abrir o Kontakt/);
    assert.match(kontakt, /loopMIDI esteja ativo/);
    assert.match(kontakt, /Kontakt já estiver aberto, feche-o e abra novamente/);
    assert.ok(kontakt.indexOf('ANTES') < kontakt.indexOf('kontakt_passo1.png'));
    assert.ok(kontakt.indexOf('kontakt_passo1.png') < kontakt.indexOf('kontakt_passo2.jpeg'));
    for (const text of [
      'Options',
      'Inputs',
      'Device name',
      'Off',
      'Status',
      'Port A',
      'Close',
      'MIDI Learn',
    ]) {
      assert.ok(kontakt.includes(text), `Instrução Kontakt ausente: ${text}`);
    }
    assert.equal([...church.matchAll(/<li>/g)].length, 2);
    for (const text of [
      'TECLADO',
      'FaderDeck Barramento',
      'Windows',
      'FERRAMENTAS',
      'Mapear MIDI',
      'celular',
    ]) {
      assert.ok(church.includes(text), `Instrução ChurchDAW ausente: ${text}`);
    }
    assert.match(church, /churchdaw\.jpeg/);
  }
});

test('installed and published guides provide the same practical MIDI Learn tip', () => {
  const guides = [docsGuidePath, clientGuidePath].map((guidePath) =>
    fs.readFileSync(guidePath, 'utf8'),
  );
  const tips = guides.map(
    (guide) => guide.match(/<aside class="mapping-tip"[\s\S]*?<\/aside>/)?.[0],
  );
  assert.ok(tips[0]);
  assert.ok(tips[1]);
  const normalize = (html) => html.replace(/>\s+/g, '>').replace(/\s+</g, '<').replace(/\s+/g, ' ');
  assert.equal(normalize(tips[0]), normalize(tips[1]));
  assert.match(tips[0], /id="dica-midi-learn"/);
  assert.match(tips[0], /15% a 30%/);
  assert.match(tips[0], /CC contínuo ou absoluto/);
  assert.equal([...tips[0].matchAll(/<li>/g)].length, 4);
  assert.match(
    fs.readFileSync(path.join(root, 'docs', 'index.html'), 'utf8'),
    /guia-midi-windows\.html#dica-midi-learn/,
  );
});

test('guide route is declared and Electron packaging includes client guide assets', () => {
  const routes = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'manus-routes.json'), 'utf8'));
  assert.ok(routes.routes.some((route) => route.path === '/guia-midi-windows.html'));

  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(packageJson.build.files.includes('client/**/*'));
});
