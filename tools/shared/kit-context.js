// Kit context strip: tells the user where a tool sits in the Investigations Lab method.
// Include with <script src="../shared/kit-context.js" data-tool="<id>" defer></script>.
// Styles are set through the CSSOM so it works under a strict style-src CSP and in tools
// that do not load toolkit.css.
(() => {
  const KIT = 'https://hrcberkeley.github.io/investigations_lab/';
  const STAGES = ['Frame', 'Find', 'Preserve', 'Verify', 'Analyze', 'Protect'];
  const VER = ['verification', 'Digital Verification'];
  // id: [stage number, worksheet [id, title] or null]
  const TOOLS = {
    queryforge: [2, ['searching', 'Searching for Data']],
    geolocator: [4, VER], autobolt: [4, null], kiln: [4, VER], skyline: [4, VER], 'ch-ch-changes': [4, VER],
    embedscape: [5, null], jepajepa: [5, null], videologue: [5, null], 'b-rag': [5, null], transcriber: [5, null],
    translate: [5, null], surfer: [5, null], events: [5, null],
    censorama: [6, ['threat-modeling', 'Psycho-Social Threat Modeling']], hrcshare: [6, null]
  };
  const me = document.currentScript;
  const entry = TOOLS[me && me.dataset.tool];
  if (!entry || document.querySelector('.kit-context')) return;
  const [n, sheet] = entry;

  const strip = document.createElement('div');
  strip.className = 'kit-context';
  strip.setAttribute('role', 'note');
  strip.setAttribute('aria-label', 'Place in the Investigations Lab method');
  strip.style.cssText = 'flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;' +
    'padding:5px 16px;min-height:32px;background:#fff;color:#4b5563;border-bottom:1px solid #cdd3db;' +
    'font-size:14px;line-height:1.45;font-weight:400;text-align:left;position:relative;z-index:1';

  const part = (...kids) => { const s = document.createElement('span'); s.append(...kids); return s; };
  const link = (href, text) => {
    const a = document.createElement('a');
    a.href = href; a.textContent = text;
    a.style.cssText = 'color:#1747a6;text-decoration:underline;text-underline-offset:2px';
    return a;
  };
  const narrow = matchMedia('(max-width: 640px)');
  const seps = [];
  const sep = () => { const s = part('·'); s.setAttribute('aria-hidden', 'true'); seps.push(s); return s; };
  // On phones each part takes its own line, so the separators would dangle.
  const fit = () => {
    seps.forEach(s => { s.style.display = narrow.matches ? 'none' : ''; });
    strip.style.flexDirection = narrow.matches ? 'column' : '';
    strip.style.alignItems = narrow.matches ? 'flex-start' : 'center';
  };

  const num = document.createElement('b');
  num.textContent = n;
  num.style.cssText = 'color:#c8102e;font-weight:700';
  const stage = part('Stage ', num, ` of 6, ${STAGES[n - 1]}`);
  stage.style.color = '#0f1720';
  stage.style.fontWeight = '600';
  const kids = [stage];
  if (sheet) kids.push(sep(), part('Method: ', link(`${KIT}sheets/${sheet[0]}.html`, `${sheet[1]} worksheet`)));
  kids.push(sep(), part('Part of the ', link(KIT, 'Investigations Lab kit')));
  strip.append(...kids);
  fit();
  narrow.addEventListener('change', fit);

  const place = () => {
    if (document.body.classList.contains('embed')) return; // Event Data Explorer's article embeds
    const bar = document.querySelector('header.bar');
    if (bar) return void bar.after(strip);
    // Apps that render their header later (AutoBolt is React): wait for it briefly.
    const mo = new MutationObserver(() => {
      const b = document.querySelector('header.bar');
      if (b) { mo.disconnect(); b.after(strip); }
    });
    mo.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => {
      mo.disconnect();
      if (!strip.isConnected) (document.querySelector('.app') || document.body).prepend(strip);
    }, 3000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', place);
  else place();
})();
