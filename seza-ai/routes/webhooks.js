const express = require("express");
const router = express.Router();
const { reloadlyWebhooks } = require("../webhooks");
const { verifyReloadlySignature } = require("../middlewares");
router.use(express.json({
    verify: (req, res, buf) => {
        req.rawBody = buf.toString();
    }
}));
 router.post("/reloadly"  , verifyReloadlySignature,reloadlyWebhooks.webhookHandler);


module.exports = router;
