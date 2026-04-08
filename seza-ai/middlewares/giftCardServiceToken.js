const {isReloadlyTokenExpired} = require("../utils")
const {createTokenForGiftCard} = require("../utils/reloadly")

const giftCardServiceToken = async (req, res, next) => {
  try {

    const tokenExpireTime = global.reloadlyGiftTokenExpires;
    if(!tokenExpireTime || isReloadlyTokenExpired(tokenExpireTime) ){
        await createTokenForGiftCard();
    }
    next();
  } catch (error) {
    next(error);
  }
};
module.exports = giftCardServiceToken;
