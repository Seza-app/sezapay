const express = require("express");
const router = express.Router();
const {topUpServiceToken, accountInfoServiceToken} = require("../middlewares")
const { topUpTransactionController } = require("../controllers");
router.get("/main", topUpTransactionController.getDataForMainScreen);
router.get("/history", topUpTransactionController.getHistory);
router.post("/paymentIntent", accountInfoServiceToken ,topUpTransactionController.createPaymentIntent);
router.post("/transferAmount", topUpServiceToken ,topUpTransactionController.create);
router.post("/numberDetails", topUpServiceToken ,topUpTransactionController.getPhoneNumberDetails);
router.get("/countries",topUpServiceToken ,topUpTransactionController.getCountries);
router.get("/providers",topUpServiceToken ,topUpTransactionController.getProviders);
router.get("/promotions",topUpServiceToken ,topUpTransactionController.getPromotions);
router.get("/plans",topUpServiceToken ,topUpTransactionController.getProvidersPlans);

module.exports = router;
