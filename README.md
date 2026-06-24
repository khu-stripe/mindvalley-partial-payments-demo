# Mindvalley Partial Payments Demo

A demo application showing how to implement **partial payments on invoices** using the Stripe API. Customers can pay a high-value product ($5,000) in multiple installments, with automatic tax calculation via Stripe Tax.

## How It Works

The demo has two flows:

### Flow 1: New Purchase (Initial Partial Payment)

1. **Create a Customer** — collects email and billing address via the Stripe Address Element, then calls `stripe.customers.create()`.
2. **Tax Preview** — uses `stripe.invoices.createPreview()` with `automatic_tax: { enabled: true }` to show tax before committing.
3. **Create Invoice** — creates an invoice with `collection_method: "send_invoice"` and adds an invoice item for the full product price.
4. **Finalize Invoice** — calls `stripe.invoices.finalizeInvoice()` to lock the amounts.
5. **Partial Payment** — creates a PaymentIntent for the chosen partial amount (minimum $1,000), then attaches it to the invoice with `stripe.invoices.attachPayment()`. The invoice remains `open` with a remaining balance.

### Flow 2: Continue Payment (Subsequent Payments)

1. **Lookup Invoice** — retrieves the invoice by ID or number using `stripe.invoices.retrieve()` or `stripe.invoices.search()`.
2. **Pay Remaining** — creates a new PaymentIntent for the chosen amount and attaches it to the same invoice via `stripe.invoices.attachPayment()`. When the total paid equals the invoice amount, the invoice automatically transitions to `paid`.

## Key Stripe APIs Used

| API | Purpose |
|-----|---------|
| [Customers](https://docs.stripe.com/api/customers) | Store customer billing info |
| [Invoices](https://docs.stripe.com/api/invoices) | Create, finalize, and track partial payment state |
| [Invoice Items](https://docs.stripe.com/api/invoiceitems) | Add line items to invoices |
| [Invoice Preview](https://docs.stripe.com/api/invoices/create_preview) | Calculate tax before creating the invoice |
| [Attach Payment](https://docs.stripe.com/api/invoices/attach_payment) | Link a PaymentIntent to an open invoice for partial payment |
| [Payment Intents](https://docs.stripe.com/api/payment_intents) | Collect payment with automatic payment methods |
| [Stripe Tax](https://docs.stripe.com/tax) | Automatic tax calculation based on customer address |

## Frontend

- **Payment Element** — renders card and wallet payment methods via `stripe.elements()`.
- **Address Element** — collects validated billing addresses for tax calculation.
- **Express Checkout Element** — shows Apple Pay / Google Pay when available.

## Setup

### Prerequisites

- Node.js 18+
- A Stripe account with [Stripe Tax enabled](https://dashboard.stripe.com/tax)

### Install and Run

```bash
git clone <this-repo>
cd partial-payments-demo
npm install
cp .env.example .env
# Add your Stripe keys to .env
npm run dev
```

Open [http://localhost:4242](http://localhost:4242).

### Environment Variables

See `.env.example`:

```
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
PORT=4242
```

## Deployment

Configured for Vercel with `vercel.json`. Set the environment variables in Vercel's dashboard and deploy.

## Architecture

```
server.js          Express server with all Stripe API routes
public/
  index.html       Multi-section SPA layout
  app.js           Frontend logic (Stripe.js, Elements, flow management)
  styles.css       Styling
.env.example       Template for required environment variables
vercel.json        Vercel deployment config
```
