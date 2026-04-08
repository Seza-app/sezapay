const ApiError = require("../utils/ApiError");
const { Users } = require("../models");
const config = require("../config");
var jwt = require("jsonwebtoken");

const authorizeUser = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const authToken = req.header("Authorization");
    const secret = config.get("jwtSecret");
    if (!authToken) {
      throw new ApiError(400, "Authorization header is required");
    }
    const decoded = jwt.verify(authToken, secret);
    const user = await Users.findOne({
      where: { id: userId, archive: false },
    });
    if (!user) {
      throw new ApiError(400, "User doesn't exsits");
    }
    if (user.id !== decoded.id) {
      throw new ApiError(400, "Invalid token");
    }
    const userObj = user.get({plain:true})
    req.user = userObj;
    if(decoded.email){
      req.user.isLoggedInByEmail = true;
    }
    else if(decoded.phoneNumber){
      req.user.isLoggedInByEmail = false;
    }
    next();
  } catch (error) {
    next(error);
  }
};
module.exports = authorizeUser;
