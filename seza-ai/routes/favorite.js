const express = require("express");
const router = express.Router();
const { favoriteController } = require("../controllers");
router.post("/", favoriteController.create);
router.get("/", favoriteController.getFavorites);
router.delete("/:favoriteId", favoriteController.deleteFavorites);
module.exports = router;
