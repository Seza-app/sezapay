const ApiError = require("../utils/ApiError");
const { createMerchantReply, createMerchantSummary } = require("../utils/openai");

const readString = (value, fallback = "") => {
  const text = `${value || ""}`.trim();
  return text || fallback;
};

const readNumber = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

const sanitizeBreakdownList = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => ({
      name: readString(item && item.name),
      quantity: readNumber(item && item.quantity),
      revenue: readNumber(item && item.revenue),
    }))
    .filter((item) => item.name)
    .slice(0, 8);
};

const sanitizeDailyList = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => ({
      date: readString(item && item.date),
      orders: readNumber(item && item.orders),
      revenue: readNumber(item && item.revenue),
    }))
    .filter((item) => item.date)
    .slice(-7);
};

const sanitizePaymentMethodCounts = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  return Object.entries(value).reduce((accumulator, [key, count]) => {
    const name = readString(key);
    if (!name) {
      return accumulator;
    }

    accumulator[name] = readNumber(count);
    return accumulator;
  }, {});
};

const sanitizeSnapshot = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(400, "snapshot payload is required.");
  }

  return {
    merchantId: readString(raw.merchantId, "unknown-merchant"),
    merchantName: readString(raw.merchantName, "Merchant"),
    businessCategory: readString(raw.businessCategory),
    currency: readString(raw.currency, "HTG"),
    totalOrders: readNumber(raw.totalOrders),
    totalItems: readNumber(raw.totalItems),
    totalRevenue: readNumber(raw.totalRevenue),
    averageTicket: readNumber(raw.averageTicket),
    paymentMethodCounts: sanitizePaymentMethodCounts(raw.paymentMethodCounts),
    topCategories: sanitizeBreakdownList(raw.topCategories),
    topProducts: sanitizeBreakdownList(raw.topProducts),
    last7Days: sanitizeDailyList(raw.last7Days),
    generatedAt: readString(raw.generatedAt, new Date().toISOString()),
  };
};

const sanitizeHistory = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => {
      const role = readString(item && item.role, "user");
      return {
        role: role === "assistant" ? "assistant" : "user",
        text: readString(item && item.text),
        createdAt: readString(item && item.createdAt),
      };
    })
    .filter((item) => item.text)
    .slice(-6);
};

module.exports = {
  merchantSummary: async (req, res, next) => {
    try {
      const snapshot = sanitizeSnapshot(req.body);
      const summary = await createMerchantSummary(snapshot);

      return res.send({
        code: 200,
        success: true,
        message: "Merchant AI summary",
        data: {
          summary,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
  askSeza: async (req, res, next) => {
    try {
      const snapshot = sanitizeSnapshot(req.body && req.body.snapshot);
      const question = readString(req.body && req.body.question);

      if (!question) {
        throw new ApiError(400, "question is required.");
      }

      const reply = await createMerchantReply({
        snapshot,
        question,
        history: sanitizeHistory(req.body && req.body.history),
      });

      return res.send({
        code: 200,
        success: true,
        message: "Xseza AI reply",
        data: {
          reply,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
};
