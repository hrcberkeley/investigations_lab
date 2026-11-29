# Production deployment

Release only a clean, reviewed Git commit. From the project directory, run:

```bash
npm run check
npm run release:check
```

Deploy only `index.html`, `protractor.png`, and `assets/`. Leave out `docs/` and `scripts/`. Do not publish local
archives, editor files, development scripts, or project backups. Set long-lived,
immutable cache headers only for versioned assets; keep `index.html` short-lived or
no-cache so it can point browsers at the current asset versions.

The document includes a browser CSP and referrer policy. The hosting layer must also
send these headers on every response:

```text
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(), camera=(), microphone=()
Content-Security-Policy: frame-ancestors 'self'; upgrade-insecure-requests
```

Merge the host CSP directives with the CSP in `index.html`; do not replace it with a
stricter policy without testing the map tiles, place search (Nominatim), Overpass,
Panoramax search and images, the Line of sight terrain and building tiles (Mapterhorn and
OpenFreeMap), and the optional Mapillary requests.
`frame-ancestors` must be supplied as an HTTP header because browsers ignore it in a
meta CSP. The page links `../shared/toolkit.css` and the shared fonts, so deploy it
inside the toolkit with the `shared/` folder beside it.

The bundled Turf build requires `unsafe-eval`, and the inline UI handlers require
`unsafe-inline`. Remove those exceptions only as part of a refactor that replaces the
Turf build and the inline handlers.

Before publishing publicly, provide an operator-owned privacy policy and a support
contact. It should state that selected locations are sent to map, search and imagery
providers, that those providers receive the user's IP address, that images remain local
unless saved in a project file, and how to clear locally stored tokens.
