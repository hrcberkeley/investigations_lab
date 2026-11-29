# Importing a CSV into Zeeschuim Surfer

Surfer reads any CSV file with one post per row, so you can use data from tools other than Zeeschuimer, such as a platform's research API, a scraper or a spreadsheet you built by hand. The file is read in your browser and is never uploaded.

## Preparing the file

The first row must hold the column names. Commas separate the columns, and a value that contains a comma or a line break must be wrapped in double quotes, as spreadsheet programs do when they save a CSV.

Five fields are required: the author's ID, the author's username, the post ID, the time of the post, and the text. If your data has no separate author ID, map the username column to both.

These fields are optional and add to what Surfer can show: likes, comments, shares or retweets, views, hashtags, mentions, follower count, verified status, location and a link to the original post. Hashtags and mentions can be listed in one column separated by commas or spaces, with or without the # and @. Verified status accepts yes/no, true/false or 1/0.

## Importing

1. Drop the CSV on the first screen or choose it with "Choose a file".
2. A dialog shows the first rows of the file and Surfer's guess for each field, based on common column names such as `created_at`, `screen_name` or `full_text`. Correct any wrong guess. The buttons under "Guess again for" re-run the guess with the column names typical of X/Twitter, Instagram or TikTok exports.
3. Pick the date format the time column uses: ISO 8601 (`2024-03-15T10:30:00Z`), Unix seconds, Unix milliseconds, US (`MM/DD/YYYY HH:mm:ss`) or European (`DD/MM/YYYY HH:mm:ss`).
4. Choose "Read the file". Surfer converts the rows and moves to the check screen, which says how many posts have a time, contain a link, or are reposts.

## What a CSV can and cannot show

Links are taken from the post text, so the shared-link check works when the text contains the URLs. The "Post URL" column is only used to link back to the original post. A CSV has no field for retweets or quotes, so the check for accounts reposting the same accounts cannot run on CSV data; use a Zeeschuimer X/Twitter export for that. Account creation dates are not imported from CSV either.

Rows that cannot be converted are skipped and counted in the browser console. Rows whose time cannot be read stay in the data, but they are left out of the timeline and the timing checks, and the check screen says how many there are.

## Limits

The CSV reader splits rows on line breaks before handling quotes, so a quoted value that contains a line break can split a post in two. If your texts contain line breaks, replace them with spaces before exporting. Very large CSV files are read on the page itself rather than in the background worker used for Zeeschuimer exports, so the page can pause briefly while a CSV of tens of thousands of rows is converted.
