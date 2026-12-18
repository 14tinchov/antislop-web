const sections = `<section>First section</section><section id="terminal">Final section</section>`;
const main = `<main data-root="main">${sections}</main>`;
const panel = '<aside><div data-root="panel">Floating panel</div></aside>';
const app = `body {height:100vh;padding-bottom:40px;overflow:visible}
  header {height:48px} nav {width:72px;height:calc(100vh - 48px)}
  main {position:fixed;inset:48px 0 0 80px;overflow:auto}`;
const title = '<header>Application title</header><nav>Sidebar</nav>';
const padded = 'height:400px;padding-bottom:400px';
const first = '<section>First section</section>';

function fixture(name, expected, markup, css) {
  const html = `<!doctype html><meta name="viewport" content="width=device-width">
    <style>
      body {margin:0}
      section {height:400px;background:#eee}
      aside {position:fixed;inset:0 35% 0 0}
      aside div {height:100%;overflow:auto;overscroll-behavior:contain;line-height:20px}
      aside div::after {content:"";display:block;height:800px}
      ${css}
    </style><body>${markup}</body>`;
  return Object.freeze({ name, expected, html });
}

export const cases = Object.freeze([
  fixture('transparent-wrapper', 'main', `<div>${title}</div>${main}`,
    `${app} body>div {height:100%} header {position:relative;z-index:1} nav {position:absolute}`),
  fixture('short-page', 'document', `<main>${sections}</main>${panel}`, '#terminal {height:40px}'),
  ...['visible', 'hidden'].flatMap(overflow => {
    const locked = overflow === 'hidden';
    const page = (name, markup, style, extra = '') =>
      fixture(locked ? `${name}-locked` : name, locked ? 'partial' : 'document', markup + panel,
        `body {${style};overflow:${overflow}} ${extra}`);
    return [
      fixture(`combined-shell-${overflow}`, 'main', title + main,
        `${app} body {margin:8px;padding-bottom:24px;overflow:${overflow}}`),
      page('direct-text', 'Line\n'.repeat(39) + 'Final line '.repeat(8), 'line-height:20px;white-space:pre'),
      page('bottom-padding', first, padded),
      page('aligned-footer', first + '<footer id="terminal">Read the last section</footer>',
        padded, 'footer {width:max-content;margin-left:auto}'),
      page('offset-panel', first, padded, 'aside {top:48px} section {background:none}'),
    ];
  }),
  fixture('nested-shell', 'main', `<div data-root="shell">${main}<div>Shell footer</div></div>`,
    `body>div {position:fixed;inset:0;overflow:auto}
     main {height:400px;overflow:auto} main+div {height:200px}`),
  fixture('replaced-root', 'partial', `${main}<script>
    const original = document.querySelector('main');
    original.addEventListener('scroll', () => original.replaceWith(original.cloneNode(true)), {once:true});
  </script>`, app),
  fixture('competing-travel', 'partial', `${main}<script>
    function blockMain(event) {
      event.preventDefault();
      document.querySelector('main').style.overflow = 'hidden';
    }
    for (const type of ['wheel', 'touchstart'])
      addEventListener(type, blockMain, {once:true, passive:false});
  </script>`, app),
]);
