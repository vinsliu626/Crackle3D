import './ui/style.css';
import { App } from './app';
import { UI } from './ui/ui';

const canvas = document.getElementById('gl') as HTMLCanvasElement;
const root = document.getElementById('ui') as HTMLDivElement;
const app = new App(canvas, root);

app.start()
  .then(() => new UI(app, root).init())
  .catch((err) => {
    console.error(err);
    root.innerHTML = `<div class="fatal"><h2>无法启动</h2><p>${String(err?.message ?? err).replace(/[<>&]/g, '')}</p><p>需要支持 WebGL2 的浏览器（Chrome / Edge / Safari 15+ / Firefox）。</p></div>`;
  });

if (import.meta.env.DEV) (window as unknown as { __app: App }).__app = app;

// Offline support (PWA). Only in production builds so the dev server is never cached.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => { /* offline mode unavailable */ }); });
}
