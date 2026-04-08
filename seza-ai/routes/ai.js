const express = require("express");
const router = express.Router();
const { aiController } = require("../controllers");

router.post("/merchant-summary", aiController.merchantSummary);
router.post("/ask-seza", aiController.askSeza);

module.exports = router;
