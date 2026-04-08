const { SERVICE_FEE } = require("../constants");
const { TopUpTransactions , Favorites , Users } = require("../models");
const { filterCountries, filterTopUps, transformOperatorResponse, parseDenominations, cacheAllOperators, filterPlans, formatPlanResponse } = require("../utils");
const ApiError = require("../utils/ApiError");
const {  getNumberDetailsByReloadly, getCountriesByReloadly, getProvidersByReloadly, sendTopUpByReloadly, getPromotionsByReloadly ,
  getBalance
} = require("../utils/reloadly");
const stripe = require('../utils/stripe')
const { v4: uuidv4 } = require('uuid')
const moment = require('moment');
const redisClient = require("../utils/redisClient");

module.exports = {
  create: async (req, res, next) => {
    try {
      const {id:userId} = req.user
      let { receiverPhone, fullName, stripeIntentId , amount , addToFavorites,
        countryIso , providerCode , totalAmount, type , description
      } = req.body;
      if (!receiverPhone || !stripeIntentId) {
        throw new ApiError(400, "Something went wrong");
      }
      let topUpData = {
        receiverName:fullName,
        receiverPhone,
        receiverCountryIso:countryIso,
        receiverProviderCode:providerCode,
        topUpAmount:amount,
        totalAmount,
        stripeIntentId,
        fkUserId:userId,
        type,
        description
      }
      const customerIdentifier = uuidv4();
      const topUp = await sendTopUpByReloadly(providerCode , amount,countryIso,receiverPhone,customerIdentifier);
      if(topUp.status !== 'SUCCESSFUL'){
        const currentDate = moment().utc().unix();
      await stripe.cancelPayment(stripeIntentId)
        topUpData = { 
          ...topUpData, 
          refundDate: currentDate, 
          status: "declined", 
          errorMessage: topUp.message, 
          errorCode: topUp.errorCode 
        }; 
       await TopUpTransactions.createOne (topUpData);
       throw new ApiError(500 , "Failed to send top up");

      }
        await stripe.capturePayment(stripeIntentId);
      topUpData = { ...topUpData ,
        transactionId:topUp.transactionId,
        senderCurrency:topUp.requestedAmountCurrencyCode,
        receiverCurrency:topUp.deliveredAmountCurrencyCode,
        amountInReceiverCurrency:topUp.deliveredAmount,
        status:'completed'
      }
       await TopUpTransactions.createOne (topUpData);
       if(addToFavorites){
        const favoriteData = {
          fkUserId:userId,
          fullName,
          phoneNumber:receiverPhone,
          countryIso,
          providerCode
       }
       await Favorites.findOrCreateOne(favoriteData);
      }
      res.send({
        code: 200,
        success: true,
        message: "Your amount is successfully transfer",
      });
    } catch (err) {
      next(err);
    }
  },
  getDataForMainScreen:async (req, res, next) => {
    try {
      const {id:userId} = req.user
     const {topUpHistory , topUpSummary} =  await TopUpTransactions.getDataForMainScreen(userId);
      res.send({
        code: 200,
        success: true,
        message: "Main screen Data",
        data:{topUpHistory , topUpSummary}
      });
    } catch (err) {
      next(err);
    }
  },
  getHistory:async (req, res, next) => {
    try {
      const {id:userId} = req.user
      const {type} = req.query
      const topUps =  await TopUpTransactions.getAll(userId , type);
      res.send({
        code: 200,
        success: true,
        message: "Main screen Data",
        data:{topUps}
      });
    } catch (err) {
      next(err);
    }
  },
  createPaymentIntent:async (req, res, next) => {
    try {
      const {totalAmount , amount } = req.body;
      if(!totalAmount ){
        throw new  ApiError(400 ,"Please provide the correct amount")
      }
      const balance = await getBalance();
      if( !balance.balance || balance.balance < amount){
        throw new ApiError(400, "We're unable to process your request at the moment. Please try again later.");
        }
      const user = req.user;
      const { stripeCustomerId , email , phoneNumber} = user
      let customerId = stripeCustomerId;
      if(!stripeCustomerId){
        const customer = await stripe.createCustomer(email , phoneNumber);
        customerId = customer.id;
        const userData = {
          stripeCustomerId:customerId
        }
        await Users.updateOne(user.id , userData )
      }
      const {clientSecret , stripeIntentId, ephemeralKey} = await stripe.createPaymentIntent(totalAmount, customerId)
      res.send({
        code: 200,
        success: true,
        message: "Payment Intent",
        data:{clientSecret , customerId , stripeIntentId , ephemeralKey}
      });
    } catch (err) {
      next(err);
    }
  },
  getPhoneNumberDetails:async (req, res, next) => {
    try {
      const {phoneNumber , countryIso} = req.body;
      if(!phoneNumber || !countryIso){
      throw new ApiError(400 , "Please provide country Iso and Phone Number")
      }
      let numberDetails = await getNumberDetailsByReloadly(phoneNumber , countryIso)
      if (!numberDetails.id){
        throw new ApiError(400 , numberDetails.message)
      }
      numberDetails = filterTopUps([numberDetails]);
      numberDetails = transformOperatorResponse(numberDetails)
      res.send({
        code: 200,
        success: true,
        message: "Phone number details",
        data:{numberDetails , SERVICE_FEE }
      });
    } catch (err) {
      next(err);
    }
  },
  getCountries:async (req, res, next) => {
    try {
      let countries = await  getCountriesByReloadly();
      if(req.query.filter == "true"){
      countries = filterCountries(countries);
      }
      res.send({
        code: 200,
        success: true,
        message: "List of countries",
        data:{countries}
      });
    } catch (err) {
      next(err);
    }
  },
  getProviders:async (req, res, next) => {
    try {
      const {countryIso} = req.query;
       if(!countryIso){
        throw new ApiError(400, "Please provide the country code");
       }
      let providers = await getProvidersByReloadly(countryIso);
      if (!providers.length){
        throw new ApiError(400 , providers.message)
      }
      providers = filterTopUps(providers);
      providers = transformOperatorResponse(providers)
      res.send({
        code: 200,
        success: true,
        message: "List of providers",
        data:{providers , SERVICE_FEE}
      });
    } catch (err) {
      next(err);
    }
  },
  getPromotions: async (req, res, next) => {
    try {
        const { countryIso, providerCode } = req.query;
        let cachedProviders =  await redisClient.get('all_operators');
        if(!cachedProviders){
          await cacheAllOperators();  
          cachedProviders =  await redisClient.get('all_operators');
        }
        let promotions = await getPromotionsByReloadly(countryIso, providerCode);
        promotions = promotions.content ? promotions.content : promotions
        if(promotions.length){
          cachedProviders = JSON.parse(cachedProviders);
          promotions = parseDenominations(promotions , cachedProviders)
        }
        res.send({
            code: 200,
            success: true,
            message: "List of providers",
            data: { promotions, SERVICE_FEE }
        });

    } catch (err) {
        next(err);
    }
  },
  getProvidersPlans:async (req, res, next) => {
    try {
      let {countryIso} = req.query;
      let providers = [];
       if (countryIso){
        providers= await getProvidersByReloadly(countryIso );
        if(providers.errorCode){
          throw new ApiError(400 , providers.message)
        }
        providers = providers
        }
     
      providers = formatPlanResponse(providers)
      res.send({
        code: 200,
        success: true,
        message: "List of providers",
        data:{providers , SERVICE_FEE}
      });
    } catch (err) {
      next(err);
    }
  },

};
