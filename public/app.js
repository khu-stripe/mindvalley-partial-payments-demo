let stripe;

let state = {
  // Flow 1
  customerName: null,
  customerEmail: null,
  customerId: null,
  billingAddress: null,
  invoiceTotal: 0,
  taxAmount: 0,
  initialPaymentAmount: 100000, // default $1,000

  // Shared
  invoiceId: null,
  invoiceNumber: null,
  hostedInvoiceUrl: null,

  // Flow 2
  lookupInvoice: null,
  subsequentPaymentAmount: 50000,
};

async function initialize() {
  const configRes = await fetch("/api/config");
  const { publishableKey } = await configRes.json();
  stripe = Stripe(publishableKey);

  setupFlowButtons();
  setupBackButtons();
  setupRestartButton();
}

// ═══════════════════════════════════════════════════════════
// NAVIGATION
// ═══════════════════════════════════════════════════════════

function setupFlowButtons() {
  document.getElementById("flow-new-btn").addEventListener("click", () => {
    navigate("new-info");
    mountAddressElement();
  });
  document.getElementById("flow-existing-btn").addEventListener("click", () => {
    navigate("lookup");
    setupLookup();
  });
}

function setupBackButtons() {
  document.querySelectorAll(".back-button[data-back]").forEach((btn) => {
    btn.addEventListener("click", () => {
      navigate(btn.dataset.back);
    });
  });
}

function setupRestartButton() {
  document.getElementById("restart-btn").addEventListener("click", () => {
    navigate("landing");
  });
}

function navigate(sectionName) {
  document.querySelectorAll("section").forEach((s) => s.classList.add("hidden"));
  const target = document.getElementById(`${sectionName}-section`);
  if (target) target.classList.remove("hidden");
}

// ═══════════════════════════════════════════════════════════
// FLOW 1: NEW PURCHASE
// ═══════════════════════════════════════════════════════════

function mountAddressElement() {
  const appearance = getAppearance();
  const addrElements = stripe.elements({ mode: "setup", currency: "usd", appearance });

  const container = document.getElementById("address-element");
  container.innerHTML = "";

  const addressElement = addrElements.create("address", { mode: "billing" });
  addressElement.mount("#address-element");

  let addressComplete = false;
  let taxFetchTimeout = null;

  addressElement.on("change", (event) => {
    addressComplete = event.complete;
    document.getElementById("calculate-tax-btn").disabled = !addressComplete || !getCustomerEmail();

    if (event.complete && event.value) {
      state.billingAddress = event.value.address;
      state.customerName = event.value.name || "";

      // Auto-refresh tax when address is complete
      if (taxFetchTimeout) clearTimeout(taxFetchTimeout);
      taxFetchTimeout = setTimeout(() => fetchTaxPreview(), 500);
    }
  });

  document.getElementById("customer-email").addEventListener("input", () => {
    document.getElementById("calculate-tax-btn").disabled = !addressComplete || !getCustomerEmail();
  });

  document.getElementById("calculate-tax-btn").onclick = handleNextStep;
}

function getCustomerEmail() {
  const email = document.getElementById("customer-email").value.trim();
  return email.includes("@") ? email : null;
}

async function fetchTaxPreview() {
  if (!state.billingAddress) return;

  const totalEl = document.getElementById("preview-total");
  const taxAmountEl = document.getElementById("tax-amount");
  totalEl.textContent = "Calculating...";
  taxAmountEl.textContent = "Calculating...";

  try {
    // Create a temporary customer to get tax preview (or reuse if already created)
    if (!state.customerId) {
      const email = getCustomerEmail() || "customer@example.com";
      const custRes = await fetch("/api/create-customer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name: state.customerName || "Preview", address: state.billingAddress }),
      });
      const custData = await custRes.json();
      if (custData.error) {
        totalEl.textContent = "Could not calculate";
        return;
      }
      state.customerId = custData.customerId;
    } else {
      // Update existing customer address
      await fetch("/api/update-customer-address", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: state.customerId, address: state.billingAddress }),
      });
    }

    const taxRes = await fetch("/api/tax-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerId: state.customerId }),
    });
    const taxData = await taxRes.json();
    if (taxData.error) {
      totalEl.textContent = "Could not calculate";
      taxAmountEl.textContent = "Could not calculate";
      return;
    }

    state.taxAmount = taxData.tax;
    state.invoiceTotal = taxData.total;
    updateOrderSummary(taxData);
  } catch (err) {
    totalEl.textContent = "Could not calculate";
    taxAmountEl.textContent = "Could not calculate";
  }
}

async function handleNextStep() {
  const btn = document.getElementById("calculate-tax-btn");
  const spinner = document.getElementById("tax-spinner");
  const btnText = document.getElementById("calculate-tax-btn-text");

  btn.disabled = true;
  spinner.classList.remove("hidden");
  btnText.textContent = "Loading...";
  showMessage("address-message", "", "");

  state.customerEmail = getCustomerEmail();

  try {
    // Ensure customer exists with correct address
    if (!state.customerId) {
      const custRes = await fetch("/api/create-customer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: state.customerEmail, name: state.customerName, address: state.billingAddress }),
      });
      const custData = await custRes.json();
      if (custData.error) throw new Error(custData.error);
      state.customerId = custData.customerId;
    }

    // Ensure we have tax data
    if (!state.invoiceTotal) {
      const taxRes = await fetch("/api/tax-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: state.customerId }),
      });
      const taxData = await taxRes.json();
      if (taxData.error) throw new Error(taxData.error);

      state.taxAmount = taxData.tax;
      state.invoiceTotal = taxData.total;
      updateOrderSummary(taxData);
    }

    spinner.classList.add("hidden");
    btnText.textContent = "Next Step";
    btn.disabled = false;

    showInitialAmountSection();
  } catch (err) {
    showMessage("address-message", err.message, "error");
    spinner.classList.add("hidden");
    btnText.textContent = "Next Step";
    btn.disabled = false;
  }
}

function updateOrderSummary(taxData) {
  const taxLabel = document.getElementById("tax-label");
  const taxAmountEl = document.getElementById("tax-amount");
  const totalEl = document.getElementById("preview-total");
  const taxNote = document.getElementById("tax-note");

  if (taxData.tax > 0) {
    const info = taxData.totalTaxAmounts?.[0];
    taxLabel.textContent = info ? `${info.displayName} (${info.percentage}%)` : "Tax";
    taxAmountEl.textContent = formatCurrency(taxData.tax);
  } else {
    taxLabel.textContent = "Tax";
    taxAmountEl.textContent = "$0.00 (no tax applicable)";
  }

  totalEl.textContent = formatCurrency(taxData.total);
  taxNote.textContent = `Based on: ${state.billingAddress.city || ""}, ${state.billingAddress.state || ""} ${state.billingAddress.country}`;
}

function showInitialAmountSection() {
  navigate("new-amount");

  const slider = document.getElementById("initial-amount-slider");
  const total = state.invoiceTotal;

  slider.min = 100000; // $1,000
  slider.max = total;
  slider.value = 100000;
  state.initialPaymentAmount = 100000;

  document.getElementById("slider-max-label").textContent = `${formatCurrency(total)} full`;
  updateInitialAmountDisplay();
  updateSliderFill(slider);

  slider.addEventListener("input", () => {
    state.initialPaymentAmount = parseInt(slider.value);
    updateInitialAmountDisplay();
    updateSliderFill(slider);
  });

  mountInitialPaymentElement();
}

function updateInitialAmountDisplay() {
  const amount = state.initialPaymentAmount;
  const remaining = state.invoiceTotal - amount;

  document.getElementById("initial-amount-display").textContent = formatCurrency(amount);
  document.getElementById("paying-now").textContent = formatCurrency(amount);
  document.getElementById("remaining-after").textContent = formatCurrency(remaining);
  document.getElementById("initial-payment-subtitle").textContent = `Pay ${formatCurrency(amount)} now`;
  document.getElementById("initial-pay-btn-text").textContent = `Pay ${formatCurrency(amount)}`;

  const breakdownRemaining = document.querySelector(".breakdown-row.remaining");
  if (remaining === 0) {
    breakdownRemaining.style.display = "none";
  } else {
    breakdownRemaining.style.display = "flex";
  }
}

let initialElements;

async function mountInitialPaymentElement() {
  // We create the PI when user clicks pay, but we still need Elements.
  // Use deferred mode so we can update amount dynamically.
  const appearance = getAppearance();

  initialElements = stripe.elements({
    mode: "payment",
    amount: state.initialPaymentAmount,
    currency: "usd",
    appearance,
  });

  const container = document.getElementById("initial-payment-element");
  container.innerHTML = "";
  document.getElementById("initial-express-checkout").innerHTML = "";

  const ece = initialElements.create("expressCheckout", {
    buttonType: { applePay: "buy", googlePay: "buy" },
    layout: { overflow: "never" },
  });
  ece.mount("#initial-express-checkout");

  ece.on("ready", (event) => {
    const sep = document.getElementById("initial-separator");
    if (!event.availablePaymentMethods) {
      sep.style.display = "none";
    }
  });

  ece.on("click", (event) => { event.resolve(); });

  ece.on("confirm", async () => {
    await handleInitialPayment();
  });

  const pe = initialElements.create("payment", { layout: "tabs" });
  pe.mount("#initial-payment-element");

  pe.on("ready", () => {
    document.getElementById("initial-pay-btn").disabled = false;
  });

  // Update amount when slider changes
  document.getElementById("initial-amount-slider").addEventListener("input", () => {
    initialElements.update({ amount: state.initialPaymentAmount });
  });

  document.getElementById("initial-pay-btn").onclick = handleInitialPayment;
}

async function handleInitialPayment() {
  const btn = document.getElementById("initial-pay-btn");
  const spinner = document.getElementById("initial-pay-spinner");
  const btnText = document.getElementById("initial-pay-btn-text");

  btn.disabled = true;
  spinner.classList.remove("hidden");
  btnText.textContent = "Processing...";
  showMessage("initial-payment-message", "", "");

  try {
    // Validate payment method selection first
    const { error } = await initialElements.submit();
    if (error) {
      showMessage("initial-payment-message", error.message, "error");
      spinner.classList.add("hidden");
      btnText.textContent = `Pay ${formatCurrency(state.initialPaymentAmount)}`;
      btn.disabled = false;
      return;
    }

    // Create invoice and PI on server
    const res = await fetch("/api/create-invoice-and-pay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: state.customerId,
        paymentAmount: state.initialPaymentAmount,
      }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    state.invoiceId = data.invoiceId;
    state.invoiceNumber = data.invoiceNumber;
    state.hostedInvoiceUrl = data.hostedInvoiceUrl;

    const { error: confirmError } = await stripe.confirmPayment({
      clientSecret: data.clientSecret,
      elements: initialElements,
      confirmParams: {
        return_url: window.location.origin,
        payment_method_data: {
          billing_details: {
            name: state.customerName,
            email: state.customerEmail,
            address: state.billingAddress,
          },
        },
      },
      redirect: "if_required",
    });

    if (confirmError) throw new Error(confirmError.message);

    // Success
    const remaining = state.invoiceTotal - state.initialPaymentAmount;
    showSuccessScreen({
      title: "Payment Received",
      message: remaining > 0
        ? `You paid ${formatCurrency(state.initialPaymentAmount)} of ${formatCurrency(state.invoiceTotal)}. Remaining balance: ${formatCurrency(remaining)}.`
        : `You paid the full amount of ${formatCurrency(state.invoiceTotal)}. Your enrollment is confirmed.`,
      invoiceId: state.invoiceId,
      invoiceNumber: state.invoiceNumber,
      hostedInvoiceUrl: state.hostedInvoiceUrl,
      showPayMore: remaining > 0,
    });
  } catch (err) {
    showMessage("initial-payment-message", err.message, "error");
    spinner.classList.add("hidden");
    btnText.textContent = `Pay ${formatCurrency(state.initialPaymentAmount)}`;
    btn.disabled = false;
  }
}

// ═══════════════════════════════════════════════════════════
// FLOW 2: SUBSEQUENT PAYMENT
// ═══════════════════════════════════════════════════════════

function setupLookup() {
  const lookupBtn = document.getElementById("lookup-btn");
  const input = document.getElementById("invoice-id-input");

  lookupBtn.onclick = handleLookup;
  input.onkeydown = (e) => { if (e.key === "Enter") handleLookup(); };
}

async function handleLookup() {
  const input = document.getElementById("invoice-id-input");
  const identifier = input.value.trim();

  if (!identifier) {
    showMessage("lookup-message", "Please enter an invoice ID.", "error");
    return;
  }

  const btn = document.getElementById("lookup-btn");
  const spinner = document.getElementById("lookup-spinner");
  const btnText = document.getElementById("lookup-btn-text");

  btn.disabled = true;
  spinner.classList.remove("hidden");
  btnText.textContent = "Looking up...";
  showMessage("lookup-message", "", "");

  try {
    const res = await fetch("/api/lookup-invoice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invoiceIdentifier: identifier }),
    });
    const data = await res.json();

    if (data.error) throw new Error(data.error);

    state.lookupInvoice = data;
    state.invoiceId = data.invoiceId;
    state.invoiceNumber = data.invoiceNumber;
    state.customerId = data.customerId;
    state.hostedInvoiceUrl = data.hostedInvoiceUrl;
    state.billingAddress = data.billingAddress;
    state.customerName = data.customerName;
    state.customerEmail = data.customerEmail;

    showSubsequentPaymentSection(data);
  } catch (err) {
    showMessage("lookup-message", err.message, "error");
  } finally {
    spinner.classList.add("hidden");
    btnText.textContent = "Look Up";
    btn.disabled = false;
  }
}

function showSubsequentPaymentSection(invoice) {
  navigate("subsequent");

  const remaining = invoice.amountRemaining;
  const minPayment = 50000; // $500

  // Render invoice details
  const detailCard = document.getElementById("invoice-detail-card");
  detailCard.innerHTML = `
    <div class="tracker-title">Invoice ${invoice.invoiceNumber || invoice.invoiceId}</div>
    <div class="invoice-summary">
      <span class="label">Customer</span>
      <span class="value">${invoice.customerName || invoice.customerEmail || "N/A"}</span>
    </div>
    <div class="invoice-summary">
      <span class="label">Invoice Total</span>
      <span class="value">${formatCurrency(invoice.amountDue)}</span>
    </div>
    <div class="invoice-summary">
      <span class="label">Already Paid</span>
      <span class="value success">${formatCurrency(invoice.amountPaid)}</span>
    </div>
    <div class="invoice-summary total-line">
      <span class="label">Remaining</span>
      <span class="value">${formatCurrency(remaining)}</span>
    </div>
    ${invoice.payments.filter(p => p.status === "paid" && p.amount > 0).length > 0 ? `
      <div class="past-payments">
        <span class="label">Past Payments</span>
        ${invoice.payments
          .filter(p => p.status === "paid" && p.amount > 0)
          .sort((a, b) => a.created - b.created)
          .map((p, i) => `
          <div class="past-payment-item">
            <span>Payment ${i + 1} (${formatDate(p.created)})</span>
            <span>${formatCurrency(p.amount)}</span>
          </div>
        `).join("")}
      </div>
    ` : ""}
  `;

  const sliderContainer = document.getElementById("subsequent-slider-container");
  const fixedNotice = document.getElementById("fixed-amount-notice");

  if (remaining <= minPayment) {
    // Remaining is less than $500, pay all at once
    sliderContainer.classList.add("hidden");
    fixedNotice.classList.remove("hidden");
    fixedNotice.querySelector("p").textContent =
      `Remaining balance of ${formatCurrency(remaining)} is under $500. The full remaining amount will be charged.`;
    state.subsequentPaymentAmount = remaining;
  } else {
    sliderContainer.classList.remove("hidden");
    fixedNotice.classList.add("hidden");

    const slider = document.getElementById("subsequent-amount-slider");
    slider.min = minPayment;
    slider.max = remaining;
    slider.value = minPayment;
    state.subsequentPaymentAmount = minPayment;

    document.getElementById("subsequent-slider-max-label").textContent = `${formatCurrency(remaining)} full`;
    updateSubsequentAmountDisplay();
    updateSliderFill(slider);

    slider.oninput = () => {
      state.subsequentPaymentAmount = parseInt(slider.value);
      updateSubsequentAmountDisplay();
      updateSliderFill(slider);
    };
  }

  document.getElementById("subsequent-payment-subtitle").textContent =
    `Pay ${formatCurrency(state.subsequentPaymentAmount)} toward invoice`;
  document.getElementById("subsequent-pay-btn-text").textContent =
    `Pay ${formatCurrency(state.subsequentPaymentAmount)}`;

  mountSubsequentPaymentElement();
}

function updateSubsequentAmountDisplay() {
  const amount = state.subsequentPaymentAmount;
  document.getElementById("subsequent-amount-display").textContent = formatCurrency(amount);
  document.getElementById("subsequent-payment-subtitle").textContent =
    `Pay ${formatCurrency(amount)} toward invoice`;
  document.getElementById("subsequent-pay-btn-text").textContent =
    `Pay ${formatCurrency(amount)}`;
}

let subsequentElements;

async function mountSubsequentPaymentElement() {
  const appearance = getAppearance();

  subsequentElements = stripe.elements({
    mode: "payment",
    amount: state.subsequentPaymentAmount,
    currency: "usd",
    appearance,
  });

  const container = document.getElementById("subsequent-payment-element");
  container.innerHTML = "";
  document.getElementById("subsequent-express-checkout").innerHTML = "";

  const ece = subsequentElements.create("expressCheckout", {
    buttonType: { applePay: "buy", googlePay: "buy" },
    layout: { overflow: "never" },
  });
  ece.mount("#subsequent-express-checkout");

  ece.on("ready", (event) => {
    const sep = document.getElementById("subsequent-separator");
    if (!event.availablePaymentMethods) {
      sep.style.display = "none";
    }
  });

  ece.on("click", (event) => { event.resolve(); });

  ece.on("confirm", async () => {
    await handleSubsequentPayment();
  });

  const pe = subsequentElements.create("payment", { layout: "tabs" });
  pe.mount("#subsequent-payment-element");

  pe.on("ready", () => {
    document.getElementById("subsequent-pay-btn").disabled = false;
  });

  // Update amount when slider changes
  const slider = document.getElementById("subsequent-amount-slider");
  slider.addEventListener("input", () => {
    subsequentElements.update({ amount: state.subsequentPaymentAmount });
  });

  document.getElementById("subsequent-pay-btn").onclick = handleSubsequentPayment;
}

async function handleSubsequentPayment() {
  const btn = document.getElementById("subsequent-pay-btn");
  const spinner = document.getElementById("subsequent-pay-spinner");
  const btnText = document.getElementById("subsequent-pay-btn-text");

  btn.disabled = true;
  spinner.classList.remove("hidden");
  btnText.textContent = "Processing...";
  showMessage("subsequent-payment-message", "", "");

  try {
    // Validate payment method selection first
    const { error: submitError } = await subsequentElements.submit();
    if (submitError) {
      showMessage("subsequent-payment-message", submitError.message, "error");
      spinner.classList.add("hidden");
      btnText.textContent = `Pay ${formatCurrency(state.subsequentPaymentAmount)}`;
      btn.disabled = false;
      return;
    }

    const res = await fetch("/api/pay-invoice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoiceId: state.invoiceId,
        customerId: state.customerId,
        amount: state.subsequentPaymentAmount,
      }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    const confirmParams = {
      return_url: window.location.origin,
    };

    if (state.billingAddress) {
      confirmParams.payment_method_data = {
        billing_details: {
          name: state.customerName || undefined,
          email: state.customerEmail || undefined,
          address: state.billingAddress,
        },
      };
    }

    const { error: confirmError } = await stripe.confirmPayment({
      clientSecret: data.clientSecret,
      elements: subsequentElements,
      confirmParams,
      redirect: "if_required",
    });

    if (confirmError) throw new Error(confirmError.message);

    // Check updated invoice status
    const statusRes = await fetch("/api/invoice-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invoiceId: state.invoiceId }),
    });
    const invoiceStatus = await statusRes.json();

    const newRemaining = invoiceStatus.amountRemaining;

    showSuccessScreen({
      title: "Payment Received",
      message: newRemaining > 0
        ? `You paid ${formatCurrency(state.subsequentPaymentAmount)}. Remaining balance: ${formatCurrency(newRemaining)}.`
        : `Invoice fully paid. Your enrollment is confirmed.`,
      invoiceId: state.invoiceId,
      invoiceNumber: state.invoiceNumber,
      hostedInvoiceUrl: invoiceStatus.hostedInvoiceUrl,
      showPayMore: newRemaining > 0,
    });
  } catch (err) {
    showMessage("subsequent-payment-message", err.message, "error");
    spinner.classList.add("hidden");
    btnText.textContent = `Pay ${formatCurrency(state.subsequentPaymentAmount)}`;
    btn.disabled = false;
  }
}

// ═══════════════════════════════════════════════════════════
// SUCCESS SCREEN
// ═══════════════════════════════════════════════════════════

function showSuccessScreen({ title, message, invoiceId, invoiceNumber, hostedInvoiceUrl, showPayMore }) {
  navigate("success");

  document.getElementById("success-title").textContent = title;
  document.getElementById("success-message").textContent = message;

  const idDisplay = document.getElementById("invoice-id-display");
  idDisplay.innerHTML = `
    <div class="invoice-id-box">
      <span class="invoice-id-label">Your Invoice ID (save this)</span>
      <span class="invoice-id-value" id="copyable-invoice-id">${invoiceId}</span>
      <button class="copy-btn" onclick="copyInvoiceId()">Copy</button>
    </div>
  `;

  const linkContainer = document.getElementById("invoice-link-container");
  if (hostedInvoiceUrl) {
    linkContainer.innerHTML = `<a href="${hostedInvoiceUrl}" target="_blank">View Hosted Invoice Page &rarr;</a>`;
  } else {
    linkContainer.innerHTML = "";
  }

  const payMoreBtn = document.getElementById("pay-more-btn");
  if (showPayMore) {
    payMoreBtn.classList.remove("hidden");
    payMoreBtn.onclick = () => {
      document.getElementById("invoice-id-input").value = invoiceId;
      navigate("lookup");
      setupLookup();
      handleLookup();
    };
  } else {
    payMoreBtn.classList.add("hidden");
  }
}

function copyInvoiceId() {
  const id = document.getElementById("copyable-invoice-id").textContent;
  navigator.clipboard.writeText(id).then(() => {
    const btn = document.querySelector(".copy-btn");
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = "Copy"; }, 2000);
  });
}

// ═══════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════

function getAppearance() {
  return {
    theme: "night",
    variables: {
      colorPrimary: "#8b5cf6",
      colorBackground: "#1c1c2e",
      colorText: "#f0f0f5",
      colorDanger: "#f87171",
      fontFamily: "DM Sans, sans-serif",
      borderRadius: "8px",
      spacingUnit: "4px",
    },
    rules: {
      ".Input": {
        border: "1px solid rgba(255, 255, 255, 0.08)",
        boxShadow: "none",
      },
      ".Input:focus": {
        border: "1px solid #8b5cf6",
        boxShadow: "0 0 0 1px #8b5cf6",
      },
    },
  };
}

function showMessage(elementId, text, type) {
  const el = document.getElementById(elementId);
  if (el) {
    el.textContent = text;
    el.className = "payment-message " + (type || "");
  }
}

function formatCurrency(cents) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function formatDate(unixTimestamp) {
  if (!unixTimestamp) return "";
  const date = new Date(unixTimestamp * 1000);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function updateSliderFill(slider) {
  const min = parseFloat(slider.min);
  const max = parseFloat(slider.max);
  const val = parseFloat(slider.value);
  const percentage = ((val - min) / (max - min)) * 100;
  slider.style.background = `linear-gradient(to right, var(--color-accent) ${percentage}%, var(--color-surface-elevated) ${percentage}%)`;
}

initialize();
