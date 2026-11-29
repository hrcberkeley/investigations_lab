# Zeeschuim Surfer

Zeeschuim Surfer looks for groups of social media accounts that act together. You open an export made with the Zeeschuimer browser extension (X/Twitter, TikTok or Instagram) or a CSV of posts, and Surfer checks which accounts post within seconds of each other, share the same rare links or repost the same accounts. It also maps who mentions, tags and amplifies whom, so you can see where those accounts sit in the wider conversation.

Surfer finds signals to investigate, not proof of coordination. Fan communities, newsrooms, campaigns with volunteers and people reacting to the same breaking news all act together without anything being inauthentic. Read the posts of any account Surfer flags before you draw a conclusion, and never publish a name on the strength of a score alone.

## What happens to your data

Your file is read in this browser and is never uploaded. Surfer is a static page with no server of its own. It contacts other servers only for the optional text-similarity check: the first time you run it, the browser downloads a 135 MB language model from huggingface.co and the model runtime from cdn.jsdelivr.net, and keeps both in its cache. No posts or results are sent to either. If you turn text similarity off in the detection settings, Surfer makes no network requests at all.

Exported reports are single HTML files with everything inside, including the graph library, so they open offline and contact no server.

## Getting started

1. Open the tool and drop a file on the first screen, or choose "Open the sample" to try an invented dataset.
2. The second screen says what Surfer understood: how many posts and accounts, the date range, and which signals the file can support. A file without links cannot show shared links, and only X/Twitter exports contain retweets.
3. Choose "Open the explorer". The network appears, with a timeline of posts above it.
4. Choose "Look for coordination". The results card lists the signals, strongest first, and the headline says how many accounts act together.
5. Switch "Connect accounts by" to "Accounts that act together" to see only the flagged accounts and the evidence that links them. Click any dot to read its posts.

## The signals

Surfer lists its signals in three groups, in order of how much weight they deserve.

### Acting together

These are the strongest signals, because they come from behaviour rather than wording. They follow the method of the Coordination Network Toolkit and CooRTweet: two accounts count as acting together when they do the same thing within a short time window of each other.

- **Synchronized posting.** Two accounts post within the time window of each other (five minutes by default) more than once.
- **Shared rare links.** Several accounts post the same link within the time window of each other, and the link is rare in the dataset: by default, fewer than half of all accounts ever posted it.
- **Reposting the same accounts.** Several accounts retweet or quote the same rarely amplified account within the time window. This needs an X/Twitter export.

The headline counts the accounts linked by any of these three signals and how many separate groups they form.

**When an account is flagged.** An account is flagged only if it acts together with others (posts in sync, shares the same rare links or reposts the same accounts within the time window), or shows at least two independent weaker signals; one weak signal alone, and rare hashtag combinations at any count, are listed in the account's details but do not flag it. The two text checks count as one signal. Rare hashtag combinations are context only because in ordinary data they fire on most accounts.

### Account behaviour

These describe single accounts or loose groups, and they are weaker on their own: posting bursts, unusually many posts, accounts created within a day of each other, and similar usernames. Rare combinations of hashtags are also listed, as context only. Account creation dates are usually only present in X/Twitter data.

### Similar text (secondary)

Surfer compares captions in two ways: with a multilingual language model that judges whether two posts mean nearly the same thing, and with a word-sequence check for posts built from one template. Treat both as secondary. Anyone can have a language model reword every post for free, so a group can act together without writing alike, and people who quote the same news write alike without acting together.

The model is `Xenova/paraphrase-multilingual-MiniLM-L12-v2`, pinned to one revision, which covers about 50 languages. It replaced the English-only `all-MiniLM-L6-v2` in November 2026. In a check on paraphrased and unrelated sentence pairs in English, Spanish, French, Arabic and Russian, the old model scored unrelated Arabic and Russian pairs above 0.6, which would have flagged unrelated posts; the new one scored every unrelated pair below 0.15 and every paraphrase between 0.57 and 0.98. Projects saved before the switch keep their results, but their stored text vectors are discarded and recomputed the next time you run the check.

### Scores

Each flagged account gets a score from 0 to 100. Acting-together signals weigh most (synchronized posting and shared rare links 30 points each, reposting 25), text similarity least (15). Several different signals on one account raise its score further. A score is a way to sort the list, not a probability.

## Settings

The strictness slider sets every threshold at once: lenient finds more groups and more false alarms, strict finds fewer and clearer ones. "Posted together within" sets the time window shared by the timing, link and repost checks. "All detection settings" opens every individual threshold, grouped the same way as the results, with a description on each label.

## Test the detectors

"Test the detectors" plants a made-up group of accounts in your data, runs the check and reports which signals caught them and how many of your real accounts were flagged alongside. Use it to see what a setting does before trusting it on a case. Planted posts are marked, can be removed with one click, and are never exported.

## Saving and exporting

- **Save the project** writes one compressed .json.gz file with the data, the results and your settings. Open it on the first screen to continue. Surfer also keeps a recovery copy in the browser while a long check runs, and offers to resume after a crash.
- **Download the report** writes a single HTML file with the summary, the flagged accounts and why, and an interactive graph. It works offline.
- **Download flagged accounts** writes a CSV with one row per flagged account, its score and its reasons.
- **Download the network** writes the current network as JSON.

## File formats

**Zeeschuimer exports** (.ndjson, one post per line, or .json) from X/Twitter, TikTok and Instagram. Surfer recognises the platform from each post.

**CSV files** with one post per row. Surfer guesses which column holds the author, time, text and other fields, and shows you its guesses to correct. See [CSV_IMPORT_GUIDE.md](CSV_IMPORT_GUIDE.md).

**Saved projects** (.json.gz or .json) made by Surfer.

## Large datasets

Reading, parsing and indexing a file run in a background worker, and so do the coordination check, community detection and network measures, so the page stays responsive and shows progress. Measured on a laptop with a generated 50,000-post X export (36 MB, 8,300 accounts): the file was read and indexed in about half a second with no main-thread pause over 50 ms, the network was built in about half a second, and the coordination check without text similarity took about 13 seconds with no pause over 150 ms. Text similarity is much slower, because every distinct caption goes through the model: about 25 seconds per 1,500 captions, so roughly a quarter of an hour for 50,000. Turn it off for a first pass on large files. Real Zeeschuimer exports carry much more data per post than the test file, so the same number of posts makes a larger file and takes longer to read. When very many weak links (similar text or hashtags) connect the flagged accounts, the network of accounts acting together keeps every acting-together link but only the first 300,000 weaker ones, so it can still be drawn.

## Limits

- Surfer only sees what is in the file. A Zeeschuimer export is whatever the browser happened to load, not a sample of the platform.
- The link and repost checks need links and reposts in the data. TikTok and Instagram exports rarely have reposts.
- Time windows are fixed per run. A group that posts at a steady hourly offset will be missed by the default five-minute window.
- On busy datasets, many unrelated accounts post within five minutes of each other more than once by chance. If the synchronized-posting count is large, shorten the window or raise the strictness, and look for groups that also share links or reposts.
- The account-behaviour and text checks fire on many ordinary accounts. One of them alone does not flag an account, but two together can, so look at the acting-together signals first.

## For developers

There is no build step: serve the folder with any static server and open `index.html`. `npm test` runs the Node tests for the pure modules (detectors, graph algorithms, codecs, table and timeline models, synthetic injection). `node tests/make-sample.mjs` regenerates the bundled sample; `node tests/make-sample.mjs 50000 /tmp/big.ndjson` writes a large file for load testing.

Main files in `assets/js/`: `app.js` wires the page; `import-worker.js` reads files; `cib-worker.js` runs the coordination check with the detectors in `cib-algorithms.js`; `graph-worker.js` runs community detection and network measures from `graph-algorithms.js`; `visualization.js` draws the network with cosmos.gl 2.5.0, vendored in `vendor/`; `report-generator.js` writes the HTML and CSV reports. `transformers.min.js` is a vendored copy of `@xenova/transformers` 2.17.2. The page uses the toolkit's shared stylesheet, `../shared/toolkit.css`.
