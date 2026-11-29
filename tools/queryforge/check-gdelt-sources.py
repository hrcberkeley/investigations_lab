#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["aiohttp"]
# ///
"""
Check every domain in the GDELT source list for reachability and drop the
ones that don't answer. GDELT's list is a 2015-2021 snapshot; a meaningful
slice of 162k domains has gone dark since, and Query Forge has no way to
know that until something actually asks them — the app just hands out
dead links otherwise.

A GET is tried over HTTPS first, since that covers almost every live news
site in one round trip and doesn't download the page body (aiohttp returns
as soon as headers arrive; not reading the body means we never pull down
the full page). If that attempt raises rather than completes — timeout,
refused connection, TLS failure, DNS failure — plain HTTP is tried once as
a fallback, for the minority of older sites that never set up TLS. Any
HTTP response at all, even a 404 or 403, counts as "alive": we're checking
whether a server answers, not what it says.

Usage:
  uv run check-gdelt-sources.py                  # full run, ~162k domains
  uv run check-gdelt-sources.py --limit 500       # quick sanity check
  uv run check-gdelt-sources.py --dry-run         # check, print, write nothing
"""

import argparse
import asyncio
import csv
import json
import ssl
import sys
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

import aiohttp

HERE = Path(__file__).parent
IN_PATH = HERE / "data" / "gdelt-news-outlets-by-country.csv"
DEAD_PATH = HERE / "data" / "gdelt-dead-domains.csv"
COUNTS_PATH = HERE / "data" / "gdelt-country-counts.json"

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

# Deliberately not verifying certs: an expired or self-signed cert on an
# otherwise-live news site is still a live news site for our purposes.
INSECURE_SSL = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
INSECURE_SSL.check_hostname = False
INSECURE_SSL.verify_mode = ssl.CERT_NONE


async def check_domain(session, domain, timeout):
    for scheme in ("https", "http"):
        try:
            async with session.get(
                f"{scheme}://{domain}/",
                allow_redirects=True,
                ssl=INSECURE_SSL if scheme == "https" else False,
                timeout=timeout,
            ) as resp:
                return True, resp.status, scheme, None
        except Exception as e:
            last_err = f"{scheme}:{type(e).__name__}"
    return False, None, None, last_err


async def run(rows, concurrency, timeout_s, progress_every):
    sem = asyncio.Semaphore(concurrency)
    timeout = aiohttp.ClientTimeout(total=timeout_s, connect=timeout_s * 0.6)
    connector = aiohttp.TCPConnector(limit=concurrency, ttl_dns_cache=600)

    alive, dead = [], []
    done = 0
    t0 = time.time()

    async with aiohttp.ClientSession(connector=connector, headers={"User-Agent": UA}) as session:
        async def worker(row):
            nonlocal done
            async with sem:
                ok, status, scheme, err = await check_domain(session, row["domain"], timeout)
            done += 1
            if ok:
                alive.append(row)
            else:
                dead.append({**row, "error": err})
            if progress_every and (done % progress_every == 0 or done == len(rows)):
                elapsed = time.time() - t0
                rate = done / elapsed if elapsed else 0
                eta = (len(rows) - done) / rate if rate else 0
                print(f"  {done}/{len(rows)}  alive={len(alive)}  dead={len(dead)}  "
                      f"elapsed={elapsed:.0f}s  eta={eta:.0f}s", flush=True)

        await asyncio.gather(*(worker(r) for r in rows))

    return alive, dead, time.time() - t0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--limit", type=int, default=None, help="only check the first N domains (testing)")
    ap.add_argument("--concurrency", type=int, default=200)
    ap.add_argument("--timeout", type=float, default=10.0, help="seconds per attempt")
    ap.add_argument("--progress-every", type=int, default=2000)
    ap.add_argument("--dry-run", action="store_true", help="check and report, write nothing")
    args = ap.parse_args()

    if not IN_PATH.exists():
        sys.exit(f"Source list not found: {IN_PATH}")

    with IN_PATH.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if args.limit:
        rows = rows[: args.limit]

    print(f"Checking {len(rows)} domains — concurrency={args.concurrency}, "
          f"timeout={args.timeout}s{' (dry run)' if args.dry_run else ''}")

    alive, dead, elapsed = asyncio.run(
        run(rows, args.concurrency, args.timeout, args.progress_every)
    )

    print(f"\nDone in {elapsed:.0f}s — {len(alive)} alive, {len(dead)} dead "
          f"({len(dead) / len(rows) * 100:.1f}% of checked).")

    if dead:
        by_country = Counter(r["countrycode"] for r in dead)
        print("Dead domains by country (top 10):")
        for code, n in by_country.most_common(10):
            print(f"  {code}: {n}")

    if args.dry_run:
        print("\nDry run — no files written.")
        return

    alive.sort(key=lambda r: r["domain"])
    dead.sort(key=lambda r: r["domain"])

    if IN_PATH.exists():
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup = IN_PATH.with_name(f"{IN_PATH.stem}.bak-{stamp}{IN_PATH.suffix}")
        backup.write_bytes(IN_PATH.read_bytes())
        print(f"Backed up previous list to {backup.name}")

    with IN_PATH.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["domain", "countrycode", "cnt"])
        w.writeheader()
        w.writerows(alive)
    print(f"Wrote {len(alive)} live domains to {IN_PATH.relative_to(HERE)}")

    with DEAD_PATH.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["domain", "countrycode", "cnt", "error"])
        w.writeheader()
        w.writerows(dead)
    print(f"Wrote {len(dead)} dead domains to {DEAD_PATH.relative_to(HERE)} (for audit)")

    counts = Counter()
    for r in alive:
        counts[r["countrycode"]] += 1
    with COUNTS_PATH.open("w", encoding="utf-8") as f:
        json.dump(dict(sorted(counts.items())), f, indent=0, sort_keys=True)
    print(f"Regenerated {COUNTS_PATH.relative_to(HERE)} ({len(counts)} countries) "
          "so the app's country picker reflects the pruned list.")


if __name__ == "__main__":
    main()
