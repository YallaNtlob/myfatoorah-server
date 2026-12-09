# Yalla Ntlob — Private customer feedback (development branch)

## What the code does
- Leaves existing delivery confirmation emails intact.
- When the operator marks a **MyFatoorah** order delivered, after the delivery email succeeds, records a `YN_FB_DUE_...` tag for 24 hours later on that Shopify order.
- The scheduler endpoint checks for due orders, sends one review email with three rating choices, and records `YN_FB_SENT`.
- A rating link first displays a confirmation page (so email security scanners won't record a vote), then saves a private Shopify order tag. Results are visible only through the existing authenticated delivery admin at `/admin-delivery/feedback`.
- A durable `YN_FB_SENDING` marker prevents automatic re-sends after an ambiguous SMTP outcome. Investigate any such marker manually by examining SMTP logs before making changes.
- A toggle keeps review sending and clicking **disabled by default**.

## Before enabling anything
1. Keep Render production on `main`. Review the changes in the `customer-feedback` branch; do not merge until tested in a separate staging service with test Shopify data and a test mailbox.
2. The repository is PUBLIC. Never paste `.env` files, Shopify tokens, SMTP credentials or secrets into code, screenshots, commits, or chat. Rotate any credentials if exposed.
3. Set these **only in Render environment variables**, not GitHub source:
   - `FEEDBACK_ENABLED=true` **only when ready to send for real**
   - `FEEDBACK_SECRET`: randomly generated 32+ alphanumeric characters, used to sign email links
   - `FEEDBACK_CRON_SECRET`: different randomly generated 32+ alphanumeric characters
   - `PUBLIC_BASE_URL=https://YOUR-SERVICE.onrender.com` (HTTPS)
   - Existing `SHOPIFY_STORE`, `SHOPIFY_TOKEN`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `ADMIN_PASSWORD` must be valid.
4. Install a **reliable external scheduler** that sends **POST** every 15–30 minutes to `https://YOUR-SERVICE.onrender.com/internal/feedback-dispatch` with header `x-feedback-cron-secret: <FEEDBACK_CRON_SECRET>`. Do not put secret in query string or a public file. Render web service does NOT automatically run this task; no emails are sent without the scheduler.
5. Each time the job succeeds, response includes `scanned`, `sent`, `skipped`, `uncertain`, `errors`. Alert on nonzero `uncertain` or `errors` and inspect the server logs.
6. Configure a separate staging service and a single test order/email to validate end-to-end before connecting to production. Beware that this code stores feedback state as Shopify tags and thus uses Shopify Admin read/write orders rights. A staging service pointing at the production Shopify store is NOT a safe isolated test.

## Important limitations
- **No customer messages are sent on upload.** Production code runs only if merged/deployed, variables set, and scheduler configured.
- Scheduler reads at most 2,500 orders from the **last 45 days**, newest first. Adjust this or use a cursor/indexed database for higher volume. Status may be late by the scheduler's interval.
- The review captures the purchaser's **overall order experience**, not the individual restaurant or product, and is never published on storefront pages.
- The review confirmation URL expires after 30 days. Each order accepts one rating; repeat clicks do not duplicate reviews.
- This prototype does not yet include a global unsubscribe/preference-management flow. Add customer-level suppression before production use where applicable.
- Tagged statuses are visible to admins and any third-party Shopify apps with order access (private from storefront, not cryptographically private data).
- A paid email provider and consent/compliance review may be required based on customer locations and message classification.
