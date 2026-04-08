const express = require("express");
const router = express.Router();
const { userController } = require("../controllers");
const { authorizeUser } = require("../middlewares");
const favoriteRouter = require('./favorite')
const topUpTransactionRouter = require('./topUpTransaction')
const giftCardTransactionRouter = require('./giftCardTransaction')
router.get("/:userId", authorizeUser, userController.getProfile);
router.post("/signup", userController.signup);
router.post("/signin", userController.signin);
router.use("/:userId/favorites",authorizeUser , favoriteRouter );
router.use("/:userId/topUps",authorizeUser , topUpTransactionRouter );
router.put("/:userId", authorizeUser, userController.createProfile);
router.use("/:userId/giftCards", authorizeUser, giftCardTransactionRouter);
module.exports = router;
