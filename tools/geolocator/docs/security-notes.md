# Security notes — credential storage

This app is **100% client-side** and stores the user-supplied API credentials below
in the browser's `localStorage`, scoped to the origin (domain) where the app is
hosted. They never leave the browser except as direct calls to the respective APIs.

## Keys stored

| Provider | localStorage key(s) | Purpose |
|----------|---------------------|---------|
| Mapillary | `geolocator_mapillaryToken` | Optional extra street-level search; sent as an `Authorization` header, never in the URL |

## Risk model
- Anyone with **access to the browser profile** (or a backup of it) on this origin
  can read these values from DevTools → Application → Local Storage. Treat them as
  **not secret from a profile owner**.

## Recommendations
- Do not enter credentials on **shared/public** machines.
- Use **domain-restricted** keys where the provider supports it.
- To clear everything: in DevTools → Application → Local Storage, right-click the
  origin and choose Clear.

Older Google Street View keys, Mapbox tokens and Mapillary OAuth credentials are deleted automatically
when the app starts. Google Street View is now only a link that opens Google Maps in a
new tab, so no Google key is needed.

The page also stores `geolocator_seenIntro` to remember that the introduction was hidden.

This is intentional for a no-backend static tool; the trade-off is documented here
rather than silently made.
