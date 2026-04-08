const {isReloadlyTokenExpired} = require("../utils")
const {createToken} = require("../utils/reloadly")

const topUpServiceToken = async (req, res, next) => {
  try {
    const tokenExpireTime = global.reloadlyTokenExpires;
    if(isReloadlyTokenExpired(tokenExpireTime) || !tokenExpireTime){
        await createToken();
    }
    next();
  } catch (error) {
    next(error);
  }
};
module.exports = topUpServiceToken;
