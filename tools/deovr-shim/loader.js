// deovr-shim/loader.js — isolated world. Injects the adapter as a module from the extension, so
// it can import the vendored SDK (sdk/) by relative path. deovr.com sends no CSP.
(() => {
  const s = document.createElement('script');
  s.type = 'module';
  s.src = chrome.runtime.getURL('adapter.js');
  (document.head || document.documentElement).appendChild(s);
})();
