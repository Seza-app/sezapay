const fs = require("fs");
const convict = require("convict");

// Define a schema
var config = convict({
  env: {
    doc: "The application environment.",
    format: ["production", "development", "test"],
    default: "development",
    env: "NODE_ENV",
  },
  ip: {
    doc: "The IP address to bind.",
    format: "ipaddress",
    default: "127.0.0.1",
    env: "IP_ADDRESS",
  },
  port: {
    doc: "The port to bind.",
    format: "port",
    default: 8080,
    env: "PORT",
    arg: "port",
  },
  db: {
    host: {
      doc: "Database host name/IP",
      format: String,
      default: "127.0.0.1",
    },
    name: {
      doc: "Database name",
      format: String,
      default: "database_development",
    },
    username: {
      doc: "db user",
      format: String,
      default: "root",
    },
    password: {
      doc: "db password",
      format: "*",
      default: null,
    },
  },
  jwtSecret: {
    doc: "authentication",
    format: String,
    default: "sezaApp",
    env: "JWT_AUTHENTICATION",
  },
  stripeSecretKey:{
    doc:"stripe secret key",
    format:String,
    default:"",
    env:"STRIPE_SECRET_KEY"
  },
  dingKey:{
    doc:"ding api key",
    format:String,
    default:"",
    env:"DING_SECRET_KEY"
  },
  reloadlyKeys: {
    clientId: {
      doc: "Reloadly API Client ID",
      format: String,
      default: "",
      env: "RELOADLY_CLIENT_ID"
    },
    clientSecret: {
      doc: "Reloadly API Client Secret",
      format: String,
      default: "",
      env: "RELOADLY_CLIENT_SECRET"
    },
    grantType: {
      doc: "Reloadly API GRANT TYPE",
      format: String,
      default: "",
      env: "RELOADLY_GRANT_TYPE"
    },
    audience: {
      doc: "Reloadly API AUDIENCE",
      format: String,
      default: "",
      env: "RELOADLY_AUDIENCE"
    },
    giftCardAudience: {
      doc: "Reloadly API  GIFT CARD AUDIENCE",
      format: String,
      default: "",
      env: "RELOADLY_GIFT_CARD_AUDIENCE"
    },
    reloadlyWebhookSecret: {
      doc: "Reloadly Webhook Secret",
      format: String,
      default: "",
      env: "RELOADLY_WEBHOOK_SECRET"
    },
    trustedWebhookIps: {
      doc: "Trusted Reloadly Webhook IPs",
      format: Array,
      default: [],
      env: ["TRUSTED_RELOADLY_WEBHOOK_IP_1", "TRUSTED_RELOADLY_WEBHOOK_IP_2"]
    },
    accountInfoAudience: {
      doc: "Reloadly API Account info audience",
      format: String,
      default: "",
      env: "RELOADLY_ACCOUNT_INFO_AUDIENCE"
    },
  } ,
  redisUrl: {
    doc: "Redis connection URL",
    format: String,
    default: "redis://localhost:6379",
    env: "REDIS_URL"
  },
  openAi: {
    apiKey: {
      doc: "OpenAI API key for AI proxy routes",
      format: String,
      default: "",
      env: "OPENAI_API_KEY"
    },
    model: {
      doc: "Default OpenAI model for merchant AI features",
      format: String,
      default: "gpt-4o-mini",
      env: "OPENAI_MODEL"
    },
    baseUrl: {
      doc: "OpenAI base API URL",
      format: String,
      default: "https://api.openai.com/v1",
      env: "OPENAI_BASE_URL"
    },
    timeoutMs: {
      doc: "OpenAI request timeout in milliseconds",
      format: Number,
      default: 30000,
      env: "OPENAI_TIMEOUT_MS"
    }
  }
  
  
});

// Load environment dependent configuration
let env = config.get("env");
if (env) {
  const environmentFile = __dirname + "/environments/" + env + ".json";
  if (fs.existsSync(environmentFile)) {
    config.loadFile(environmentFile);
  }
}

// Perform validation
config.validate({ allowed: "strict" });

module.exports = config;
