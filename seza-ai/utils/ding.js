const config = require("../config");
const ApiError = require("./ApiError");
const dingApiKey = config.get("dingKey");
const dingBaseUrl = 'https://api.dingconnect.com/api/V1/'
const getPhoneDetails = async (
  phoneNumber,
  countryIso,
  providerCode
) => {
  try{
    let  params = new URLSearchParams();
    if (phoneNumber) params.append("accountNumber", phoneNumber);
    if (countryIso) params.append("countryIsos", countryIso);
    if (providerCode) params.append("providerCodes", providerCode);
    params =`?${params.toString()}`;
    console.log(params);
  const response = await fetch(`${dingBaseUrl}GetProviders${params}`, {
    method: 'GET',
    headers: {
      'api_key':dingApiKey
    },
  });

  const jsonData =  await response.json()
  return jsonData;
}
catch(err){
  console.log("error in ding getPhoneDetails function ----  ",err)
  throw new ApiError(400 , "some thing went wrong in ding APi")
}
};
const getProducts = async (
  countryIso,
  providerCodes
) => {
  try{
  const response = await fetch(`${dingBaseUrl}GetProducts?countryIsos=${countryIso}&providerCodes=${providerCodes}`, {
    method: 'GET',
    headers: {
      'api_key':dingApiKey
    },
  });
  const jsonData =  await response.json()
  return jsonData;
}
catch(err){
  console.log("error in ding getProducts function ----  ",err)
  throw new ApiError(400 , "some thing went wrong in ding APi")
}
};
const getProviders = async (
  countryIso,
) => {
  try{
  const response = await fetch(`${dingBaseUrl}GetProviders?countryIsos=${countryIso}`, {
    method: 'GET',
    headers: {
      'api_key':dingApiKey
    },
  });
  const jsonData =  await response.json()
  return jsonData;
}
catch(err){
  console.log("error in ding getProviders function ----  ",err)
  throw new ApiError(400 , "some thing went wrong in ding APi")
}
};
module.exports = {
  getPhoneDetails,
  getProducts,
  getProviders
};
