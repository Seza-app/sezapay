const moment = require('moment');
const { COUNTRIES_ISO, SERVICE_FEE } = require('../constants');
const redisClient = require('./redisClient');
const { getAllProvidersByReloadly } = require('./reloadly');
const ApiError = require('./ApiError');
exports.pagination = (page = 1, limit = 10) => {
  const offset = (Number(page) - 1) * Number(limit);

  return { limit: Number(limit), offset };
};

exports.roundNumber = (number, fixPoint) => {
  return +(Math.round(number + `e+${fixPoint}`) + `e-${fixPoint}`);
};

exports.isEmailValid = (email) => {
  const regex = /^(([^<>()\]\\.,;:\s@"]+(\.[^<>()\\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
  return regex.test(String(email).toLowerCase());
};
exports.fixedDecimalPoints = (number) => {
  return parseFloat(number.toFixed(2));
};
exports.isReloadlyTokenExpired = (expireTime)=> {
 return moment().unix() > expireTime ? true : false;
}
exports.filterCountries = (countriesList) => {
  return countriesList.filter(country => COUNTRIES_ISO.includes(country.isoName));
};
exports.filterTopUps= (operators) => {
  return operators.filter(operator => 
      !operator.bundle && 
      !operator.data && 
      !operator.pin && 
      !operator.comboProduct
  );
};
exports.transformOperatorResponse = (operators) =>{
   return operators.map((operator)=>{
    if (
      operator.minAmount === null &&
      operator.maxAmount === null &&
      operator.suggestedAmounts.length === 0 
      && operator.fixedAmounts.length
  ) {
      operator.suggestedAmounts = operator.fixedAmounts;
      
  }
  return operator;
  })
  
}
exports.cacheProviderDetails = async (operatorId, operatorData) => {
  const cacheKey = `operator:${operatorId}`;
  await redisClient.set(cacheKey, JSON.stringify(operatorData), { EX: 86400 });
};
exports.getProviderDetails = async (operatorId) => {
  const cacheKey = `operator:${operatorId}`;
  const cachedData = await redisClient.get(cacheKey);

  if (cachedData) {
      console.log(`✅ Cache hit for operator ${operatorId}`);
      return JSON.parse(cachedData); // Convert back to object
  }

  console.log(`❌ Cache miss for operator ${operatorId}`);
  return null; // If not found, return null
};
exports.cacheAllOperators = async () => {
  const providersDetails = await getAllProvidersByReloadly(); 
  if (providersDetails && providersDetails.length > 0) {
      let allOperators = {};

      for (const provider of providersDetails) {
          const operatorData = {
              name: provider.name,
              country: provider.country,
              fx: provider.fx,
              logoUrls: provider.logoUrls
          };

          const cacheKey = `operator:${provider.id}`;
          await redisClient.set(cacheKey, JSON.stringify(operatorData), { EX: 86400 });
          allOperators[provider.operatorId] = operatorData;
      }

      await redisClient.set("all_operators", JSON.stringify(allOperators), { EX: 86400 });

      console.log('✅ Cached all operator details successfully under individual keys and all_operators!');
  }
};

exports.parseDenominations = (promotions, operators) => {
  return promotions.map(promo => {
    const extractValues = (denominationString) => {
      const regex = /Min amount : USD ([\d.]+) \| Max amount : USD ([\d.]+)/;
      const match = denominationString.match(regex);
      return match
        ? { min: parseFloat(match[1]), max: parseFloat(match[2]), actual: denominationString }
        : null;
    };

    const parsedDenominations = extractValues(promo.denominations);
    const parsedLocalDenominations = extractValues(promo.localDenominations);
    const operatorData = operators[promo.operatorId] || {};

    return {
      ...promo,
      min: parsedDenominations?.min ?? null,
      max: parsedDenominations?.max ?? null,
      minLocal: parsedLocalDenominations?.min ?? null,
      maxLocal: parsedLocalDenominations?.max ?? null,
      country: operatorData.country,
      fx: operatorData.fx,
      logoUrls: operatorData.logoUrls
    };
  });
};

exports.calculateGiftCardAmount = ( amount) => {
    // const { senderFee, discountPercentage, fixedSenderDenominations , minSenderDenomination , maxSenderDenomination} = product;
    // amount = Number(amount);
    // const isFixedValid = fixedSenderDenominations.length > 0 && fixedSenderDenominations.includes(amount);
    // const isRangeValid = 
    //   fixedSenderDenominations.length === 0 && 
    //   (minSenderDenomination !== null && maxSenderDenomination !== null) &&
    //   (amount >= minSenderDenomination && amount <= maxSenderDenomination);
    //   if (!isFixedValid && !isRangeValid) {
    //     throw new ApiError(400, 'Invalid amount. Please select a valid amount.');
    //   }
    // const discountAmount = (amount * discountPercentage) / 100;
    // const netAmount = amount - discountAmount;
    amount = Number(amount);
    const totalAmount =  amount + SERVICE_FEE;
    
    return {
    totalAmount,
      amount,
      serviceFee : SERVICE_FEE
    };
};
exports.formatPlanResponse = (operators) => {
  const result = {
    providers: []
  };

  operators.forEach(operator => {
    const match = operator.name.match(/^\w+/);
    const key = match ? match[0] : operator.name;

    // Find if the provider already exists in the result array
    let provider = result.providers.find(p => p.providerName === key);

    if (!provider) {
      // If the provider doesn't exist, create a new provider object and add it to the result array
      provider = {
        providerName: key,
        data: [],
        bundle: [],
        comboProduct: []
      };
      result.providers.push(provider);
    }

    // Now add the operator to the correct category
    if (operator.data) {
      provider.data.push(operator);
    } else if (operator.bundle) {
      provider.bundle.push(operator);
    } else if (operator.comboProduct) {
      provider.comboProduct.push(operator);
    }
  });

  return result;
};



