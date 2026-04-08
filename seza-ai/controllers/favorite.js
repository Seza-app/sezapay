const { Favorites } = require("../models");
const ApiError = require("../utils/ApiError");
module.exports = {
  create: async (req, res, next) => {
    try {
      const {id:userId} = req.user
      let { phoneNumber, fullName , countryIso , providerCode } = req.body;
      if (!phoneNumber) {
        throw new ApiError(400, "Add to favorite failed: Incomplete data provided");
      }
      const favoriteData = {
       fkUserId:userId,
       phoneNumber,
       fullName,
       countryIso,
       providerCode
      }
       await Favorites.createOne (favoriteData);
      res.send({
        code: 200,
        success: true,
        message: "Number added to favorite Successfully",
      });
    } catch (err) {
      next(err);
    }
  },
  getFavorites: async (req, res, next) => {
    try {
      const {id:userId} = req.user;
      const favorites = await Favorites.getAll(userId)
      res.send({
        code: 200,
        success: true,
        message: "All favorites",
        data : {favorites}

      });
    } catch (err) {
      next(err);
    }
  },
  deleteFavorites: async (req, res, next) => {
    try {
      const {id:userId} = req.user;
      const {favoriteId} = req.params
      const favorite = await Favorites.get(favoriteId, ["id" , "fkUserId" , "archive"]);
      if(!favorite || favorite.fkUserId !=userId){
        throw new ApiError(400, "Favorite not found")
      }
      await Favorites.destroy({
        where: { id: favoriteId },
      });
      res.send({
        code: 200,
        success: true,
        message: "Favorite deleted successfully",

      });
    } catch (err) {
      next(err);
    }
  },
};
