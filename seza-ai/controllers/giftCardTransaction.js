const { GiftCardTransactions } = require("../models");
const moment = require('moment');
const { getGiftByReloadly, buyGiftByReloadly, getGiftRedeemCodesByReloadly } = require("../utils/reloadly");
const ApiError = require("../utils/ApiError");
const {v4: uuidv4 } = require('uuid');
const { calculateGiftCardAmount } = require("../utils");
const stripe = require('../utils/stripe')
module.exports = {
  getProducts: async (req, res, next) => {
    try {
      const {countryIso, productId} = req.query;
      let products = await getGiftByReloadly(countryIso, productId);

      if (productId && products) {
        products = [products];
      } else if(!countryIso) {
        products = products?.content || [];
      }
      if (!products.length) {
        throw new ApiError(400, "Unable to fetch the products");
      }
      res.send({
        code: 200,
        success: true,
        message: "Gift Card Products",
        data:products
      });
    } catch (err) {
      next(err);
    }
  },
  create: async (req, res, next) => {
    try {
      const {id:userId , fullName} = req.user;
      let {
        productId,
        countryCode,
        quantity,
        unitPrice,
        totalPrice,
        senderName,
        receiverEmail,
        receiverCountryIso,
        receiverPhone,
        receiverName,
        discountAmount,
        stripeIntentId,
        brandName,
        brandId,
        logoUrl,
        categoryId,
        categoryName
    } = req.body;
    senderName =  fullName || senderName;
    if (
      !productId || 
      !quantity || 
      !unitPrice ||  
      !stripeIntentId
  ) {
      throw new ApiError(400, "Missing required fields. Please check your input.");
  }
      let orderGiftData = {
        productId,
        receiverName,
        receiverPhone,
        receiverCountryIso,
        receiverEmail,
        senderName,
        quantity,
        unitPrice,
        countryCode,
        totalPrice,
        stripeIntentId,
        fkUserId:userId,
        status:"completed",
        discountAmount: discountAmount || 0,
        brandName,
        brandId,
        logoUrl,
        categoryId,
        categoryName
      }
      const customerIdentifier = uuidv4();
      const giftCard = await buyGiftByReloadly(
        productId,
        quantity, 
        unitPrice, 
        customerIdentifier,
        senderName,
        receiverEmail,
        receiverPhone,
        receiverCountryIso
      );
      if(giftCard.status !== 'SUCCESSFUL'){
        const currentDate = moment().utc().unix();
        await stripe.cancelPayment(stripeIntentId)
        orderGiftData = { 
          ...orderGiftData,   
          refundDate: currentDate, 
          status: "declined", 
          errorMessage: giftCard.message, 
          errorCode: giftCard.errorCode 
        }; 
       await GiftCardTransactions.createOne(orderGiftData);
       throw new ApiError(500 , "Failed to buy gift card");
      }
      orderGiftData = { ...orderGiftData ,
        transactionId:giftCard.transactionId,
        senderCurrency:giftCard.requestedAmountCurrencyCode,

      }
      await stripe.capturePayment(stripeIntentId)
       await GiftCardTransactions.createOne (orderGiftData);
       let giftCardCoupon;
      giftCardCoupon = await getGiftRedeemCodesByReloadly(giftCard.transactionId)
      
      res.send({
        code: 200,
        success: true,
        message: "You successfully buy the gift card",
        data:giftCardCoupon
      });
    } catch (err) {
      next(err);
    }
  },
  getPaymentSummary: async (req, res, next) => {
    try {
      const { amount} = req.query;
      const paymentSummary = calculateGiftCardAmount(amount)
      res.send({
        code: 200,
        success: true,
        message: "Payment Summary",
        data:{paymentSummary}
      });
    } catch (err) {
      next(err);
    }
  },
  getHistory:async (req, res, next) => {
    try {
      const {id:userId} = req.user
      const giftCards =  await GiftCardTransactions.getAll(userId);
      res.send({
        code: 200,
        success: true,
        message: "Gift Cards History",
        data:{giftCards}
      });
    } catch (err) {
      next(err);
    }
  },
  getRedeemCode:async (req, res, next) => {
    try {
      const {id:userId} = req.user
      const {transactionId} = req.query
      if(!transactionId){
        throw new ApiError(400, "Please provide the transaction id")
      }
      const where = {
        transactionId,
        fkUserId:userId
      }
      const transaction = await GiftCardTransactions.getByCondition(where , ["id"]);
      if(!transaction){
        throw new ApiError(404, "Transaction not found")
      }
      const redeemCodes =  await getGiftRedeemCodesByReloadly(transactionId)
      res.send({
        code: 200,
        success: true,
        message: "Redeem Codes",
        data:{redeemCodes}
      });
    } catch (err) {
      next(err);
    }
  },
};
