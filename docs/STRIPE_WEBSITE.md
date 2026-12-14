# Stripe business website (payouts / Dec 24)

Stripe flags `https://in-hand.app/` while it still shows GoDaddy **Launching Soon**.

## Do this now (same day)

### Option A — Recheck with the live Vercel site (fastest)

1. Open Stripe → business website field.
2. Set URL to: **https://in-hand-b5gm.vercel.app/site/**
3. Click **Recheck** / **Complete form**.

That page already has company description, how it works, fees (5% / $2), USPS labels, contact, terms, privacy, refunds.

### Option B — Fix `in-hand.app` permanently (required eventually)

Point the domain at Vercel (recommended):

1. Vercel → Project → Settings → Domains → add `in-hand.app` and `www.in-hand.app`.
2. At GoDaddy, replace the “Launching Soon” / Website Builder DNS with the A/CNAME records Vercel shows.
3. Remove or unpublish the GoDaddy Website Builder “Launching Soon” site.
4. After DNS propagates, open `https://in-hand.app/` — you should see the In Hand business page (not Launching Soon).
5. In Stripe, set website back to `https://in-hand.app/` and **Recheck**.

### Option C — Upload static files to GoDaddy

Upload everything in the repo folder `website/` to the GoDaddy web root (`index.html`, `privacy.html`, `terms.html`, `refunds.html`), replacing Launching Soon.

## Checklist covered on the site

- What In Hand is
- Buy / sell / trade + escrow
- Fees: 5% on sales, $2 per trade (USD)
- USPS Ground Advantage; labels generated in-app
- Contact: danny@in-hand.app
- Terms, Privacy, Refund & dispute (7-day window)
- App Store link
