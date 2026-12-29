import { once } from 'node:events';
import { createServer } from 'node:http';

const stage = '<div id="stage"></div>';
const content = '<h1 id="heading">Morning</h1><button id="info">Scroll to enter</button>';
const loader = '<div id="loader">Loading</div>';
const evening = `function evening() {
  document.querySelector('#stage').style.background = 'coral';
  document.querySelector('h1').textContent = 'Evening';
}`;

const pages = new Map([
  ['ordinary', content],
  ['active', stage + content + `<script>${evening}
    addEventListener('wheel', evening);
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

export async function serveOpenings(t) {
  const visits = [];
  const server = createServer(({ url }, res) => {
    const body = pages.get(url.slice(1));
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
      <body>${body}</body>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { origin: `http://127.0.0.1:${server.address().port}`, visits };
}
