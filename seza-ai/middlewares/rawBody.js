
const rawBodyMiddleware = (req, res, next) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      req.rawBody = data; 
      next();
    });
  };
  
  module.exports = rawBodyMiddleware;