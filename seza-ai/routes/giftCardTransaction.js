const express = require("express");
const router = express.Router();
const {giftCardServiceToken} = require("../middlewares")
const { giftCardTransactionController } = require("../controllers");
router.get("/", giftCardServiceToken , giftCardTransactionController.getProducts);
router.post("/", giftCardServiceToken , giftCardTransactionController.create);
router.get("/summary", giftCardServiceToken , giftCardTransactionController.getPaymentSummary);
router.get("/history", giftCardServiceToken , giftCardTransactionController.getHistory);
router.get("/redeemCode", giftCardServiceToken , giftCardTransactionController.getRedeemCode);

module.exports = router;
