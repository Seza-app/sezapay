const express = require("express");
const bodyParser = require("body-parser");
const expressLogger = require("express-bunyan-logger");
const path = require("path");
const cors = require("cors");
const router = require("./routes");
const webhookRouter = require("./routes/webhooks");
// require("./models");

process.on("uncaughtException", (e) => {
  console.log(e);
});
const app = express();
app.use("/webhook" , webhookRouter);
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "ejs");
app.use(bodyParser.json({ limit: "10mb" }));
app.use(
  bodyParser.urlencoded({
    limit: "10mb",
    extended: true,
    parameterLimit: 50000,
  })
);

app.use(
  expressLogger({
    excludes: [
      "headers",
      "req",
      "user-agent",
      "short-body",
      "http-version",
      "req-headers",
      "res-headers",
      "body",
      "res",
    ], // remove extra details from log
  })
);
// app.use(expressLogger.errorLogger());
app.use(cors()); // will configure later

// routes
app.get("/", (req, res) => {
  console.log("Hello -- I am here");
  res.send("Hello");
});

app.use("/api", router);

// catch 404 later
// app.use((req, res, next) => next("Not Found"));
// error handling
app.use((err, req, res, next) => {
  // for now log the error and return 500; need to handle it differently in future
  if (res.headersSent) {
    return next(err);
  }

  req.log.error(err);
  return res.status(err.status || err.code || 500).send({
    code: err.status || err.code || 500,
    success: false,
    message: err.message,
  });
});

module.exports = app;
