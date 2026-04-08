const config = require("../config");
const ApiError = require("./ApiError");
const reloadlyKeys = config.get("reloadlyKeys");
const fetch = require('node-fetch');
const moment = require('moment');
const {clientId , clientSecret , grantType, audience , giftCardAudience , accountInfoAudience} = reloadlyKeys;
const url = 'https://auth.reloadly.com/oauth/token';
const createToken = async ()=>{
  try{
  const options = {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json'},
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: grantType ,
      audience: audience
    })
  };
 const response = await fetch(url, options);
 const data = await response.json();

 global.reloadlyToken = `Bearer ${data.access_token}`;
 const bufferSeconds = 3600;
 global.reloadlyTokenExpires = moment().unix() + data.expires_in - bufferSeconds;
 return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in create token")
}
}
const getNumberDetailsByReloadly = async (phoneNumber , countryIso)=>{
  try{
    const url = `${audience}/operators/auto-detect/phone/${phoneNumber}/countries/${countryIso}?suggestedAmountsMap=true&includeBundles=true`
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.topups-v1+json',
    Authorization: global.reloadlyToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
  }
catch(err){
  console.log(err);
  throw new ApiError(500, "Please try again later some thing went wrong in get number details")
  }
}
const getCountriesByReloadly = async ()=>{
  try{
    const url = `${audience}/countries`
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.topups-v1+json',
    Authorization: global.reloadlyToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
  }
catch(err){
  console.log(err);
  throw new ApiError(500, "Please try again later some thing went wrong in get country")
  }
}
const getProvidersByReloadly = async (countryIso , providerCode)=>{
  try{
    let url = `${audience}/operators/countries/${countryIso}`
    if(providerCode){
      url = `${audience}/operators/${providerCode}`
    }
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.topups-v1+json',
    Authorization: global.reloadlyToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
  }
catch(err){
  console.log(err);
  throw new ApiError(500, "Please try again later some thing went wrong in get country")
  }
}
const sendTopUpByReloadly = async (providerId, amount, recipientCountryIso , 
  recipientPhoneNumber , customIdentifier)=>{
  try{
    const url = `${audience}/topups`
    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/com.reloadly.topups-v1+json',
        Authorization:  global.reloadlyToken
      },
      body: JSON.stringify({
        operatorId: providerId,
        amount: amount,
        useLocalAmount: false,
        customIdentifier:customIdentifier,
        // recipientEmail: 'peter@nauta.com.cu',
        recipientPhone: {countryCode: recipientCountryIso, number: recipientPhoneNumber},
        // senderPhone: {countryCode: 'CA', number: '11231231231'}
      })
};
const response = await fetch(url, options);
const data = await response.json();
return data;
  }
catch(err){
  console.log(err);
  throw new ApiError(500, "Please try again later some thing went wrong in top up")
  }
}
const getPromotionsByReloadly = async (countryIso , providerCode)=>{
  try{
    let url = `${audience}/promotions`
    if(countryIso){
       url = `${audience}/promotions/country-codes/${countryIso}`
    }
    else if(providerCode)
    {
     url = `${audience}/promotions/operators/${providerCode}`
    }
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.topups-v1+json',
    Authorization: global.reloadlyToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
  }
catch(err){
  console.log(err);
  throw new ApiError(500, "Please try again later some thing went wrong in get promotions")
  }
}
const getAllProvidersByReloadly = async () => {
  try {
    let url = `${audience}/operators`;
    let allData = [];
    let page = 1;
    let totalPages = 1; // Assume at least 1 page

    do {
      const options = {
        method: "GET",
        headers: {
          Accept: "application/com.reloadly.topups-v1+json",
          Authorization: global.reloadlyToken,
        },
      };

      const response = await fetch(`${url}?page=${page}`, options);
      const data = await response.json();

      if (!data || !data.content) {
        throw new Error("Invalid API response");
      }

      allData = allData.concat(data.content);
      totalPages = data.totalPages || totalPages; // Get total pages if provided
      page++; // Move to next page

    } while (page <= totalPages); // Fetch until all pages are loaded

    return allData;
  } catch (err) {
    console.log("Error fetching operators:", err);
    throw new ApiError(500, "Something went wrong in getting all providers.");
  }
};
const createTokenForGiftCard = async ()=>{
  try{
  const options = {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json'},
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: grantType ,
      audience: giftCardAudience
    })
  };
 const response = await fetch(url, options);
 const data = await response.json();
 global.reloadlyGiftToken = `Bearer ${data.access_token}`;
 const bufferSeconds = 3600;
 global.reloadlyGiftTokenExpires = moment().unix() + data.expires_in - bufferSeconds;
 return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in create token")
}
}
const getGiftByReloadly = async (countryIso , productId)=>{
  try{
    let url = `${giftCardAudience}/products`
    if(countryIso){
     url = `${giftCardAudience}/countries/${countryIso}/products`
    }
    else if(productId){
      url = `${giftCardAudience}/products/${productId}`
    }
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.giftcards-v1+json',
    Authorization: global.reloadlyGiftToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in get gifts product")
}
}
const buyGiftByReloadly = async (productId, quantity, unitPrice, customIdentifier, senderName, recipientEmail, receiverPhone, recipientCountryIso , preOrder = false) => {
  try {
    const body = {
      productId,
      quantity,
      unitPrice,
      preOrder,
    };
    if (customIdentifier) body.customIdentifier = customIdentifier;
    if (senderName) body.senderName = senderName;
    if (recipientEmail) body.recipientEmail = recipientEmail;
    if (receiverPhone && recipientCountryIso) {
      body.recipientPhoneDetails = {
        phoneNumber: receiverPhone,
        countryCode: recipientCountryIso,
      };
    }

    const url = `${giftCardAudience}/orders`;
    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/com.reloadly.giftcards-v1+json',
        Authorization: global.reloadlyGiftToken,
      },
      body: JSON.stringify(body)
    };

    const response = await fetch(url, options);
    const data = await response.json();
    return data;
  } catch (err) {
    console.error(err);
    throw new ApiError(500, 'Please try again later. Something went wrong in buying the gift card.');
  }
};
const getGiftRedeemCodesByReloadly = async (transactionId)=>{
  try{
    let url = `${giftCardAudience}/orders/transactions/${transactionId}/cards`
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.giftcards-v1+json',
    Authorization: global.reloadlyGiftToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in get gifts coupon")
}
}
const getGiftByIdByReloadly = async (productId)=>{
  try{
    const url = `${giftCardAudience}/products/${productId}`
  
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.giftcards-v1+json',
    Authorization: global.reloadlyGiftToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in get gifts  product by Id")
}
}
const createTokenForAccountInfo = async ()=>{
  try{
  const options = {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json'},
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: grantType ,
      audience: accountInfoAudience
    })
  };
 const response = await fetch(url, options);
 const data = await response.json();
 global.reloadlyAccountInfoToken = `Bearer ${data.access_token}`;
 const bufferSeconds = 3600;
 global.reloadlyAccountInfoExpires = moment().unix() + data.expires_in - bufferSeconds;
 return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in create token")
}
}
const getBalance = async ()=>{
  try{
    const url = `${accountInfoAudience}/accounts/balance`
  
    const options = {
    method: 'GET',
    headers: {
    Accept: 'application/com.reloadly.utilities-v1+json',
    Authorization: global.reloadlyAccountInfoToken
  }
};
const response = await fetch(url, options);
const data = await response.json();
return data;
}
catch(err){
  console.log(err)
  throw new ApiError(500, "Please try again later some thing went wrong in get account balance")
}
}


module.exports = {
  createToken,
  getNumberDetailsByReloadly,
  getCountriesByReloadly,
  getProvidersByReloadly,
  sendTopUpByReloadly,
  getPromotionsByReloadly,
  getAllProvidersByReloadly,
  createTokenForGiftCard,
  getGiftByReloadly,
  buyGiftByReloadly,
  getGiftRedeemCodesByReloadly,
  getGiftByIdByReloadly,
  createTokenForAccountInfo,
  getBalance
}