const money = n => "$" + Number(n).toFixed(2);
const printable = new Set(["paid", "refund_pending", "refund_failed", "refunded"]);

async function renderReceipt(parts, output) {
  const { default: PDFDocument } = await import("pdfkit");
  const pdf = new PDFDocument({ size: "A4", margin: 46, info: { Title: "LocalChef Bazaar receipt" } });
  pdf.pipe(output);
  const order = parts[0];
  const text = (value, size = 11, color = "#273344") =>
    pdf.fillColor(color).fontSize(size).text(String(value), { lineGap: 3 });
  const room = height => { if (pdf.y + height > pdf.page.height - 55) pdf.addPage(); };
  const amount = (name, value) => {
    room(35);
    const top = pdf.y;
    pdf.fontSize(11).fillColor("#273344").text(name, 46, top, { width: 360 });
    pdf.text(money(value), 410, top, { width: 138, align: "right" });
    pdf.x = 46;
    pdf.moveDown(0.6);
  };
  text("LOCALCHEF BAZAAR", 13, "#b3380b");
  text("Payment receipt", 26);
  pdf.moveDown(0.4);
  text(order.payment.method === "cod" ? "Cash on delivery" : "Stripe checkout   " + (order.checkoutId || order._id));
  text("Customer   " + order.userEmail);
  if (order.paidAt) text("Paid   " + new Date(order.paidAt).toUTCString());
  pdf.moveDown();
  let total = 0, refunded = 0;
  for (const part of parts) {
    room(120);
    text(part.chefName || "Local kitchen", 16, "#b3380b");
    text("Order " + part._id + "   /   " + part.payment.status.replaceAll("_", " "), 10);
    pdf.moveDown();
    for (const item of part.items || [part]) {
      room(90);
      text(item.mealName || "Meal", 12);
      const quantity = item.quantity || 1;
      const fee = part.deliveryFee || 0;
      const line = item.lineTotal ?? (part.totalPrice - fee);
      amount(quantity + " x " + money(item.unitPrice ?? line / quantity) +
        (item.discountPercent ? "  (" + item.discountPercent + "% off included)" : ""), line);
    }
    if (part.rewards?.discount) amount(part.rewards.coupon || "First order", -part.rewards.discount / 100);
    if (part.rewards?.points) amount("Points redeemed", -part.rewards.points / 100);
    amount("Delivery", part.deliveryFee || 0);
    amount("Kitchen total", part.totalPrice);
    total += Math.round(part.totalPrice * 100);
    if (part.payment.status === "refunded") refunded += Math.round(part.totalPrice * 100);
    pdf.moveDown();
  }
  room(120);
  amount("Total paid (USD)", total / 100);
  if (refunded) amount("Refunded (USD)", refunded / 100);
  text("Net paid   " + money((total - refunded) / 100), 17, "#11604e");
  pdf.end();
}

function receipt(getDb) {
  return async (req, res) => {
    const { orders, ObjectId } = getDb();
    if (!ObjectId.isValid(req.params.id)) return res.sendStatus(400);
    const owner = { userUid: req.user.uid, userEmail: req.user.email };
    const order = await orders.findOne({ ...owner, _id: new ObjectId(req.params.id) });
    if (!order) return res.sendStatus(404);
    const cash = order.payment?.method === "cod";
    const parts = !cash && order.checkoutId ? await orders.find({ ...owner, checkoutId: order.checkoutId })
      .sort({ _id: 1 }).toArray() : [order];
    if (parts.length !== (cash ? 1 : order.checkoutCount || 1) ||
      parts.some(row => !printable.has(row.payment?.status))) return res.sendStatus(409);
    res.set("Cache-Control", "private, no-store");
    res.attachment("LocalChef-" + order._id + ".pdf");
    await renderReceipt(parts, res);
  };
}

module.exports = { receipt, renderReceipt };
