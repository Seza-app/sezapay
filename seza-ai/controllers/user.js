const { Users } = require("../models");
const ApiError = require("../utils/ApiError");
const config = require("../config");
const moment = require('moment')
var jwt = require("jsonwebtoken");
module.exports = {
  signup: async (req, res, next) => {
    try {
      let { phoneNumber, firebaseId , email, isSubscribed } = req.body;
      if (!firebaseId || (!email && !phoneNumber)) {
        throw new ApiError(400, "Registration failed: Incomplete data provided");
      }
      const userSignupData = {
        firebaseId,
        email,
        phoneNumber,
        isSubscribed
      }
      const user = await Users.createOne(userSignupData);
      const tokenObj = {id:user.id};
      if(phoneNumber){
        tokenObj.phoneNumber = phoneNumber;
      }
      else if(email){
        tokenObj.email = email;
      }
      let token = jwt.sign(
        tokenObj,
        config.get("jwtSecret")
      );
      res.send({
        code: 200,
        success: true,
        message: "User Data",
        data: {
          token
        }
      });
    } catch (err) {
      if (err.name === "SequelizeUniqueConstraintError") {
        let field = (err.errors && err.errors[0] && err.errors[0].path) || "field";
            return next(new ApiError(409, `${field} already exists.`));
    }
      next(err);
    }
  },
  signin: async (req, res, next) => {
    try {
      let { phoneNumber, firebaseId , email } = req.body;
      if (!firebaseId || (!email && !phoneNumber)) {
        throw new ApiError(400, "Login failed: Incomplete data provided. Please fill in all required fields.");
      }
      const whereUser = {
        firebaseId
      }
      if (email){
        whereUser.email = email;
      }
      if (phoneNumber){
        whereUser.phoneNumber = phoneNumber;
      }

      let [user, created] = await Users.findOrCreate({
        attributes:["id" , "country", "phoneNumber" , "email"],
        where: whereUser ,
        defaults: whereUser 
      });
      if (created){
         user = await Users.getByCondition(whereUser , ["phoneNumber" , "id" , "email" , "country"]);
      }
      if( !user  || (user.email != email && user.phoneNumber != phoneNumber)){
        throw new ApiError(
          400,
          "Authentication Failed, Incorrect Credential "
        );
      }
      const tokenObj = {id:user.id}
      if(phoneNumber){
        tokenObj.phoneNumber = phoneNumber;
      }
      else if(email){
        tokenObj.email = email;
      }
      let token = jwt.sign(
        tokenObj,
        config.get("jwtSecret")
      );

      res.send({
        code: 200,
        success: true,
        message: "User Data",
        data: {
          user,
          token,
        },
      });
    } catch (err) {
      next(err);
    }
  },
  createProfile: async (req, res, next) => {
    try {
           const {id:userId, isLoggedInByEmail} = req.user;
      
      const {fullName , country  , dob , profileImageUrl , isSubscribed , email , phoneNumber     } = req.body;
      
     const userData = {
      fullName,
      country,
      dob,
      profileImageUrl,
      isSubscribed,
      updateAt:moment().utc().unix()
     }
     if(isLoggedInByEmail){
      userData.phoneNumber = phoneNumber;
     }
     else if (!isLoggedInByEmail){
      userData.email = email;
     }
     await Users.updateOne(userId, userData);
      res.send({
        code: 200,
        success: true,
        message: "User Profile updated successfully",
      });
    } catch (err) {
      next(err);
    }
  },
  getProfile: async (req, res, next) => {
    try {
      const user = req.user;
      
      delete user.firebaseId;
      
      res.send({
        code: 200,
        success: true,
        message: "User data",
        data : {user}

      });
    } catch (err) {
      next(err);
    }
  },
};
