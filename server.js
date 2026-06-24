require("dotenv").config();
const express = require("express");
const path = require("path");
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const PRODUCT_PRICE = 500000; // $5,000.00 in cents
const PRODUCT_NAME = "Mindvalley Mastery Program";
const CURRENCY = "usd";

app.get("/api/config", (req, res) => {
  res.json({ publishableKey: process.env.STRIPE_PUBLISHABLE_KEY });
});

// ═══════════════════════════════════════════════════════════
// FLOW 1: INITIAL PAYMENT
// ═══════════════════════════════════════════════════════════

// Create customer with billing address
app.post("/api/create-customer", async (req, res) => {
  try {
    const { email, name, address } = req.body;

    const customer = await stripe.customers.create({
      email,
      name,
      address: {
        line1: address.line1,
        line2: address.line2 || undefined,
        city: address.city,
        state: address.state,
        postal_code: address.postal_code,
        country: address.country,
      },
    });

    res.json({ customerId: customer.id });
  } catch (err) {
    console.error("create-customer error:", err);
    res.status(400).json({ error: err.message });
  }
});

// Update customer address (for live tax recalculation)
app.post("/api/update-customer-address", async (req, res) => {
  try {
    const { customerId, address } = req.body;

    await stripe.customers.update(customerId, {
      address: {
        line1: address.line1,
        line2: address.line2 || undefined,
        city: address.city,
        state: address.state,
        postal_code: address.postal_code,
        country: address.country,
      },
    });

    res.json({ success: true });
  } catch (err) {
    console.error("update-customer-address error:", err);
    res.status(400).json({ error: err.message });
  }
});

// Tax preview after address is collected
app.post("/api/tax-preview", async (req, res) => {
  try {
    const { customerId } = req.body;

    const preview = await stripe.invoices.createPreview({
      customer: customerId,
      automatic_tax: { enabled: true },
      invoice_items: [
        {
          amount: PRODUCT_PRICE,
          currency: CURRENCY,
          description: PRODUCT_NAME,
        },
      ],
    });

    const taxAmount = preview.tax || (preview.total - preview.subtotal) || 0;

    res.json({
      subtotal: preview.subtotal,
      tax: taxAmount,
      total: preview.total,
      totalTaxAmounts: (preview.total_tax_amounts || []).map((t) => ({
        amount: t.amount,
        inclusive: t.inclusive,
        displayName: t.tax_rate_details?.display_name || "Tax",
        percentage: t.tax_rate_details?.percentage_decimal || null,
      })),
    });
  } catch (err) {
    console.error("tax-preview error:", err);
    res.status(400).json({ error: err.message });
  }
});

// Create invoice, finalize, and make first partial payment
app.post("/api/create-invoice-and-pay", async (req, res) => {
  try {
    const { customerId, paymentAmount } = req.body;

    const invoice = await stripe.invoices.create({
      customer: customerId,
      collection_method: "send_invoice",
      days_until_due: 30,
      automatic_tax: { enabled: true },
      metadata: { product: PRODUCT_NAME },
    });

    await stripe.invoiceItems.create({
      customer: customerId,
      invoice: invoice.id,
      amount: PRODUCT_PRICE,
      currency: CURRENCY,
      description: PRODUCT_NAME,
    });

    const finalizedInvoice = await stripe.invoices.finalizeInvoice(invoice.id);

    const paymentIntent = await stripe.paymentIntents.create({
      amount: paymentAmount,
      currency: CURRENCY,
      customer: customerId,
      automatic_payment_methods: { enabled: true },
    });

    await stripe.invoices.attachPayment(finalizedInvoice.id, {
      payment_intent: paymentIntent.id,
    });

    res.json({
      invoiceId: finalizedInvoice.id,
      invoiceNumber: finalizedInvoice.number,
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      invoiceTotal: finalizedInvoice.amount_due,
      tax: finalizedInvoice.tax || (finalizedInvoice.amount_due - finalizedInvoice.subtotal) || 0,
      subtotal: finalizedInvoice.subtotal,
      hostedInvoiceUrl: finalizedInvoice.hosted_invoice_url,
    });
  } catch (err) {
    console.error("create-invoice-and-pay error:", err);
    res.status(400).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════
// FLOW 2: SUBSEQUENT PAYMENT
// ═══════════════════════════════════════════════════════════

// Look up invoice by ID or number
app.post("/api/lookup-invoice", async (req, res) => {
  try {
    const { invoiceIdentifier } = req.body;

    let invoice;

    if (invoiceIdentifier.startsWith("in_")) {
      invoice = await stripe.invoices.retrieve(invoiceIdentifier, {
        expand: ["customer", "payments.data"],
      });
    } else {
      const invoices = await stripe.invoices.list({
        limit: 1,
        expand: ["data.customer", "data.payments.data"],
      });
      invoice = invoices.data.find(
        (inv) =>
          inv.number === invoiceIdentifier ||
          inv.id === invoiceIdentifier
      );

      if (!invoice) {
        const allInvoices = await stripe.invoices.search({
          query: `number:"${invoiceIdentifier}"`,
          expand: ["data.customer", "data.payments.data"],
        });
        invoice = allInvoices.data[0];
      }
    }

    if (!invoice) {
      return res.status(404).json({ error: "Invoice not found. Please check the ID and try again." });
    }

    if (invoice.status === "paid") {
      return res.status(400).json({ error: "This invoice is already fully paid." });
    }

    if (invoice.status === "void" || invoice.status === "uncollectible") {
      return res.status(400).json({ error: `This invoice is ${invoice.status} and cannot accept payments.` });
    }

    const customer = invoice.customer;
    const billingAddress = customer?.address || null;

    res.json({
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerId: typeof customer === "string" ? customer : customer.id,
      customerName: typeof customer === "string" ? null : customer.name,
      customerEmail: typeof customer === "string" ? null : customer.email,
      billingAddress,
      amountDue: invoice.amount_due,
      amountPaid: invoice.amount_paid,
      amountRemaining: invoice.amount_remaining,
      subtotal: invoice.subtotal,
      tax: invoice.tax || 0,
      total: invoice.total,
      hostedInvoiceUrl: invoice.hosted_invoice_url,
      status: invoice.status,
      payments: (invoice.payments?.data || []).map((p) => ({
        id: p.id,
        amount: p.amount_paid,
        status: p.status,
        created: p.created,
      })),
    });
  } catch (err) {
    console.error("lookup-invoice error:", err);
    res.status(400).json({ error: err.message });
  }
});

// Create a payment for an existing invoice (subsequent payment)
app.post("/api/pay-invoice", async (req, res) => {
  try {
    const { invoiceId, customerId, amount } = req.body;

    const paymentIntent = await stripe.paymentIntents.create({
      amount,
      currency: CURRENCY,
      customer: customerId,
      automatic_payment_methods: { enabled: true },
    });

    await stripe.invoices.attachPayment(invoiceId, {
      payment_intent: paymentIntent.id,
    });

    res.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
    });
  } catch (err) {
    console.error("pay-invoice error:", err);
    res.status(400).json({ error: err.message });
  }
});

// Check invoice status after payment
app.post("/api/invoice-status", async (req, res) => {
  try {
    const { invoiceId } = req.body;

    const invoice = await stripe.invoices.retrieve(invoiceId, {
      expand: ["payments.data"],
    });

    res.json({
      status: invoice.status,
      amountPaid: invoice.amount_paid,
      amountRemaining: invoice.amount_remaining,
      amountDue: invoice.amount_due,
      hostedInvoiceUrl: invoice.hosted_invoice_url,
      payments: (invoice.payments?.data || []).map((p) => ({
        id: p.id,
        amount: p.amount_paid,
        status: p.status,
        created: p.created,
      })),
    });
  } catch (err) {
    console.error("invoice-status error:", err);
    res.status(400).json({ error: err.message });
  }
});

// Local development
if (process.env.NODE_ENV !== "production" || !process.env.VERCEL) {
  const PORT = process.env.PORT || 4242;
  app.listen(PORT, () => {
    console.log(`Mindvalley Partial Payments Demo running on http://localhost:${PORT}`);
  });
}

module.exports = app;
