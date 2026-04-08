const {isReloadlyTokenExpired} = require("../utils")
const {createTokenForAccountInfo} = require("../utils/reloadly")

const accountInfoServiceToken = async (req, res, next) => {
  try {

    const tokenExpireTime = global.reloadlyAccountInfoToken;
    if(isReloadlyTokenExpired(tokenExpireTime) || !tokenExpireTime){
        await createTokenForAccountInfo();
    }
    next();
  } catch (error) {
    next(error);
  }
};
module.exports = accountInfoServiceToken;
