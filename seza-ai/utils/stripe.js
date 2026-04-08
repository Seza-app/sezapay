const { fixedDecimalPoints } = require("./index");
const config = require("../config");
const ApiError = require("./ApiError");
const stripe = require("stripe")(config.get("stripeSecretKey"));
const createPaymentIntent = async (
  amount,
  customerId,
) => {
  try {
    const ephemeralKey = await stripe.ephemeralKeys.create(
      {
        customer: customerId,
      },
      {
        apiVersion: "2023-08-16",
      }
    );
    const paymentIntent = await stripe.paymentIntents.create({
      amount: fixedDecimalPoints(amount *  100),
      currency: "usd",
      capture_method: "automatic",
      customer: customerId,
      use_stripe_sdk: true,
      payment_method_types: ["card" , "cashapp"],
      capture_method:"manual"
    });
    return {
      clientSecret: paymentIntent.client_secret,
      stripeIntentId: paymentIntent.id,
      ephemeralKey,
    };
  } catch (error) {
    throw new ApiError(error.statusCode, error.message);
  }
};
const createCustomer = async (email,phone) => {
  try {
    const customer = await stripe.customers.create({
      email: email,
      phone:phone
    });
    return customer;
  } catch (error) {
    throw new ApiError(error.statusCode, error.message);
  }
};
const refundPayment = async (stripe_intent_id, amount) => {
  try {
    await stripe.refunds.create({
      payment_intent: stripe_intent_id,
      amount: fixedDecimalPoints(amount * 100),
    });
  } catch (error) {
    throw new ApiError(error.statusCode, error.message);
  }
};
const cancelPayment = async (stripe_intent_id) => {
  try {
    await stripe.paymentIntents.cancel(stripe_intent_id);
    } catch (error) {
    throw new ApiError(error.statusCode, error.message);
    }
    }
const capturePayment = async (stripe_intent_id) => {
  try {
    await stripe.paymentIntents.capture(stripe_intent_id);
    } catch (error) {
      throw new ApiError(error.statusCode, error.message);
      }
    }
module.exports = {
  createPaymentIntent,
  createCustomer,
  refundPayment,
  cancelPayment,
  capturePayment
};
