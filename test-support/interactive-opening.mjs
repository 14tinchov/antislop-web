import { once } from 'node:events';
import { createServer } from 'node:http';

const stage = '<div id="stage"></div>';
const content = '<h1 id="heading">Morning</h1><button id="info">Scroll to enter</button>';
const loader = '<div id="loader">Loading</div>';
const evening = `function evening() {
  document.querySelector('#stage').style.background = 'coral';
  document.querySelector('h1').textContent = 'Evening';
}`;

const active = stage + content + `<script>${evening}
  addEventListener('wheel', evening);
</script>`;
const particles = `<style>
  #stage::after { content: ""; position: absolute; top: 60%; width: 8px; height: 8px;
    border-radius: 50%; background: white; animation: float 2s linear infinite }
  @keyframes float { to { transform: translateX(90vw) } }
</style>`;
const texture = size => `<i style="position:absolute;inset:0;pointer-events:none;background-size:154.88px"></i>
  <script>
    const tile = document.createElement('canvas');
    tile.width = tile.height = 128;
    tile.getContext('2d').fillRect(0, 0, ${size}, ${size});
    tile.toBlob(blob => document.querySelector('i').style.backgroundImage =
      'url(' + URL.createObjectURL(blob) + ')');
  </script>`;
const pages = new Map([
  ['ordinary', content],
  ['active', active],
  ['mixed-opening', active + '<style>@media (width: 768px) { #stage { display: none } }</style>'],
  ['reload', active + `<script>addEventListener('wheel', () => location.reload());</script>`],
  ...['body', 'button', 'loading', 'animated'].map(owner => [`pseudo-${owner}`, active + `<style id="veil">
    ${owner === 'body' ? 'body' : 'button'}::after {content:"${['loading', 'animated'].includes(owner) ? 'Loading...' : ''}";
    font-size:36px;position:fixed;inset:0;pointer-events:none;
    z-index:10;background:linear-gradient(white,white)}
    ${owner === 'animated' ? `button::after {background:white repeating-linear-gradient(120deg,#aaa 0px 10px,#555 10px 20px)
      0 40px / 100px 15px no-repeat;animation:load 1.1s infinite linear}
      @keyframes load {to {background-position:90px 40px}}` : ''}</style>
    <script>addEventListener('wheel', () => document.querySelector('#veil').remove());</script>`]),
  ...['auto', '0', '10'].map(z => [`gradient-${z}`, active + `<div id="veil" style="position:fixed;inset:0;
    pointer-events:none;z-index:${z};background:linear-gradient(white,white)"></div>
    <script>addEventListener('wheel', () => document.querySelector('#veil').remove());</script>`]),
  ['particles', active + particles + texture(2) +
    '<div inert style="visibility:hidden"><aside role="dialog" aria-modal="true">Details</aside></div>'],
  ['opaque-tile', active + texture(128)],
  ['scaled-tile', active + `<div style="position:absolute;inset:0;pointer-events:none;transform-origin:0 0;transform:scale(300)">${texture(4)}</div>`],
  ['visible-dialog-child', active + `<div inert style="visibility:hidden"><aside role="dialog" aria-modal="true">
    <div style="visibility:visible;position:fixed;inset:10%;background:white;pointer-events:none">Continue</div>
  </aside></div>`],
  ['delayed-stage', delay => active + `<script>
    const scene = document.querySelector('#stage');
    scene.style.background = 'navy';
    setTimeout(() => scene.style.background = 'skyblue', ${delay});
    addEventListener('pointermove', () => document.querySelector('#info').remove());
  </script>`],
  ['ambient', stage + content + particles],
  ['interrupted', active + `<script>
    addEventListener('wheel', () => {
      const dialog = document.body.appendChild(document.createElement('dialog'));
      dialog.textContent = 'Choose an option';
      dialog.showModal();
    });
  </script>`],
  ['replaced', active + `<script>
    addEventListener('wheel', () => location.replace(URL.createObjectURL(
      new Blob([document.documentElement.outerHTML], {type: 'text/html'}))));
  </script>`],
  ['inert', stage + content],
  ['choice', stage + `<h1 id="heading">Morning</h1>
    <button id="silent">Continue silently</button>
    <button id="audio">Continue with sound</button>
    <a id="credits" href="#credits">Credits</a>
    <script>${evening}
      for (const button of document.querySelectorAll('button')) {
        button.onclick = () => {
          document.body.dataset.sound = button.id;
          evening();
        };
      }
    </script>`],
  ['loader', content + loader],
  ['opaque', content + '<div id="loader" style="pointer-events:none"></div>'],
  ['fade', content + loader + `<script>
    const cover = document.querySelector('#loader');
    cover.style.pointerEvents = 'none';
    cover.animate([{opacity: 1}, {opacity: 0}], {delay: 300, duration: 300, fill: 'both'});
  </script>`],
  ['dialog', content + `<div role="dialog" aria-modal="true" id="dialog">
    Cookies <button id="decline">Decline</button></div>`],
  ['drift', stage + content + `<script>
    document.querySelector('#stage').animate([{backgroundColor: 'skyblue'}, {backgroundColor: 'coral'}],
      {delay: 2000, duration: 1000, fill: 'both'});
  </script>`],
  ['missing', content + '<img hidden src="/missing.png" alt="">'],
]);

export async function serveOpenings(t, { recordInputs = false, stageDelay = () => 2400 } = {}) {
  const visits = [];
  const inputs = [];
  const server = createServer(({ url }, res) => {
    if (recordInputs && url.startsWith('/input/')) {
      inputs.push(url.slice('/input/'.length));
      return res.writeHead(204).end();
    }
    const template = pages.get(url.slice(1));
    const body = typeof template === 'function' ? template(stageDelay(visits.length)) : template;
    if (!body) return res.writeHead(url === '/favicon.ico' ? 204 : 404).end();
    visits.push(url);
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        html { overscroll-behavior: none }
        body { margin: 0; height: 100vh; background: skyblue }
        #stage, #loader, #dialog { position: fixed; inset: 0; background: skyblue }
        #loader, #dialog { z-index: 1; background: white }
        h1, button, a { position: relative; margin: 0 }
        #stage + h1::after {
          content: ""; position: absolute; top: 0; left: 3.5em; width: 1em; height: 1em;
          border-radius: 50%; background: gold; pointer-events: none;
        }
        @media (orientation: portrait) { #silent, #audio { display: block } }
      </style>
      <body>${recordInputs ? `<script>
        for (const type of ['click', 'wheel']) addEventListener(type, event =>
          navigator.sendBeacon('/input/${visits.length}/' + innerWidth + '/' + type + '/' + event.isTrusted), true);
      </script>` : ''}${body}</body>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { origin: `http://127.0.0.1:${server.address().port}`, visits, inputs };
}
