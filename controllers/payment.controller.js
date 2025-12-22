// local-chef-server/controllers/payment.controller.js
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

module.exports = (getDb) => {
  const createCheckoutSession = async (req, res) => {
    const { order } = req.body;

    try {
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card"],
        customer_email: req.user.email,
        line_items: [
          {
            price_data: {
              currency: "usd",
              product_data: {
                name: order.mealName,
                images: order.mealImage ? [order.mealImage] : [],
                description: `Chef: ${order.chefName || "Local Chef"}`,
              },
              unit_amount: Math.round(order.totalPrice * 100),
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        success_url: `${process.env.CLIENT_URL}/dashboard/payment-success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.CLIENT_URL}/dashboard/my-orders?canceled=true`,
        metadata: {
          orderId: order._id,
        },
      });

      res.send({ url: session.url });
    } catch (error) {
      console.error("Stripe Session Error:", error.message);
      res.status(500).send({ error: "Failed to create checkout session" });
    }
  };

  const updateOrderPaymentStatus = async (req, res) => {
    // 1. Get the collections and ObjectId from your getDb helper
    const { orders, ObjectId } = getDb();
    const { orderId, transactionId } = req.body;

    try {
      // 2. Use 'orders' directly (which is db.collection("orders") from index.js)
      const result = await orders.updateOne(
        { _id: new ObjectId(orderId) },
        {
          $set: {
            "payment.status": "paid",
            "payment.transactionId": transactionId,
            status: "accepted",
            paidAt: new Date(),
          },
        }
      );

      if (result.modifiedCount > 0) {
        res.send({ message: "Order updated successfully", success: true });
      } else {
        res.status(404).send({ message: "Order not found or already paid" });
      }
    } catch (error) {
      console.error("Database Update Error:", error);
      res.status(500).send({ message: "Failed to update order status" });
    }
  };

  return { createCheckoutSession, updateOrderPaymentStatus };
};
