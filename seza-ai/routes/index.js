const express = require("express");
const router = express.Router();
const userRouter = require("../routes/user");
const aiRouter = require("../routes/ai");
router.use("/users", userRouter);
router.use("/ai", aiRouter);

module.exports = router;
