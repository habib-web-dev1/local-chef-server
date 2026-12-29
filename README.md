<div align="center">

<img src="https://raw.githubusercontent.com/habib-web-dev1/local-chef-client/main/public/icon-192.png" width="88" alt="LocalChef Bazaar">

# LocalChef Bazaar · API

**One checkout across independent kitchens, with separate orders, schedules and refunds.**

[![Open marketplace](https://img.shields.io/badge/Open_marketplace-103E33?style=for-the-badge&logo=vercel)](https://local-chef-client.vercel.app/)
[![Client repository](https://img.shields.io/badge/Client_repository-24292f?style=for-the-badge&logo=github)](https://github.com/habib-web-dev1/local-chef-client)
[![Stripe test mode](https://img.shields.io/badge/Stripe-test_mode-635BFF?style=for-the-badge&logo=stripe&logoColor=white)](https://local-chef-client.vercel.app/terms)

[API health](https://local-chef-bazar-server-silk.vercel.app/) · [Public menu](https://local-chef-bazar-server-silk.vercel.app/meals?limit=3) · [Run locally](#run-locally) · [API guide](#api-guide)

</div>

---

This repository powers [LocalChef Bazaar](https://local-chef-client.vercel.app/), a marketplace for home-cooked meals. It coordinates kitchen schedules and stock, verifies payments, tracks individual deliveries and keeps private chef credentials separate from public listings.

**Node.js** · **Express 5** · **MongoDB 7 driver** · **Firebase Admin** · **Stripe** · **Sharp** · **PDFKit** · **Web Push**

## How an order moves through LocalChef

```mermaid
sequenceDiagram
    participant Buyer as Customer
    participant API as Express API
    participant DB as MongoDB
    participant Pay as Stripe test
    participant Chef as Kitchen
    Buyer->>API: Submit cart, delivery and expected total
    API->>DB: Check prices, zones, capacity and stock
    API->>DB: Reserve stock and insert one order per kitchen
    alt Card checkout
        API->>Pay: Create checkout session
        Pay->>API: Signed payment event
        API->>DB: Settle matching orders once
    else Cash on delivery
        API->>DB: Mark cash due
    end
    API->>Chef: Notify kitchen
    Chef->>API: Accept, prepare, dispatch and deliver
    API->>Buyer: Order updates and receipt
```

- **Checkout** groups dishes by chef. Each group uses its highest applicable delivery fee. The server recalculates prices and checks the expected total before committing.
- **Scheduling** combines delivery zones, local kitchen hours, lead time, closed dates and capacity. MongoDB transactions serialize competing reservations for the last slot.
- **Payments** use Stripe test checkout or cash on delivery. A chef confirms the exact cash amount at delivery. Commission records track offline settlements.
- **Recovery** reconciles abandoned checkouts, releases eligible stock and retries pending Stripe refunds.
- **Disputes** allow one case per paid, delivered kitchen order. Customers and chefs see the decision. Admins confirm offline cash returns separately.

## Run locally

Use Node.js 22.12+ or 24 LTS, npm, a Firebase project, a Stripe test account and a MongoDB replica set or Atlas cluster that supports transactions. Use a separate development database deployment. The application selects the database name `LocalChefBazaarDB` in [index.js](index.js).

```bash
git clone https://github.com/habib-web-dev1/local-chef-server.git
cd local-chef-server
npm ci
```

Copy [`.env.example`](.env.example) to `.env` with `cp .env.example .env` or PowerShell’s `Copy-Item .env.example .env`. Fill in local values, then run the following commands.

```bash
node indexes.js
npm start
```

Open [the health endpoint](http://localhost:5000/) and [a public catalog query](http://localhost:5000/meals?limit=3). A healthy server can return an empty menu until chefs publish meals. Start the [React client](https://github.com/habib-web-dev1/local-chef-client#run-locally) separately.

### Environment reference

| Variable | Purpose |
| --- | --- |
| `DATABASE_URI` | MongoDB connection URI with access to the application database and indexes |
| `CLIENT_URL` | Frontend origin for redirects, email links and CORS. Default local setup uses `http://localhost:5173`. |
| `FIREBASE_PROJECT_ID` | Must match the web app issuing Firebase ID tokens |
| `STRIPE_SECRET_KEY` | Stripe **test** secret required at startup |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the matching test webhook endpoint |
| `PORT` | Local HTTP port, default 5000 |
| `IMAGE_HOSTING_KEY` | ImgBB key for public photo uploads |
| `RESEND_API_KEY`, `EMAIL_FROM`, `CONTACT_TO` | Resend access for sending and contacts, permitted sender and support inbox |
| `VAPID_KEYS` | JSON object containing `publicKey` and `privateKey` for optional Web Push |
| `CRON_SECRET` | Bearer secret for scheduled order maintenance |

> [!WARNING]
> Keep populated environment files, service credentials, authorization headers and submitted documents out of Git. Configure secrets separately for development and production. This project uses Stripe test mode. Live charges and automatic chef payouts are outside this release.

### Authentication and roles

The client sends a Firebase ID token in `Authorization: Bearer <ID_TOKEN>`. [Authentication middleware](auth.js) verifies the token and resolves the active account using both UID and email. New accounts start with the `user` role. Approval of a chef role and approval of a chef credential are separate actions.

For a fresh development installation, sign in once to create your own account. A trusted database operator can assign that specific development account the `admin` role in the `users` collection. Use the admin dashboard for subsequent role requests. Never put shared passwords in a README.

## API guide

Base URL · [https://local-chef-bazar-server-silk.vercel.app](https://local-chef-bazar-server-silk.vercel.app/)

| Method and path | Access | Result |
| --- | --- | --- |
| `GET /meals?limit=9&open=1` | Public | Paginated dishes from kitchens accepting orders |
| `GET /meals/discovery` | Public | Homepage discovery data |
| `GET /users/chefs` · `GET /users/chefs/:id` | Public | Kitchen directory or individual storefront |
| `GET /kitchens/slots?meals=<id>,<id>` | Public | Common delivery slots, or null for flexible kitchens |
| `POST /users` | Firebase identity | Provision or load the signed-in account |
| `GET /cart` · `PATCH /cart` | Signed in | Load or synchronize a cart |
| `POST /orders` | Signed in | Validate and reserve a checkout |
| `GET /orders/my-orders` · `GET /orders/:id/receipt` | Owner | Order history and PDF receipt |
| `POST /payment/create-checkout-session` · `POST /payment/recover` | Owner | Start checkout or reconcile payment |
| `GET /kitchens/mine` · `PUT /kitchens/mine` | Chef | Schedule, order limits and upcoming bookings |
| `PATCH /orders/:id/status` | Assigned chef | Advance fulfillment or decline a pending order |
| `POST /disputes/:id` · `POST /disputes/:id/reply` | Owner or assigned chef, respectively | Open a case or add the chef response |
| `GET /disputes` · `POST /disputes/:id/resolve` | Admin | Review cases and handle refunds |
| `GET /finance/admin` · `GET /monitor/summary` | Admin | Financial reports and aggregate error counts |

Additional handlers cover [reviews](routes/reviews.route.js), [favorites](routes/favorites.route.js), [rewards](routes/rewards.route.js), [addresses](routes/addresses.route.js), [chat and support](routes/inbox.route.js), [notifications](routes/notifications.route.js) and [email](routes/email.route.js).

### Private chef verification

| Endpoint | Workflow |
| --- | --- |
| `POST /verification/mine/:type` | Chef uploads raw JPEG or PNG bytes. Type is `food-safety` or `kitchen-permit`. |
| `GET /verification/mine` | Chef reads current application metadata and decision |
| `DELETE /verification/mine/:id` | Chef withdraws their pending submission |
| `GET /verification` | Admin lists applications without document bytes |
| `GET /verification/:id/document` | Admin opens a pending image with private, no-store caching |
| `PATCH /verification/:id` | Admin records approval, rejection or revocation with a note |

[Verification](verification.js) accepts up to 3 MB and 20 megapixels, with a minimum of 200 pixels per side. Sharp decodes and re-encodes the image without source metadata. The private image stays in MongoDB, separate from public photo hosting. Only an administrator who opened the pending document can decide it.

The decision removes the image. A pending record expires after 30 days, with asynchronous cleanup through a TTL index. Approvals require a UTC expiry within one year. [Storefront queries](storefronts.js) match active chefs by UID and reviewed name and expose only the public validity date. The badge describes manual review of a kitchen credential.

## Tests

Run `npm test` for the default suite. Database integration suites are opt-in. Use a dedicated test cluster where the test account can create and drop temporary databases, plus a Stripe test key. The finance suite contacts the Stripe sandbox.

```bash
TEST_FINANCE_DB=1 TEST_PICKS_DB=1 TEST_INBOX_DB=1 TEST_KITCHEN_DB=1 TEST_DISPUTES_DB=1 TEST_VERIFICATION_DB=1 npm test
```

<details>
<summary>PowerShell equivalent</summary>

```powershell
$env:TEST_FINANCE_DB = "1"
$env:TEST_PICKS_DB = "1"
$env:TEST_INBOX_DB = "1"
$env:TEST_KITCHEN_DB = "1"
$env:TEST_DISPUTES_DB = "1"
$env:TEST_VERIFICATION_DB = "1"
npm test
```

</details>

Key regression suites cover [concurrent reservations](kitchens.test.js), [refund decisions](disputes.test.js), [private image handling](verification.test.js), [webhook settlement](fulfillment.test.js) and [storefront privacy](storefronts.test.js).

## Deploy and operate

1. Import this repository into Vercel and add the environment variables for the target environment. Install optional platform packages for Sharp through the lockfile.
2. Set the client’s `VITE_SERVER_URL` to the API origin. Check the client origin, push contact URL and CORS settings for a fork.
3. Register `POST /payment/webhook` in Stripe test mode. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `refund.created`, `refund.updated` and `refund.failed`. Preserve the raw request body for signature verification.
4. Run [the index setup](indexes.js) for the target database. The API also initializes feature-specific indexes. Check the credential expiry index if uploads are unavailable.
5. [Vercel configuration](vercel.json) schedules `GET /maintenance/orders` daily at 02:00 UTC. Configure the matching cron secret. Check the admin error dashboard and deployment logs after release.

**Troubleshooting** · A 401 response usually means the token is missing or expired. For 403, check account status, role and ownership. For 409, refresh the current record before retrying. For email delivery, check sender permissions and the subscription confirmation link.

---

Built by [habib-web-dev1](https://github.com/habib-web-dev1) · [Client documentation](https://github.com/habib-web-dev1/local-chef-client#readme) · [Live marketplace](https://local-chef-client.vercel.app/)
