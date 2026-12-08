'use strict';
const status = document.getElementById('preview-status');
const frame = document.getElementById('preview-frame');
const decode = text => Uint8Array.from(atob(text), character => character.charCodeAt(0));
const blobUrl = (bytes, type) => URL.createObjectURL(new Blob([bytes], {type}));
const navigation = `<script>
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    const href = link?.getAttribute('href') || '';
    if (!/^(index|glavnaya)\\.html(?:#.*)?$/.test(href)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.parent.postMessage({type:'review-navigation', href}, window.location.origin);
  }, true);
<\/script>`;

async function unpack(data, key) {
  const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12)}, key, data.slice(12));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

async function openPreview() {
  const access = window.location.hash.slice(1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(access)) {
    status.textContent = 'Для просмотра откройте полную ссылку, которую вам прислали.';
    return;
  }
  const keyBytes = decode(access.replace(/-/g, '+').replace(/_/g, '/'));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const updates = await Promise.all(['v3-update.bin', 'v4-update.bin'].map(async name => {
    const response = await fetch(name);
    if (!response.ok) throw new Error('Preview revision unavailable');
    return unpack(await response.arrayBuffer(), key);
  }));
  const partCount = 21;
  let loaded = 0;
  const parts = await Promise.all(Array.from({length:partCount}, async (_, index) => {
    const name = `package-${String(index).padStart(2, '0')}.bin`;
    const response = await fetch(name);
    if (!response.ok) throw new Error('Preview download failed');
    const part = await response.arrayBuffer();
    loaded += 1;
    status.textContent = `Открываем макет… ${Math.round(100 * loaded / partCount)}%`;
    return part;
  }));
  const data = await new Blob(parts).arrayBuffer();
  const {pages, files, css} = await unpack(data, key);
  for (const update of updates) {
    Object.assign(pages, update.pages);
    Object.assign(files, update.files);
    Object.assign(css, update.css);
  }
  const urls = new Map(Object.entries(files).map(([name,[mime, bytes]]) => [name,blobUrl(decode(bytes),mime)]));
  for (const [name,text] of Object.entries(css)) {
    const sheet = text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (original, quote, reference) => {
      const target = urls.get(reference.trim().replace(/^assets\//,''));
      return target ? `url("${target}")` : original;
    });
    urls.set(name,blobUrl(sheet,'text/css'));
  }
  const documents = new Map(Object.entries(pages).map(([name,html]) => [name,blobUrl(html
    .replace(/assets\/([A-Za-z0-9_.-]+)/g, (original,file) => urls.get(file) || original)
    .replace("script-src 'self' file:", "script-src 'self' file: blob:")
    .replace("style-src 'self' file: data:", "style-src 'self' file: data: blob:")
    .replace("font-src 'self' file: data:", "font-src 'self' file: data: blob:")
    .replace('</head>', navigation + '</head>'),'text/html;charset=utf-8')]));
  function show(href) {
    const [page, anchor] = href.split('#',2);
    if (!documents.has(page)) return;
    frame.onload = () => {
      status.hidden = true;
      frame.hidden = false;
      if (anchor) frame.contentDocument.getElementById(anchor)?.scrollIntoView();
    };
    frame.src = documents.get(page);
  }
  window.addEventListener('message', event => {
    if (event.origin === window.location.origin && event.source === frame.contentWindow && event.data?.type === 'review-navigation') {
      show(event.data.href);
    }
  });
  show('index.html');
}

openPreview().catch(() => {
  status.textContent = 'Макет не открылся. Обновите страницу или проверьте, что ссылка открыта целиком.';
});
